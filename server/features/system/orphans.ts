import { basename } from "node:path";
import {
  type Orphan,
  OrphanFamily,
  type OrphanReason,
  type StopOrphanResult,
  type StopOrphansResult,
} from "../../../shared/orphans.ts";
import { errorMessage } from "../../error-message.ts";
import { footprintKb } from "../../footprint.ts";
import { commandLine, run } from "../../run.ts";
import type { CoordinationStore } from "../coordination/store.ts";
import { parseLstart } from "../sessions/scan.ts";
import type { Terminals } from "../terminals/contract.ts";

// Processes left behind (shared/orphans.ts): the rules, the list and a stop that never hits a
// reused pid. Listing is all the app does on its own; only the user's click stops one.

const HOUR_MS = 3_600_000;
const HOST_CHILD_MS = 2 * 60_000;
const STOP_WAIT_MS = 5_000;
const STOP_POLL_MS = 250;

export type Proc = { pid: number; ppid: number; startedAt: Date; exe: string };

// `ps -o pid=,ppid=,lstart=,comm=` under LC_ALL=C and TZ=UTC: lstart in UTC whatever zone this
// process runs in (sessions/scan.ts reads it), and comm (argv[0], spaces and all) goes last.
const LINE = /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s+(.+?)\s*$/;

export function parseProcs(text: string): Proc[] {
  const out: Proc[] = [];
  for (const line of text.split("\n")) {
    const m = LINE.exec(line);
    if (!m) continue;
    const at = parseLstart(m[3] as string);
    if (at === null) continue;
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      startedAt: new Date(at),
      exe: m[4] as string,
    });
  }
  return out;
}

// The family by the executable's own name, never a substring: `containermanagerd --bundle`
// holds "bun". A login shell's argv[0] starts with "-".
const SHELLS = new Set(["zsh", "bash", "sh", "fish"]);
function familyOf(exe: string): OrphanFamily | null {
  const name = basename(exe).replace(/^-/, "");
  return SHELLS.has(name)
    ? "shell"
    : (OrphanFamily.exclude(["shell"]).safeParse(name).data ?? null);
}

export type Context = {
  now: number;
  // Never listed: this server, its parent (the supervisor), the PTY host.
  keep: Set<number>;
  host: number | null;
  // The live terminals' own processes.
  terminals: Set<number>;
  // A consultation runs in the host as its child with no terminal: while one runs, that rule
  // would name it, so it waits.
  consulting: boolean;
};

export type Candidate = { proc: Proc; family: OrphanFamily; reason: OrphanReason };

export function classify(procs: Proc[], ctx: Context): Candidate[] {
  const out: Candidate[] = [];
  for (const proc of procs) {
    if (ctx.keep.has(proc.pid) || ctx.terminals.has(proc.pid)) continue;
    const age = ctx.now - proc.startedAt.getTime();
    const family = familyOf(proc.exe);
    if (!family) continue;
    // A shell under launchd is the user's own (a tmux, a nohup): never the app's.
    if (proc.ppid === 1 && family !== "shell" && age > HOUR_MS)
      out.push({ proc, family, reason: "parentless" });
    else if (proc.ppid === ctx.host && !ctx.consulting && age > HOST_CHILD_MS)
      out.push({ proc, family, reason: "hostChildWithoutTerminal" });
  }
  return out;
}

// The executable (comm, which keeps spaces) and its script, never an argument's value or a
// folder: `node /…/app-server-broker.mjs --token x` reads "node app-server-broker.mjs".
const SCRIPT = /\.(m?js|cjs|ts|py)$/;
export function shortCommand(exe: string, line: string): string {
  const args = line.trim().split(/\s+/).slice(1);
  const scripts: string[] = [];
  for (const arg of args) {
    if (arg.startsWith("-") || scripts.length === 2) break;
    if (SCRIPT.test(arg)) scripts.push(basename(arg));
  }
  return [basename(exe).replace(/^-/, ""), ...scripts].join(" ");
}

export type OrphanEnv = {
  // ps's rows for every process, or for one pid.
  procs: (pid?: number) => Promise<Proc[]>;
  context: () => Promise<Omit<Context, "now">>;
  command: (pid: number) => Promise<string>;
  footprintKb: (pid: number) => number | null;
  signal: (pid: number, signal: "SIGTERM" | "SIGKILL") => void;
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
};

// This user's processes only: another user's could never be stopped from here. A failed or late
// ps is an error, never "nothing left behind"; `-p` exits 1 for a pid that is gone.
export async function psProcs(pid?: number): Promise<Proc[]> {
  const who = pid ? ["-p", String(pid)] : ["-U", String(process.getuid?.() ?? 0)];
  const res = await run(["/bin/ps", ...who, "-o", "pid=,ppid=,lstart=,comm="], {
    env: { LC_ALL: "C", TZ: "UTC", PATH: "/usr/bin:/bin" },
    timeoutMs: 5_000,
  });
  if (pid && res.code === 1 && !res.stdout.trim()) return [];
  if (res.code !== 0) throw new Error(`ps failed (${res.code ?? "timed out"})`);
  return parseProcs(res.stdout);
}

// What the app knows of its own: this server, its parent (the supervisor), the PTY host while
// its pid is still one, the live terminals, and whether a consultation runs in the host.
export const appContext =
  (
    { terminals, coordination }: { terminals: Terminals; coordination: CoordinationStore },
    host: () => Promise<number | null>,
  ): OrphanEnv["context"] =>
  async () => {
    const [pid, pids] = await Promise.all([host(), terminals.pids()]);
    return {
      keep: new Set([process.pid, process.ppid, ...(pid === null ? [] : [pid])]),
      host: pid,
      terminals: pids,
      consulting: coordination.consultations().some((c) => c.state === "running"),
    };
  };

export const systemOrphanEnv = (context: OrphanEnv["context"]): OrphanEnv => ({
  procs: psProcs,
  context,
  command: commandLine,
  footprintKb,
  signal: (pid, signal) => process.kill(pid, signal),
  now: Date.now,
  sleep: Bun.sleep,
});

async function candidates(env: OrphanEnv): Promise<Candidate[]> {
  const [procs, ctx] = await Promise.all([env.procs(), env.context()]);
  return classify(procs, { ...ctx, now: env.now() });
}

export async function listOrphans(env: OrphanEnv): Promise<Orphan[]> {
  return Promise.all(
    (await candidates(env)).map(async ({ proc, family, reason }) => {
      const kb = env.footprintKb(proc.pid);
      return {
        pid: proc.pid,
        startedAt: proc.startedAt.toISOString(),
        command: shortCommand(proc.exe, await env.command(proc.pid).catch(() => "")),
        family,
        ageS: Math.max(0, Math.floor((env.now() - proc.startedAt.getTime()) / 1000)),
        footprintMb: kb === null ? null : Math.round(kb / 1024),
        reason,
      };
    }),
  );
}

// The process `pid` started at `startedAt`, while it still runs; another start is a reused pid.
async function same(env: OrphanEnv, pid: number, startedAt: string) {
  const [now] = await env.procs(pid);
  return now?.startedAt.toISOString() === startedAt;
}

const gone = (err: unknown) => (err as { code?: string }).code === "ESRCH";

// null: it is no orphan now (gone, adopted, a terminal) or the pid names another process. A
// signal that fails for any reason but "no such process" is an error, never a stop.
export async function stopOrphan(
  env: OrphanEnv,
  pid: number,
  startedAt: string,
): Promise<StopOrphanResult | null> {
  const found = (await candidates(env)).find(
    (c) => c.proc.pid === pid && c.proc.startedAt.toISOString() === startedAt,
  );
  if (!found) return null;
  try {
    env.signal(pid, "SIGTERM");
  } catch (err) {
    if (gone(err)) return { pid, stoppedWith: "term" }; // ended between the check and the signal
    throw err;
  }
  for (let waited = 0; waited < STOP_WAIT_MS; waited += STOP_POLL_MS) {
    await env.sleep(STOP_POLL_MS);
    if (!(await same(env, pid, startedAt))) return { pid, stoppedWith: "term" };
  }
  if (!(await same(env, pid, startedAt))) return { pid, stoppedWith: "term" };
  try {
    env.signal(pid, "SIGKILL");
  } catch (err) {
    if (gone(err)) return { pid, stoppedWith: "term" };
    throw err;
  }
  return { pid, stoppedWith: "kill" };
}

// Several at once, as stopOrphan does one: a single read of the candidates, SIGTERM to every
// match, one wait of 5 s for all of them, then SIGKILL to those still the same process. A
// target that is no orphan now is refused unsignalled; a signal refused for one is that one's
// failure and never stops the rest.
export async function stopOrphans(
  env: OrphanEnv,
  targets: { pid: number; startedAt: string }[],
): Promise<StopOrphansResult> {
  const live = await candidates(env);
  const key = (pid: number, startedAt: string) => `${pid} ${startedAt}`;
  const known = new Set(live.map((c) => key(c.proc.pid, c.proc.startedAt.toISOString())));
  const result: StopOrphansResult = { stopped: [], refused: [], failed: [] };
  let waiting: { pid: number; startedAt: string }[] = [];
  const send = (t: { pid: number }, signal: "SIGTERM" | "SIGKILL") => {
    try {
      env.signal(t.pid, signal);
      return true;
    } catch (err) {
      if (gone(err)) result.stopped.push({ pid: t.pid, stoppedWith: "term" });
      else result.failed.push({ pid: t.pid, error: errorMessage(err) });
      return false;
    }
  };
  for (const t of targets) {
    if (!known.has(key(t.pid, t.startedAt))) result.refused.push(t.pid);
    else if (send(t, "SIGTERM")) waiting.push(t);
  }
  const still = async () => {
    const now = new Set((await env.procs()).map((p) => key(p.pid, p.startedAt.toISOString())));
    const [left, ended] = [
      waiting.filter((t) => now.has(key(t.pid, t.startedAt))),
      waiting.filter((t) => !now.has(key(t.pid, t.startedAt))),
    ];
    for (const t of ended) result.stopped.push({ pid: t.pid, stoppedWith: "term" });
    waiting = left;
  };
  for (let waited = 0; waiting.length > 0 && waited < STOP_WAIT_MS; waited += STOP_POLL_MS) {
    await env.sleep(STOP_POLL_MS);
    await still();
  }
  for (const t of waiting)
    if (send(t, "SIGKILL")) result.stopped.push({ pid: t.pid, stoppedWith: "kill" });
  return result;
}
