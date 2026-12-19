import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { z } from "zod";
import { type Harness, isAgentHarness, LOCAL_MODEL } from "../../../shared/harness-capabilities.ts";
import type { CreateEnvRequest, RunEnvRequest } from "../../../shared/host-contract.ts";
import { clampSize, MAX_TOTAL } from "../../../shared/terminals.ts";
import { APP_ROOT, type HostConfig } from "../../config-host.ts";
import { errorMessage } from "../../error-message.ts";
import { log } from "../../log.ts";
import {
  conflict,
  envActionArgv,
  type Running,
  removeBlocker,
  runningCommands,
} from "../envs/actions.ts";
import { createArgv, launchEnvs } from "../envs/provider.ts";
import { resolveAnyLocation } from "../projects/locations.ts";
import { Activity, type Clock, IDLE_BYTES, realClock } from "./activity.ts";
import {
  type Client,
  dropIfSlow,
  KILL_AFTER_MS,
  type LaunchSpec,
  Listeners,
  MAX_READ_LINES,
  type PasteMode,
  QUIET_MS,
  READ_LINES,
  type RestartOptions,
  type RestartResult,
  type ScreenAnsi,
  type ScreenText,
  type TerminalInfo,
  type TerminalKind,
  type Terminals,
  type WaitOptions,
  type WaitResult,
} from "./contract.ts";
import { prependPath } from "./env.ts";
import {
  argvFor,
  CODE_MODE_ENV,
  HarnessSchema,
  LaunchError,
  type Location,
  localModelEnv,
  terminalEnv,
} from "./harness.ts";
import { LaunchRequests } from "./launch-requests.ts";
import { RUN_VAR, sweepLeftovers } from "./leftovers.ts";
import { exitMessage, type Live, signalGroup, typedInput, view, wake } from "./live.ts";
import {
  canResume,
  type HibernatedRow,
  type LostTerminal,
  lostRow,
  RelaunchRow,
  ResumeRow,
} from "./lost.ts";
import { sandboxEnv, sandboxed, sandboxRefusal } from "./sandbox.ts";
import { Screen, type Snapshot } from "./screen.ts";
import { Splitter } from "./splitter.ts";
import { claudeTranscript } from "./transcript.ts";

export { MAX_TOTAL };
export const MAX_KEPT = 24;
// How long to wait for the PTY's last output after the process exits. Background jobs that
// keep the PTY open would otherwise hold the exit notice forever.
export const EOF_GRACE_MS = 1000;

export type { Client, LaunchSpec, TerminalInfo, TerminalKind, TerminalState } from "./contract.ts";
export { KILL_AFTER_MS, MAX_CLIENT_BUFFER } from "./contract.ts";

// The end and start of a bracketed paste; a pasted text must not close its own paste.
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
// The text of a paste can never end it early: the end marker is removed until none is left,
// since one pass over "\x1b[20\x1b[201~1~" leaves a new one.
const unmarked = (text: string) => {
  let out = text;
  while (out.includes(PASTE_END)) out = out.replaceAll(PASTE_END, "");
  return out;
};

// How long an ended terminal's row is kept.
const TERMINAL_KEEP_MS = 90 * 24 * 60 * 60 * 1000;

// An agent CLI may be absent: config.json's default path is only where it would be.
function installed(harness: Harness, argv: string[]) {
  const bin = argv[0];
  if (harness !== "shell" && bin !== undefined && !existsSync(bin))
    throw new LaunchError(`${harness} is not installed at ${bin}: set terminals.bins.${harness}`);
  return argv;
}

export class TerminalManager implements Terminals {
  private readonly live = new Map<string, Live>();
  private readonly listeners = new Listeners();
  // Read on every launch, so the host picks up config.json edits without a restart.
  private readonly config: () => HostConfig;
  // Set while the host shuts down: what it kills is lost, not ended (resumeLost).
  private closing = false;

  constructor(
    config: HostConfig | (() => HostConfig),
    private readonly db: Database,
    // The user's login environment, shared with the env provider's CLI.
    private readonly loadEnv: () => Promise<Record<string, string>>,
    private readonly clock: Clock = realClock,
    // Wraps a launch in the sandbox; tests pass a fake that marks the argv instead.
    private readonly sandbox: typeof sandboxed = sandboxed,
    // Whether a Claude session was ever written; tests pass a fake instead of reading ~/.claude.
    private readonly hasTranscript: (sessionId: string) => Promise<boolean> = (sessionId) =>
      claudeTranscript(homedir(), sessionId).then((path) => path !== null),
  ) {
    this.config = typeof config === "function" ? config : () => config;
  }

  // Why a running local-model terminal could not come back in its folder, if it could not:
  // restart and hibernate ask first, so they never stop one for good. One the user launched
  // outside the sandbox comes back anywhere.
  private sandboxRefuses(id: string, row: { harness: string; model?: string | null }) {
    if (row.harness !== "claude" || row.model !== LOCAL_MODEL) return undefined;
    const at = this.db
      .query<{ cwd: string | null; unsandboxed: number }, [string]>(
        "SELECT cwd, unsandboxed FROM terminal_sessions WHERE id = ?",
      )
      .get(id);
    return at?.cwd && at.unsandboxed !== 1 ? sandboxRefusal(at.cwd) : undefined;
  }

  // A Claude terminal on the local model starts inside the sandbox (sandbox.ts), resumes too,
  // unless the user launched it outside one (`unsandboxed`); every other launch keeps its argv
  // and the login environment. A sandboxed one gets only sandboxEnv's part of that environment:
  // a token the login shell exports must not reach a model with the web open.
  private async contained(
    harness: Harness,
    model: string | null | undefined,
    unsandboxed: boolean,
    argv: string[],
    cwd: string,
    env: Record<string, string>,
    config: HostConfig,
  ): Promise<{ argv: string[]; env: Record<string, string> }> {
    if (harness !== "claude" || model !== LOCAL_MODEL || unsandboxed) return { argv, env };
    const inside = sandboxEnv(env);
    const base = localModelEnv(config).ANTHROPIC_BASE_URL ?? "";
    return { argv: await this.sandbox(argv, cwd, inside, base), env: inside };
  }

  get env(): Promise<Record<string, string>> {
    return this.loadEnv();
  }

  // Called after every change the list shows: start, attach and detach, overflow, exit,
  // remove. The listener gets no payload; it reads the list again.
  subscribe(listener: () => void): () => void {
    return this.listeners.add(listener);
  }

  list(): TerminalInfo[] {
    return [...this.live.values()].map(view);
  }

  // Pids of the processes the app started directly (not their children).
  pids(): Set<number> {
    const out = new Set<number>();
    for (const l of this.live.values()) if (l.proc && l.proc.exitCode === null) out.add(l.proc.pid);
    return out;
  }

  get(id: string): TerminalInfo | undefined {
    const l = this.live.get(id);
    return l && view(l);
  }

  private launches?: LaunchRequests;
  create(spec: LaunchSpec): Promise<TerminalInfo> {
    this.launches ??= new LaunchRequests(this.db);
    return this.launches.run(spec, () => this.createOnce(spec));
  }
  launchStatus(id: string) {
    this.launches ??= new LaunchRequests(this.db);
    const result = this.launches.get(id);
    if (result?.terminal)
      result.terminal = this.get(result.terminal.id) ?? { ...result.terminal, state: "lost" };
    return result;
  }
  private async createOnce(spec: LaunchSpec): Promise<TerminalInfo> {
    // Everything that awaits comes first: from the count to the insert nothing yields, so
    // concurrent creates cannot all pass the limit.
    const env = await this.env;
    const config = this.config();
    const location = await resolveAnyLocation(config, env, spec.location);
    const { prompt, model, effort, plan, codeMode } = spec;
    // The server checked it already; anything holding the token can call the host too.
    if (spec.unsandboxed && (spec.harness !== "claude" || model !== LOCAL_MODEL))
      throw new LaunchError("only the local model runs in or out of a sandbox");
    const { argv, env: launchEnv } = await this.contained(
      spec.harness,
      model,
      spec.unsandboxed === true,
      installed(
        spec.harness,
        argvFor(spec.harness, config, {
          prompt,
          model,
          effort,
          plan,
          codeMode,
          cwd: location.cwd,
          unsandboxed: spec.unsandboxed,
        }),
      ),
      location.cwd,
      env,
      config,
    );
    this.checkCapacity();
    const own = terminalEnv(spec.harness, config, model, spec.parent);
    const info = this.start(
      spec.harness,
      location,
      argv,
      { ...launchEnv, ...own, ...(codeMode && CODE_MODE_ENV) },
      spec,
    );
    // Its resumes stay in Code Mode, as a restart into it does.
    if (codeMode) this.codeMode.add(info.id);
    return info;
  }

  // Reopens the agent sessions the last host lost, with permission bypass and their id, so
  // windows that still show it attach again. Nothing is typed: the agent waits for the user.
  // One that cannot come back keeps its row lost, with the reason.
  async resumeLost(lost: LostTerminal[]): Promise<void> {
    for (const raw of lost) {
      const row = ResumeRow.safeParse(raw);
      if (!row.success) continue;
      try {
        await this.relaunch(row.data, false);
      } catch (err) {
        const why = `not resumed: ${errorMessage(err)}`;
        this.db.query("UPDATE terminal_sessions SET error = ? WHERE id = ?").run(why, row.data.id);
        log("terminals").error(`${row.data.id} ${why}`);
      }
    }
  }

  // Stops an agent to free its memory and keeps it in the list, with its last screen, as
  // hibernated. Only one that `resume` can bring back: false otherwise, with nothing stopped.
  // `quietMs`: refused when something was typed or pasted into it that recently, which the
  // caller's list, read before it decided, may not show.
  // Not one already being stopped (a restart's window), and not one without a session id:
  // after a host restart only rows with one are shown again (hibernatedRows).
  hibernate(id: string, quietMs = 0): boolean {
    const l = this.live.get(id);
    if (!l?.proc || l.info.state !== "running" || l.stopping) return false;
    if (l.inputAt !== undefined && this.clock.now() - l.inputAt < quietMs) return false;
    const row = lostRow(this.db, id, "running");
    if (!row?.sessionId || !canResume(row) || this.sandboxRefuses(id, row)) return false;
    l.hibernating = true;
    return this.stop(id);
  }

  // The hibernated rows of the last host, back in the list with no process and no screen.
  restore(rows: HibernatedRow[]): void {
    for (const row of rows) {
      const harness = HarnessSchema.safeParse(row.harness);
      if (!harness.success || this.live.has(row.id)) continue;
      const activity = new Activity(IDLE_BYTES[harness.data], () => {}, this.clock);
      activity.end();
      this.live.set(row.id, {
        info: {
          id: row.id,
          harness: harness.data,
          location: row.location,
          cwd: row.cwd,
          ticket: row.ticket,
          name: row.name,
          env: null,
          action: null,
          state: "hibernated",
          exitCode: null,
          signal: null,
          error: null,
          overflowed: false,
          attached: false,
          activity: null,
          lastOutputAt: null,
          lastInputAt: null,
          pid: null,
          startedAt: row.startedAt,
          endedAt: row.hibernatedAt,
        },
        splitter: new Splitter(),
        eof: Promise.resolve(),
        reachedEof: () => {},
        stopping: false,
        snapshotBytes: 0,
        waiters: new Set(),
        activity,
      });
    }
    if (rows.length > 0) this.changed();
  }

  // The user's "Resume" on a lost terminal, and the wake of a hibernated one: the same path,
  // past the crash-loop cap, which it starts again. Undefined when no such terminal is lost.
  async resume(id: string): Promise<TerminalInfo | undefined> {
    const raw = lostRow(this.db, id);
    if (!raw) return undefined;
    const row = ResumeRow.safeParse({ ...raw, resumes: 0 });
    if (!row.success) throw new LaunchError("this terminal has no session to resume");
    return (await this.relaunch(row.data, true)) ?? this.get(id);
  }

  // Claude terminals restarted into Code Mode. Claude Code refuses to resume such a session
  // without the variable, so every later restart of the row passes it again, with the plugins
  // `terminals.codeModeOff` turns off. If Code Mode still did not start (a mod missing from that
  // list), the row keeps the variable anyway; Remove drops it.
  // A terminal created in Code Mode (the tree's button) is marked here too.
  // ponytail: in memory only, so after a host restart the resume of such a session fails; the
  // owner declined the column on 2026-12-09: persist it in terminal_sessions when he asks.
  private readonly codeMode = new Set<string>();

  // "Restart": stops a running agent and reopens it in the same row, so its id (and with it
  // AOS_AGENT_ID) stays. Undefined when there is no such terminal; refused, with nothing
  // stopped, when it is not running or has no session to come back to. `codeMode` starts a
  // new Claude session in Code Mode instead of resuming this one.
  async restart(id: string, opts: RestartOptions = {}): Promise<RestartResult | undefined> {
    const l = this.live.get(id);
    if (!l) return undefined;
    if (l.info.state !== "running" || !l.proc || l.stopping) return { refused: "not_running" };
    if (opts.codeMode && l.info.harness !== "claude") return { refused: "not_claude" };
    const raw = lostRow(this.db, id, "running");
    // A new session needs no session id to come back to.
    const schema = opts.codeMode ? RelaunchRow : ResumeRow;
    const row = raw && schema.safeParse({ ...raw, resumes: 0 });
    if (!row?.success) return { refused: "no_session" };
    const refused = this.sandboxRefuses(id, row.data);
    if (refused)
      throw new LaunchError(`not restarted: the local model cannot run there, ${refused}`);
    this.stop(id);
    // Row and state are both `exited` by the time the waiter wakes (see exited()).
    await new Promise<void>((resolve) => {
      const check = () => {
        if (l.info.state === "running") return;
        l.waiters.delete(check);
        resolve();
      };
      l.waiters.add(check);
      check();
    });
    try {
      // A concurrent restart that claimed the row first leaves this one the same terminal; a
      // Code Mode restart says so, since that terminal is not the new session it asked for.
      const started = await this.relaunch(row.data, true, "exited", opts.codeMode === true);
      if (!started && opts.codeMode) return { refused: "claimed" };
    } catch (err) {
      const why = `not restarted: ${errorMessage(err)}`;
      this.db.query("UPDATE terminal_sessions SET error = ? WHERE id = ?").run(why, id);
      log("terminals").error(`${id} ${why}`);
      throw err;
    }
    const terminal = this.get(id);
    return terminal ? { terminal } : undefined;
  }

  // Undefined when another call claimed the row first. `fresh` starts a new session in the row
  // instead of resuming its own, and forgets the old session id until the new one is seen.
  private async relaunch(
    r: z.infer<typeof ResumeRow>,
    manual: boolean,
    from: "lost" | "exited" = "lost",
    fresh = false,
  ) {
    const env = await this.env;
    const config = this.config();
    const location = await resolveAnyLocation(config, env, r.location);
    const codeMode = r.harness === "claude" && (fresh || this.codeMode.has(r.id));
    // Claude names its session when it starts but writes it only after the first message, and
    // `--resume` of one never written exits at once: such a row starts a new session instead.
    const unwritten =
      !fresh &&
      r.harness === "claude" &&
      r.sessionId !== null &&
      !(await this.hasTranscript(r.sessionId));
    if (unwritten)
      log("terminals").info(
        `${r.id}: session ${r.sessionId} was never written, starting a new one`,
      );
    const { argv, env: launchEnv } = await this.contained(
      r.harness,
      r.model,
      r.unsandboxed,
      installed(
        r.harness,
        argvFor(r.harness, config, {
          cwd: location.cwd,
          ...(fresh || unwritten
            ? {}
            : r.sessionId === null
              ? { pick: true }
              : { resume: r.sessionId }),
          model: r.model ?? undefined,
          effort: r.effort ?? undefined,
          ...(codeMode && { codeMode }),
          unsandboxed: r.unsandboxed,
        }),
      ),
      location.cwd,
      env,
      config,
    );
    this.checkCapacity();
    const own = terminalEnv(r.harness, config, r.model ?? undefined, r.parent ?? undefined);
    // Claimed in the same statement that checks it is still in the source state: never resumed twice.
    const claim = this.db
      .query(
        `UPDATE terminal_sessions SET state = 'running', error = NULL, exit_code = NULL,
           resumes = CASE WHEN ? THEN 1 ELSE resumes + 1 END,
           session_id = CASE WHEN ? THEN NULL ELSE session_id END,
           signal = NULL, ended_at = NULL, hibernated_at = NULL, rest_since = NULL, cwd = ?,
           started_at = ?
         WHERE id = ? AND state = ?`,
      )
      .run(manual ? 1 : 0, fresh ? 1 : 0, location.cwd, new Date().toISOString(), r.id, from);
    if (claim.changes !== 1) return undefined;
    // Marked only once this call owns the row, so a restart that lost the claim changes nothing.
    if (fresh) this.codeMode.add(r.id);
    return this.start(
      r.harness,
      location,
      argv,
      { ...launchEnv, ...own, ...(codeMode && CODE_MODE_ENV) },
      {
        id: r.id,
        ticket: r.ticket ?? undefined,
        name: r.name,
        model: r.model ?? undefined,
        effort: r.effort ?? undefined,
      },
    );
  }

  // Runs the env provider's create in a visible terminal. Whether it worked is decided later,
  // by the provider's list, when something launches in the new env.
  async createEnv(req: CreateEnvRequest, size: { cols?: number; rows?: number } = {}) {
    const env = await this.env;
    const cfg = this.config().envs;
    const argv = createArgv(cfg, req);
    // From here to the start nothing yields: two commands on one env cannot both pass.
    this.checkEnvCommand({ action: "create", env: req.name });
    const location = { id: "envs", label: "envs", cwd: cfg?.root ?? "" };
    return this.start(
      "env",
      location,
      argv,
      env,
      { ...size, ticket: req.branch },
      {
        env: req.name,
        action: "create",
      },
    );
  }

  // Runs one of the env provider's commands in a visible terminal at its root. The env must
  // be listed by the provider right now; the conflict rules are in envs/actions.ts.
  async runEnv(req: RunEnvRequest, size: { cols?: number; rows?: number } = {}) {
    const env = await this.env;
    const cfg = this.config().envs;
    const argv = envActionArgv(cfg, req);
    if (!cfg) throw new LaunchError("no env provider configured");
    const name = req.name ?? null;
    if (name !== null && !(await launchEnvs(cfg, env)).some((e) => e.name === name))
      throw new LaunchError(`env ${name} is not listed by the env provider`);
    const root = await realpath(cfg.root).catch(() => {
      throw new LaunchError(`root ${cfg.root} does not exist`);
    });
    // From here to the start nothing yields.
    this.checkEnvCommand({ action: req.action, env: name });
    if (req.action === "remove" && name !== null) this.checkRemovable(join(root, name), name);
    const location = { id: "envs", label: "envs", cwd: root };
    return this.start("env", location, argv, env, size, { env: name, action: req.action });
  }

  private checkEnvCommand(next: Running) {
    this.checkCapacity();
    const why = conflict(next, runningCommands(this.infos()));
    if (why) throw new LaunchError(why);
  }

  private checkRemovable(dir: string, name: string) {
    const why = removeBlocker(this.infos(), dir, name);
    if (why) throw new LaunchError(why);
  }

  private infos() {
    return [...this.live.values()].map((l) => l.info);
  }

  private checkCapacity() {
    const running = [...this.live.values()].filter((l) => l.info.state === "running").length;
    if (running >= MAX_TOTAL) throw new LaunchError(`at most ${MAX_TOTAL} terminals`);
  }

  private start(
    kind: TerminalKind,
    location: Location,
    argv: string[],
    env: Record<string, string>,
    // `id` is a resumed terminal's own, its row already claimed.
    spec: {
      id?: string;
      ticket?: string;
      name?: string | null;
      model?: string;
      effort?: string;
      parent?: string;
      unsandboxed?: boolean;
      cols?: number;
      rows?: number;
    },
    command: Pick<TerminalInfo, "env" | "action"> = { env: null, action: null },
  ): TerminalInfo {
    const { cols, rows } = clampSize(spec.cols ?? 120, spec.rows ?? 32);
    const resumed = spec.id !== undefined;

    const info: TerminalInfo = {
      id: spec.id ?? crypto.randomUUID(),
      harness: kind,
      location: location.id,
      cwd: location.cwd,
      ticket: spec.ticket ?? null,
      name: spec.name ?? null,
      ...command,
      state: "running",
      exitCode: null,
      signal: null,
      error: null,
      overflowed: false,
      attached: false,
      activity: null,
      lastOutputAt: null,
      lastInputAt: null,
      pid: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
    };
    let reachedEof = () => {};
    const eof = new Promise<void>((resolve) => {
      reachedEof = resolve;
    });
    const l: Live = {
      info,
      splitter: new Splitter(),
      eof,
      reachedEof,
      stopping: false,
      snapshotBytes: 0,
      waiters: new Set(),
      activity: new Activity(IDLE_BYTES[kind], () => this.changed(), this.clock),
      run: crypto.randomUUID(),
    };
    l.screen = new Screen(
      cols,
      rows,
      (bytes) => this.forward(l, bytes),
      () => this.overflowed(l),
    );
    // A hibernated terminal that wakes leaves its old screen behind.
    this.live.get(info.id)?.screen?.dispose();
    this.live.set(info.id, l);
    this.evictExited();

    try {
      l.proc = Bun.spawn(argv, {
        cwd: location.cwd,
        env: {
          ...prependPath(env, [join(APP_ROOT, "bin"), dirname(process.execPath)]),
          ...(isAgentHarness(kind) ? { AOS_AGENT_ID: info.id } : {}),
          AOS_URL: `http://localhost:${this.config().port}`,
          [RUN_VAR]: l.run,
        },
        terminal: {
          cols,
          rows,
          data: (_t, bytes) => {
            l.screen?.write(l.splitter.push(bytes));
            l.activity.output(bytes.length);
            wake(l);
          },
          exit: () => l.reachedEof(),
        },
      });
    } catch (err) {
      info.state = "failed";
      info.error = errorMessage(err);
      info.endedAt = new Date().toISOString();
      if (resumed)
        this.db
          .query(
            "UPDATE terminal_sessions SET state = 'failed', error = ?, ended_at = ? WHERE id = ?",
          )
          .run(info.error, info.endedAt, info.id);
      else this.insert(info, spec);
      this.changed();
      return this.get(info.id) as TerminalInfo;
    }
    if (!resumed) this.insert(info, spec);
    this.changed();
    void l.proc.exited.then(async (code) => {
      await Promise.race([l.eof, Bun.sleep(EOF_GRACE_MS)]);
      this.exited(l, code);
    });
    return this.get(info.id) as TerminalInfo;
  }

  // Sets the attached client. The switch happens in the screen queue, so the new client
  // gets the snapshot of everything before it and every byte after it, and the check for a
  // window already holding the terminal cannot race another attach.
  attach(id: string, client: Client, take = false): boolean {
    const l = this.live.get(id);
    if (!l?.screen) return false;
    l.screen.attach((snapshot: Snapshot) => {
      // A window that closed while waiting in the queue must not displace a healthy one.
      if (!client.isOpen()) return;
      const previous = l.client;
      if (previous && previous !== client && previous.isOpen() && !take) {
        client.send(JSON.stringify({ type: "busy" }));
        client.close(4409, "busy");
        return;
      }
      if (previous && previous !== client) {
        previous.send(JSON.stringify({ type: "takeover" }));
        previous.close(4001, "takeover");
      }
      l.client = client;
      // The program redraws for the new window; that is not it working.
      l.activity.mute();
      this.changed();
      const message = JSON.stringify({ type: "snapshot", ...snapshot });
      l.snapshotBytes = Buffer.byteLength(message);
      client.send(message);
      if (l.info.state !== "running") client.send(JSON.stringify(exitMessage(l.info)));
    });
    return true;
  }

  detach(id: string, client: Client): void {
    const l = this.live.get(id);
    if (l?.client !== client) return;
    l.client = undefined;
    this.changed();
  }

  input(id: string, client: Client, data: string): void {
    const l = this.live.get(id);
    if (l?.client !== client || l.info.state !== "running") return;
    // Keys typed echo back; the work they start lasts longer than the mute.
    l.activity.mute();
    if (typedInput(data)) l.inputAt = this.clock.now();
    l.proc?.terminal?.write(data);
  }

  resize(id: string, client: Client, cols: number, rows: number): void {
    const l = this.live.get(id);
    if (l?.client !== client || l.info.state !== "running") return;
    const size = clampSize(cols, rows);
    l.activity.mute();
    l.proc?.terminal?.resize(size.cols, size.rows);
    l.screen?.resize(size.cols, size.rows);
  }

  // The screen as text, without attaching: the open window keeps its place.
  // A terminal restored hibernated has no screen yet: it reads as empty, not as missing, so a
  // send to it can still wake it.
  read(id: string, lines = READ_LINES): Promise<ScreenText | undefined> {
    const l = this.live.get(id);
    if (!l) return Promise.resolve(undefined);
    const screen = l.screen;
    if (!screen) return Promise.resolve({ text: "", seq: 0, state: l.info.state });
    const count = Math.min(Math.max(1, Math.floor(lines)), MAX_READ_LINES);
    const seq = screen.seq;
    return new Promise((resolve) =>
      screen.text(count, (text) => resolve({ text, seq, state: l.info.state })),
    );
  }

  peek(id: string): Promise<ScreenAnsi | undefined> {
    const l = this.live.get(id);
    const screen = l?.screen;
    if (!l || !screen) return Promise.resolve(undefined);
    const seq = screen.seq;
    return new Promise((resolve) =>
      screen.peek((shot) => resolve({ ...shot, seq, state: l.info.state })),
    );
  }

  // Input from an agent, not from the attached window. A paste is marked as one when the
  // program asked for it, so a multi-line text is not sent line by line; "only" sends nothing
  // when it did not.
  write(id: string, data: string, { paste = false }: { paste?: PasteMode } = {}): boolean {
    const l = this.live.get(id);
    if (!l?.proc?.terminal || l.info.state !== "running") return false;
    const marked = paste !== false && l.screen?.bracketedPaste === true;
    if (paste === "only" && !marked) return false;
    l.activity.mute();
    l.inputAt = this.clock.now();
    l.proc.terminal.write(marked ? `${PASTE_START}${unmarked(data)}${PASTE_END}` : data);
    return true;
  }

  // Resolves on exit, once output newer than `after` has been quiet for `quietMs`, or at
  // `timeoutMs`.
  waitFor(
    id: string,
    { after = 0, quietMs = QUIET_MS, timeoutMs = 30_000 }: WaitOptions,
  ): Promise<WaitResult | undefined> {
    const l = this.live.get(id);
    if (!l?.screen) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      let quiet: Timer | undefined;
      const done = (reason: WaitResult["reason"]) => {
        clearTimeout(quiet);
        clearTimeout(limit);
        l.waiters.delete(check);
        resolve({ reason, seq: l.screen?.seq ?? 0, state: l.info.state });
      };
      const check = () => {
        if (l.info.state !== "running") return done("exit");
        if ((l.screen?.seq ?? 0) <= after) return;
        clearTimeout(quiet);
        quiet = setTimeout(() => done("idle"), quietMs);
      };
      const limit = setTimeout(() => done("timeout"), timeoutMs);
      l.waiters.add(check);
      check();
    });
  }

  // SIGHUP to the whole process group, SIGKILL if it is still there after 5 s. The kill
  // goes to the group even when the leader has already exited: descendants that ignore
  // SIGHUP keep it alive, and a pid is not reused while its group still has members.
  stop(id: string): boolean {
    const l = this.live.get(id);
    if (!l?.proc || l.info.state !== "running") return false;
    l.stopping = true;
    signalGroup(l.proc.pid, "SIGHUP");
    l.killTimer ??= setTimeout(() => {
      if (l.proc) signalGroup(l.proc.pid, "SIGKILL");
    }, KILL_AFTER_MS);
    return true;
  }

  // The user's name for a terminal, running or ended; a change event only when it changes.
  rename(id: string, name: string | null): boolean {
    const l = this.live.get(id);
    if (!l) return false;
    if (l.info.name !== name) {
      l.info.name = name;
      // Kept with the row, so a resumed terminal has its name back.
      this.db.query("UPDATE terminal_sessions SET name = ? WHERE id = ?").run(name, id);
      this.changed();
    }
    return true;
  }

  // Frees an ended terminal and its screen.
  remove(id: string): boolean {
    const l = this.live.get(id);
    if (!l || l.info.state === "running") return false;
    // Removed as it sleeps, or lost: the row ends, so the next host does not bring it back and
    // a wake already under way finds nothing to claim (`relaunch` claims a `lost` row).
    if (l.info.state === "hibernated" || l.info.state === "lost")
      this.db
        .query("UPDATE terminal_sessions SET hibernated_at = NULL, state = 'exited' WHERE id = ?")
        .run(id);
    l.client?.close(4002, "removed");
    l.activity.end();
    l.screen?.dispose();
    this.live.delete(id);
    this.codeMode.delete(id);
    this.changed();
    return true;
  }

  // Host shutdown: no terminal outlives the process that owns its PTY. Every group that
  // was running is killed, including those whose leader exited during the grace period.
  async stopAll(graceMs = 1000): Promise<void> {
    this.closing = true;
    const running = [...this.live.values()].filter((l) => l.info.state === "running" && l.proc);
    for (const l of running) signalGroup(l.proc?.pid ?? 0, "SIGHUP");
    await Promise.race([Promise.all(running.map((l) => l.proc?.exited)), Bun.sleep(graceMs)]);
    for (const l of running) signalGroup(l.proc?.pid ?? 0, "SIGKILL");
    // What left the groups (a detached broker, nohup): ended before the host goes.
    await Promise.all(
      running.map((l) => (l.run ? sweepLeftovers(l.run, l.info.id, { graceMs }) : null)),
    );
  }

  private forward(l: Live, bytes: Uint8Array): void {
    const client = l.client;
    if (!client) return;
    if (dropIfSlow(client, l.snapshotBytes)) {
      l.client = undefined;
      this.changed();
    } else client.send(bytes);
  }

  private overflowed(l: Live): void {
    l.info.overflowed = true;
    this.changed();
    const client = l.client;
    if (!client) return;
    l.client = undefined;
    client.send(JSON.stringify({ type: "overflow" }));
    client.close(4004, "overflow");
  }

  // Runs once the process has exited and its output is drained (or the grace ran out).
  private exited(l: Live, code: number): void {
    l.screen?.write(l.splitter.flush());
    const signal = l.proc?.signalCode ?? null;
    const hibernated = l.hibernating === true && !this.closing;
    l.info.state = hibernated ? "hibernated" : "exited";
    l.info.exitCode = signal ? null : code;
    l.info.signal = signal;
    l.info.endedAt = new Date().toISOString();
    l.activity.end();
    l.proc?.terminal?.close();
    // Nothing a launch started outlives it, however it ended (stopped, hibernated, or on its
    // own: a `nohup` child survived that until 2026-12-14). Its group gets SIGHUP, then SIGKILL
    // (a system binary under SIP hides its environment, so only the group reaches it), and
    // whatever carries its token, in the group or out of it, is ended (leftovers.ts).
    const group = l.proc?.pid ?? 0;
    signalGroup(group, "SIGHUP");
    setTimeout(() => signalGroup(group, "SIGKILL"), KILL_AFTER_MS).unref();
    if (l.run) void sweepLeftovers(l.run, l.info.id);
    // Killed by the host's own shutdown: its row stays running, so the next host marks it lost
    // and resumes it, as after a crash.
    if (hibernated)
      this.db
        .query(
          "UPDATE terminal_sessions SET state = 'lost', hibernated_at = ?1, ended_at = ?1, resumes = 0 WHERE id = ?2",
        )
        .run(l.info.endedAt, l.info.id);
    else if (!this.closing)
      this.db
        .query(
          "UPDATE terminal_sessions SET state = 'exited', exit_code = ?, signal = ?, ended_at = ? WHERE id = ?",
        )
        .run(l.info.exitCode, signal, l.info.endedAt, l.info.id);
    this.changed();
    wake(l);
    // Queued behind the last output, so the window sees the final screen before the notice.
    l.screen?.attach(() => l.client?.send(JSON.stringify(exitMessage(l.info))));
  }

  private changed(): void {
    this.listeners.notify();
  }

  private insert(
    info: TerminalInfo,
    spec: { model?: string; effort?: string; parent?: string; unsandboxed?: boolean },
  ): void {
    // Rows of terminals that ended long ago go with each new one; Usage names its sessions
    // from this table, so the window covers its months.
    this.db
      .query(
        "DELETE FROM terminal_sessions WHERE state IN ('exited', 'failed', 'lost') AND hibernated_at IS NULL AND ended_at < ?",
      )
      .run(new Date(Date.now() - TERMINAL_KEEP_MS).toISOString());
    this.db
      .query(
        `INSERT INTO terminal_sessions (id, harness, location, cwd, ticket, state, error, started_at, ended_at, model, effort, parent_id, unsandboxed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        info.id,
        info.harness,
        info.location,
        info.cwd,
        info.ticket,
        info.state,
        info.error,
        info.startedAt,
        info.endedAt,
        spec.model ?? null,
        spec.effort ?? null,
        // The server's setParent stays the backfill for a launch whose answer it never got.
        spec.parent ?? null,
        spec.unsandboxed ? 1 : 0,
      );
  }

  private evictExited(): void {
    // A hibernated terminal is still the user's open one: it is never evicted, and does not
    // push the ended ones out.
    const ended = [...this.live.values()].filter(
      (l) => l.info.state !== "running" && l.info.state !== "hibernated",
    );
    const open = this.live.size - ended.length;
    for (const l of ended.slice(0, Math.max(0, ended.length - Math.max(0, MAX_KEPT - open))))
      this.remove(l.info.id);
  }
}
