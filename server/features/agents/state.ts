import type { Database } from "bun:sqlite";
import { type FSWatcher, watch } from "node:fs";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { isStateless } from "../../../shared/harness-capabilities.ts";
import { errorMessage } from "../../error-message.ts";
import { log } from "../../log.ts";
import {
  type AgentInfo,
  Listeners,
  type TerminalInfo,
  type Terminals,
} from "../terminals/contract.ts";
import { decorated } from "../terminals/decorated.ts";
import { claudeTranscript } from "../terminals/transcript.ts";
import {
  AGENTS,
  agyLog,
  agyStreamed,
  claimFreehand,
  claudeSession,
  codexRollouts,
  codexState,
  freehandSessions,
  grokSessions,
  lsofOpenFiles,
  type OpenFiles,
  type Rollout,
  START_SLACK_MS,
} from "./discovery.ts";
import { claudeDoing, codexDoing, type Doing } from "./doing.ts";

// Each agent terminal's session id and state, read from the files its harness keeps (ADR
// 0008): Claude's `~/.claude/sessions/<pid>.json`, Grok's active sessions and the rollout
// a Codex process holds open. Nothing is injected into the launch. The server reads them, so the PTY host and
// its protocol stay as they are.

// Codex writes no file the app can watch for its sessions, so its rollout is read this often
// while a Codex terminal runs; Claude rewrites its session file only when its state changes,
// so a working Claude's transcript is read as often, for the tool it runs now.
const POLL_EVERY_MS = 2000;
const DEBOUNCE_MS = 150;

const same = (a: AgentInfo | undefined, b: AgentInfo) =>
  a?.sessionId === b.sessionId &&
  a?.state === b.state &&
  a?.asks === b.asks &&
  a?.title === b.title &&
  a?.prompt === b.prompt &&
  a?.lastMessage === b.lastMessage &&
  a?.question === b.question &&
  a?.tool === b.tool &&
  a?.ask?.kind === b.ask?.kind;

// What the agent works on, and a turn that ended on a decision as a question. Only a waiting
// agent asks: a working one's last message belongs to its previous turn. The question's text
// goes only with the question its harness says it waits on.
const asked = (info: AgentInfo, { decides, question, tool, ...doing }: Doing): AgentInfo => ({
  ...info,
  ...doing,
  ...(tool && info.state === "working" && { tool }),
  ...(question && info.asks === "question" && { question }),
  ...(decides &&
    info.state === "needs_you" &&
    !info.asks && { asks: "question" as const, ask: { kind: "decision" as const } }),
});

// lsof costs a process per call and the 2 s timer made 10,000 a day. A host change always reads
// again; between them a /resume or /new inside Codex shows up at most this late.
const OPEN_FILES_EVERY_MS = 10_000;

export type TrackerDeps = {
  home: string;
  db: Database;
  openFiles?: OpenFiles;
  // How long a timer's read of Codex's open files is reused; OPEN_FILES_EVERY_MS by default.
  openFilesEveryMs?: number;
  // A terminal started a new agent session (objectives/store.ts files it under its objective).
  onSession?: (t: TerminalInfo, sessionId: string) => void;
};

export class AgentTracker {
  private readonly info = new Map<string, AgentInfo>();
  // Hibernated when last read.
  private readonly asleep = new Set<string>();
  // The rollout each Codex terminal writes, last seen open.
  private readonly rollouts = new Map<string, Rollout>();
  // Codex terminals holding more than one rollout open: sub-agents at work.
  private readonly several = new Set<string>();
  // What each terminal's transcript said at the size it had, so an unchanged one is not read
  // again.
  private readonly doing = new Map<string, { path: string; size: number; doing: Doing }>();
  // The conversation each agy terminal's log named at the size it had, for the same reason.
  private readonly agyLogs = new Map<string, { path: string; size: number; id: string | null }>();
  private readonly listeners = new Listeners();
  private terminals: TerminalInfo[] = [];
  private busy = false;
  private wantList = false;
  private wantRead = false;

  constructor(
    private readonly inner: Pick<Terminals, "list" | "subscribe">,
    private readonly deps: TrackerDeps,
  ) {}

  // Called when an agent's session or state changed.
  subscribe(listener: () => void): () => void {
    return this.listeners.add(listener);
  }

  // What the files say of terminal `id`'s agent, as last read.
  infoOf(id: string): AgentInfo | undefined {
    return this.info.get(id);
  }

  decorate(t: TerminalInfo): TerminalInfo {
    return { ...t, agent: AGENTS.has(t.harness) ? (this.info.get(t.id) ?? null) : null };
  }

  // Reads the list on every host change, Claude's records when its directory changes, and a
  // Codex rollout while one runs. Returns the stop.
  start(): () => void {
    const off = this.inner.subscribe(() => this.kick(true));
    this.kick(true);
    let watcher: FSWatcher | undefined;
    let timer: Timer | undefined;
    try {
      watcher = watch(join(this.deps.home, ".claude", "sessions"), () => {
        clearTimeout(timer);
        timer = setTimeout(() => this.kick(false), DEBOUNCE_MS);
      });
      watcher.on("error", () => watcher?.close());
    } catch {
      // No Claude on this machine: its terminals keep a null state.
    }
    const poll = setInterval(() => {
      if (this.polls()) this.kick(false);
    }, POLL_EVERY_MS);
    poll.unref();
    return () => {
      off();
      watcher?.close();
      clearTimeout(timer);
      clearInterval(poll);
    };
  }

  // Whether a timer must read again: a running Codex, or a Claude at work.
  polls(): boolean {
    return this.terminals.some(
      (t) =>
        t.state === "running" &&
        (t.harness === "codex" ||
          (t.harness === "claude" && this.info.get(t.id)?.state === "working")),
    );
  }

  // One update at a time; a request during one runs once it ends. `list` reads the terminals
  // from the host first.
  kick(list: boolean): Promise<void> {
    if (list) this.wantList = true;
    else this.wantRead = true;
    if (this.busy) return Promise.resolve();
    this.busy = true;
    return (async () => {
      try {
        while (this.wantList || this.wantRead) {
          const fetch = this.wantList;
          this.wantList = false;
          this.wantRead = false;
          if (fetch) this.terminals = await this.inner.list();
          await this.update(this.terminals, fetch);
        }
      } catch (err) {
        log("agent state").error(errorMessage(err));
      } finally {
        this.busy = false;
      }
    })();
  }

  private async update(list: TerminalInfo[], fresh: boolean): Promise<void> {
    const { home } = this.deps;
    const running = (h: string) => list.filter((t) => t.harness === h && t.state === "running");
    const grok = running("grok").length > 0 ? await grokSessions(home) : new Map();
    const heldPids = [...running("codex"), ...running("agy")].flatMap((t) =>
      t.pid === null ? [] : [t.pid],
    );
    const held = await this.openFiles(heldPids, fresh);
    const freehand = await this.freehandClaims(running("freehand"));
    let changed = false;
    for (const t of list) {
      if (!AGENTS.has(t.harness)) continue;
      const prev = this.info.get(t.id);
      // A hibernated agent is as it was when it went to sleep: still waiting for the user. One
      // the host brought back at its start is known only by its row.
      if (t.state === "hibernated") {
        this.asleep.add(t.id);
        // Put to sleep by hand mid-turn: the turn was cut, so it no longer works.
        if (prev && prev.state !== "needs_you") {
          const { tool: _cut, ...rest } = prev;
          this.info.set(t.id, { ...rest, state: "needs_you" });
          changed = true;
        }
        if (prev) continue;
        this.info.set(t.id, { sessionId: this.stored(t.id), state: "needs_you" });
        changed = true;
        continue;
      }
      // An ended agent still says what it worked on.
      const kept: AgentInfo = {
        sessionId: prev?.sessionId ?? null,
        state: null,
        ...(prev?.title && { title: prev.title }),
        ...(prev?.prompt && { prompt: prev.prompt }),
        ...(prev?.lastMessage && { lastMessage: prev.lastMessage }),
      };
      let next: AgentInfo = kept;
      if (t.state === "running" && t.pid !== null) {
        if (t.harness === "claude") {
          const session = await claudeSession(home, t.pid, Date.parse(t.startedAt));
          if (session?.sessionId) {
            // Found once per session; /clear starts another.
            const known = this.doing.get(t.id)?.path;
            const path = known?.endsWith(`/${session.sessionId}.jsonl`)
              ? known
              : await claudeTranscript(home, session.sessionId);
            next = asked(session, path ? await this.read(t.id, path, claudeDoing) : {});
          } else next = session ?? kept;
        } else if (t.harness === "grok") next = { ...kept, sessionId: grok.get(t.pid) ?? null };
        else if (t.harness === "agy") {
          const log = agyLog(home, held.get(t.pid) ?? [], Date.parse(t.startedAt));
          const sessionId = log === null ? null : await this.streamed(t.id, log);
          next = { ...kept, sessionId: sessionId ?? kept.sessionId };
        } else if (t.harness === "freehand")
          next = { ...kept, sessionId: freehand.get(t.id) ?? kept.sessionId };
        else {
          const rollout = this.codexRollout(t.id, held.get(t.pid) ?? []);
          if (rollout) {
            const doing = await this.read(t.id, rollout.path, codexDoing);
            // Its turn is still running while a question waits, but it waits on the user.
            next = asked(
              doing.question
                ? { sessionId: rollout.id, state: "needs_you", asks: "question" }
                : { sessionId: rollout.id, state: await codexState(rollout.path) },
              doing,
            );
          }
        }
      }
      // Just woken: unread (null) until its new process's session is seen, so a message is not
      // pasted into a prompt that is not up yet. Grok's and agy's state is never read, so they do
      // not wait.
      if (this.asleep.has(t.id) && t.state === "running") {
        if (next.state === null && !isStateless(t.harness)) {
          if (this.info.delete(t.id)) changed = true;
          continue;
        }
        this.asleep.delete(t.id);
      }
      if (same(prev, next)) continue;
      this.info.set(t.id, next);
      changed = true;
      if (next.sessionId !== null && next.sessionId !== prev?.sessionId) {
        this.deps.db
          .query("UPDATE terminal_sessions SET session_id = ? WHERE id = ?")
          .run(next.sessionId, t.id);
        this.deps.onSession?.(t, next.sessionId);
      }
    }
    // Every map is pruned against the list: a terminal dropped above (just woken, no state yet)
    // is in none of `info`'s keys but may still hold the others.
    const ids = new Set(list.map((t) => t.id));
    for (const kept of [
      this.info,
      this.asleep,
      this.rollouts,
      this.several,
      this.doing,
      this.agyLogs,
    ])
      for (const id of [...kept.keys()]) if (!ids.has(id)) kept.delete(id);
    if (changed) this.listeners.notify();
  }

  // What a transcript says, read again only when it grew.
  private async read(
    id: string,
    path: string,
    from: (path: string) => Promise<Doing>,
  ): Promise<Doing> {
    const size = Bun.file(path).size;
    const known = this.doing.get(id);
    if (known?.path === path && known.size === size) return known.doing;
    const doing = await from(path);
    this.doing.set(id, { path, size, doing });
    return doing;
  }

  // The session id kept in terminal `id`'s row: a resume's, or the last one seen.
  private stored(id: string): string | null {
    return (
      this.deps.db
        .query<{ id: string | null }, [string]>(
          "SELECT session_id AS id FROM terminal_sessions WHERE id = ?",
        )
        .get(id)?.id ?? null
    );
  }

  // Which FreeHand session each running FreeHand terminal is in (discovery.ts). A terminal not
  // seen since the server started knows its row's: the session it resumed, or the last one.
  private async freehandClaims(list: TerminalInfo[]): Promise<Map<string, string | null>> {
    if (list.length === 0) return new Map();
    const terminals = await Promise.all(
      list.map(async (t) => ({
        id: t.id,
        // FreeHand records the folder as the kernel resolves it.
        cwd: await realpath(t.cwd).catch(() => t.cwd),
        startedMs: Date.parse(t.startedAt),
        known: this.info.has(t.id) ? (this.info.get(t.id)?.sessionId ?? null) : this.stored(t.id),
      })),
    );
    const since = Math.min(...terminals.map((t) => t.startedMs)) - START_SLACK_MS;
    const ids = new Set(list.map((t) => t.id));
    const claimed = this.deps.db
      .query<{ id: string; sid: string }, []>(
        "SELECT id, session_id AS sid FROM terminal_sessions WHERE harness = 'freehand' AND session_id IS NOT NULL",
      )
      .all()
      .flatMap((r) => (ids.has(r.id) ? [] : [r.sid]));
    return claimFreehand(terminals, await freehandSessions(this.deps.home, since), claimed);
  }

  // The conversation an agy log names, read again only when it grew.
  private async streamed(id: string, path: string): Promise<string | null> {
    const size = Bun.file(path).size;
    const known = this.agyLogs.get(id);
    if (known?.path === path && known.size === size) return known.id;
    const streamed = await agyStreamed(path);
    this.agyLogs.set(id, { path, size, id: streamed });
    return streamed;
  }

  private held?: { at: number; pids: string; files: Awaited<ReturnType<OpenFiles>> };

  private async openFiles(pids: number[], fresh: boolean) {
    const key = pids.join();
    const every = this.deps.openFilesEveryMs ?? OPEN_FILES_EVERY_MS;
    const last = this.held;
    if (!fresh && last && last.pids === key && Date.now() - last.at < every) return last.files;
    const files = await (this.deps.openFiles ?? lsofOpenFiles)(pids);
    this.held = { at: Date.now(), pids: key, files };
    return files;
  }

  // The rollout a Codex terminal writes, once seen open. null while it holds several: each
  // sub-agent writes its own, so one file's time says nothing about the others (the hibernator
  // then leaves it alone).
  rolloutPath(id: string): string | null {
    return this.several.has(id) ? null : (this.rollouts.get(id)?.path ?? null);
  }

  // A Codex terminal's rollout is the one its process holds open: Codex creates it on the
  // first message, appends to the old one on a resume and switches on /resume or /new. When
  // nothing is open the last one seen stays.
  // ponytail: with several open (sub-agents), the known one or else the oldest wins; read
  // their session_meta if a sub-agent's ever does.
  private codexRollout(id: string, files: string[]): Rollout | undefined {
    const open = codexRollouts(this.deps.home, files);
    if (open.length > 1) this.several.add(id);
    else this.several.delete(id);
    const known = this.rollouts.get(id);
    const next = open.find((r) => r.path === known?.path) ?? open[0] ?? known;
    if (next) this.rollouts.set(id, next);
    return next;
  }
}

// The terminals with each agent's session and state.
export const withAgents = (inner: Terminals, tracker: AgentTracker): Terminals =>
  decorated(
    inner,
    (t) => tracker.decorate(t),
    (listener) => tracker.subscribe(listener),
  );
