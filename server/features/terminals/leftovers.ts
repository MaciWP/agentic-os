import { basename } from "node:path";
import { log } from "../../log.ts";
import { run } from "../../run.ts";
import { KILL_AFTER_MS } from "./contract.ts";

// What a terminal leaves behind when it ends. Every process it starts inherits RUN_VAR, one
// token per launch (a restart keeps the terminal's id, never its token), and keeps it when it
// leaves the terminal's process group: `nohup`, `setsid`, a detached broker (the Codex
// plugin's app-server-broker has no idle timeout). When the launch ends, every process still
// carrying its token is ended: SIGTERM, then SIGKILL after `graceMs` for what remains. macOS
// shows the environment of the user's own processes (`ps -E`, ~30 ms for 560 processes).
// ponytail: a process that clears its environment (`env -i`) escapes; it still shows in the
// Computer view's orphan list once parentless for an hour. A system binary under SIP
// (`/bin/sleep`, `/usr/bin/tail`) hides its environment: pty.ts kills the launch's group for
// those, which reaches an agent's children but not a background job of an interactive shell
// (job control gives it a group of its own; macOS ps has no session id to find it by).

export const RUN_VAR = "AOS_TERMINAL_RUN";

export type Leftover = { pid: number; name: string };

// `ps -axEww -o pid=,ppid=,command=`: the processes carrying `token`, never the caller nor its
// ancestors (a server started by hand from a terminal carries that terminal's token too). The
// name is the executable's alone: arguments and environment can hold secrets.
export function leftoversOf(out: string, token: string, self: number): Leftover[] {
  const rows = out.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), text: m[3] ?? "" }] : [];
  });
  const parent = new Map(rows.map((r) => [r.pid, r.ppid]));
  const kept = new Set<number>();
  for (let p: number | undefined = self; p && p > 1 && !kept.has(p); p = parent.get(p)) kept.add(p);
  const mark = `${RUN_VAR}=${token}`;
  return rows
    .filter((r) => !kept.has(r.pid) && r.text.split(" ").includes(mark))
    .map((r) => ({ pid: r.pid, name: basename(r.text.split(" ")[0] ?? "") }));
}

const readPs = async (): Promise<string> => {
  const r = await run(["/bin/ps", "-axEww", "-o", "pid=,ppid=,command="], {
    timeoutMs: 5000,
    maxBytes: 8 * 1024 * 1024,
  });
  if (r.code !== 0) throw new Error(`ps exited ${r.code}`);
  return r.stdout;
};

const signal = (pid: number, sig: NodeJS.Signals) => {
  try {
    process.kill(pid, sig);
  } catch {
    // Already gone.
  }
};

export type SweepDeps = {
  ps?: () => Promise<string>;
  kill?: (pid: number, sig: NodeJS.Signals) => void;
  graceMs?: number;
  self?: number;
};

// Ends what one launch left behind; resolves once the SIGKILL pass is done, with what it found.
// A ps that fails is logged and ends the sweep: nothing is signalled blind.
export async function sweepLeftovers(
  token: string,
  label: string,
  { ps = readPs, kill = signal, graceMs = KILL_AFTER_MS, self = process.pid }: SweepDeps = {},
): Promise<Leftover[]> {
  const list = async () => leftoversOf(await ps(), token, self);
  try {
    const found = await list();
    if (found.length === 0) return found;
    for (const p of found) kill(p.pid, "SIGTERM");
    log("terminals").info(`${label} left ${found.length} process(es) behind: ending them`, {
      names: [...new Set(found.map((p) => p.name))].join(","),
    });
    await Bun.sleep(graceMs);
    for (const p of await list()) kill(p.pid, "SIGKILL");
    return found;
  } catch (err) {
    log("terminals").warn(`${label}: could not sweep what it left behind`, { err });
    return [];
  }
}
