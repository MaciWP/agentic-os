// When a check or an e2e run does nothing and says so: another one holds the tree, or the app's
// memory guard holds something paused (the Mac is short of memory, and a tsc, a build or a
// browser would feed the very pressure it paused something for).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GuardFile } from "../server/features/machine/guard.ts";
import { parseLstart } from "../server/features/sessions/scan.ts";

// The exit code of a run that checked nothing: run it again later.
export const BUSY = 75;

const GUARD = join(import.meta.dir, "..", "data", "memory-guard.json");

// Which of these pids ps shows stopped (state T), each as `pid:startedAt` in the guard's form,
// so a pid that came round again to another process never counts.
function stopped(pids: number[]): Set<string> {
  if (pids.length === 0) return new Set();
  const ps = Bun.spawnSync(["/bin/ps", "-o", "pid=,state=,lstart=", "-p", pids.join(",")], {
    env: { LC_ALL: "C", TZ: "UTC", PATH: "/usr/bin:/bin" },
  });
  const out = new Set<string>();
  for (const line of ps.stdout.toString().split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    const at = m ? parseLstart(m[3] as string) : null;
    if (m && at !== null && m[2]?.startsWith("T")) out.add(`${m[1]}:${new Date(at).toISOString()}`);
  }
  return out;
}

// The labels of what the guard holds paused. No file, or one that does not parse, holds nothing:
// the guard is the server's and this is a courtesy to it, not a gate. Neither does an entry with
// no process stopped: a reboot or a killed server leaves the file behind.
export function pausedByGuard(file = GUARD): string[] {
  try {
    const list = GuardFile.parse(JSON.parse(readFileSync(file, "utf8")));
    const held = stopped(list.flatMap((p) => p.procs.map((x) => x.pid)));
    return list
      .filter((p) => p.procs.some((x) => held.has(`${x.pid}:${x.startedAt}`)))
      .map((p) => p.label);
  } catch {
    return [];
  }
}

// Whether the guard holds something paused, said in one line to whoever would have run `what`.
export function heldByGuard(what: string, paused: string[], say: (line: string) => void) {
  if (paused.length === 0) return false;
  say(
    `${what}: busy, the Mac is short of memory and Agentic OS paused ${paused.join(", ")}. Nothing ran: run it again once that runs again.`,
  );
  return true;
}
