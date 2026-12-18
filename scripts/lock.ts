import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// A lock folder is given its pid right after mkdir, so one still without it after this long
// belongs to a run that died in between.
const NO_PID_STALE_MS = 10_000;

// The wait ran out: `owner` is the pid that holds the lock, NaN when it wrote none.
export class LockBusy extends Error {
  constructor(
    what: string,
    readonly owner: number,
  ) {
    super(`${what}: still held by pid ${owner} after waiting`);
  }
}

// The command a lock's owner is running, kept beside its pid: an owner that was killed outright
// (SIGKILL, jetsam) cannot end it, so whoever takes the lock over does.
export const CHILD = "child";

// A process and everything under it, deepest first. tsc and Biome are reached through a Node
// wrapper, so the pid that was spawned is not always the one doing the work.
export function family(pid: number): number[] {
  const kids = Bun.spawnSync(["pgrep", "-P", String(pid)])
    .stdout.toString()
    .split("\n");
  return [
    ...kids
      .map(Number)
      .filter((k) => k > 1)
      .flatMap(family),
    pid,
  ];
}
export function endFamily(pid: number): void {
  for (const p of family(pid))
    try {
      process.kill(p, "SIGTERM");
    } catch {}
}

type Options = {
  waitMs?: number;
  // Called once, the first time the lock is found held.
  onWait?: () => void;
  // How often it says who it waits for; by default once.
  tellEveryMs?: number;
  pollMs?: number;
};

// One run at a time across every session sharing this tree. The lock is a folder (mkdir is
// atomic) holding the owner's pid; a lock whose owner is gone is taken over. Waits up to
// `waitMs`, then throws LockBusy. Returns the release.
export async function lock(dir: string, what: string, options: Options = {}): Promise<() => void> {
  const { waitMs = 30 * 60_000, tellEveryMs = Number.POSITIVE_INFINITY, pollMs = 2000 } = options;
  let waited = false;
  const pidFile = join(dir, "pid");
  const end = Date.now() + waitMs;
  let told = Number.NEGATIVE_INFINITY;
  for (;;) {
    try {
      mkdirSync(dir);
      writeFileSync(pidFile, String(process.pid));
      return () => rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    let owner = Number.NaN;
    try {
      owner = Number(readFileSync(pidFile, "utf8"));
    } catch {}
    const known = Number.isInteger(owner) && owner > 0;
    if (known && !alive(owner)) {
      const left = Number(read(join(dir, CHILD)));
      if (Number.isInteger(left) && left > 1 && alive(left)) endFamily(left);
      rmSync(dir, { recursive: true, force: true });
      continue;
    }
    // A folder without a pid yet is a run that is just starting: wait for it, but not for ever.
    // It is removed only if it is still that same folder, still without a pid: another waiter may
    // have taken it over in between.
    const seen = known ? null : stat(dir);
    if (seen && Date.now() - seen.mtimeMs > NO_PID_STALE_MS) {
      const now = stat(dir);
      if (now?.ino === seen.ino && now.mtimeMs === seen.mtimeMs && read(pidFile) === "")
        rmSync(dir, { recursive: true, force: true });
      continue;
    }
    if (!waited) options.onWait?.();
    waited = true;
    if (Date.now() > end) throw new LockBusy(what, owner);
    if (Date.now() - told >= tellEveryMs) {
      console.error(`${what}: waiting for the run of pid ${owner} to end…`);
      told = Date.now();
    }
    await Bun.sleep(pollMs);
  }
}

// Gone between the two calls: the next mkdir settles it.
function stat(dir: string) {
  try {
    return statSync(dir);
  } catch {
    return null;
  }
}
function read(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}
