// check: types, Biome and unit tests, as `bun run check`. A tree whose every file (tracked or
// not, unless ignored) hashes the same as at the last green run is not checked again: it says
// so, with that run's time, and `--force` checks anyway. Otherwise the tests of the files that
// changed since the last passing run go first, so a break shows in seconds, then the whole
// check. Every passing run keeps its file hashes for that; its key, which allows the skip, only
// when no file changed while it ran. One check runs at a time in this tree: a second one waits
// up to a minute for the first, then exits BUSY. While the app's memory guard holds something
// paused the Mac is short of memory, and a check exits BUSY at once.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { CHILD, endFamily, LockBusy, lock } from "./lock.ts";

const ROOT = join(import.meta.dir, "..");
const BIN = join(ROOT, "node_modules", ".bin");
const GREEN = join(ROOT, "data", "check-green.json");
// What the server's memory guard holds stopped (server/features/machine/guard.ts writes it).
const GUARD = join(ROOT, "data", "memory-guard.json");
const Guarded = z.array(
  z.object({ label: z.string(), procs: z.array(z.object({ pid: z.number().int().positive() })) }),
);
// Which of these pids ps shows stopped (state T). None when ps finds none of them.
function stopped(pids: number[]): Set<number> {
  if (pids.length === 0) return new Set();
  const ps = Bun.spawnSync(["/bin/ps", "-o", "pid=,state=", "-p", pids.join(",")]);
  return new Set(
    ps.stdout
      .toString()
      .split("\n")
      .flatMap((line) => {
        const [pid, state] = line.trim().split(/\s+/);
        return state?.startsWith("T") ? [Number(pid)] : [];
      }),
  );
}
// Their labels. No file, or one that does not parse, holds nothing: the guard is the server's
// and this is a courtesy to it, not a gate. Neither does an entry with no process stopped: a
// reboot or a killed server leaves the file behind, and a pid alone proves nothing on a Mac
// where pids come round again within the hour.
export function pausedByGuard(file = GUARD): string[] {
  try {
    const list = Guarded.parse(JSON.parse(readFileSync(file, "utf8")));
    const held = stopped(list.flatMap((p) => p.procs.map((x) => x.pid)));
    return list.filter((p) => p.procs.some((x) => held.has(x.pid))).map((p) => p.label);
  } catch {
    return [];
  }
}
// Whether the guard holds something paused, said in one line to whoever would have run `what`.
// A tsc, a build or a browser would feed the very pressure it paused something for.
export function heldByGuard(what: string, paused: string[], say: (line: string) => void) {
  if (paused.length === 0) return false;
  say(
    `${what}: busy, the Mac is short of memory and Agentic OS paused ${paused.join(", ")}. Nothing ran: run it again once that runs again.`,
  );
  return true;
}

const Green = z.object({
  key: z.string().nullable(),
  at: z.string(),
  files: z.record(z.string(), z.string()),
});
type Green = z.infer<typeof Green>;
type Hashes = Record<string, string>;

// Every file the check can read, by path: a tracked file deleted from the tree hashes as gone.
export function treeHashes(root: string): Hashes {
  const listed = Bun.spawnSync(["git", "ls-files", "-co", "--exclude-standard", "-z"], {
    cwd: root,
  });
  if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  const out: Hashes = {};
  for (const path of listed.stdout.toString().split("\0").filter(Boolean)) {
    const file = join(root, path);
    out[path] = existsSync(file)
      ? createHash("sha256").update(readFileSync(file)).digest("hex")
      : "gone";
  }
  return out;
}

// One key for the tree and the Bun that runs it.
export function treeKey(files: Hashes, bun = Bun.version): string {
  const hash = createHash("sha256").update(`bun ${bun}\0`);
  for (const path of Object.keys(files).sort()) hash.update(`${path}\0${files[path]}\0`);
  return hash.digest("hex").slice(0, 16);
}

// The unit tests of the files that differ from the last green run: a test file itself, or the
// `x.test.ts(x)` beside a changed `x.ts(x)`.
export function touchedTests(
  before: Hashes | null,
  now: Hashes,
  exists: (path: string) => boolean,
): string[] {
  if (!before) return [];
  const changed = Object.keys(now).filter((p) => now[p] !== "gone" && before[p] !== now[p]);
  const tests = new Set<string>();
  for (const path of changed) {
    if (/\.test\.tsx?$/.test(path)) tests.add(path);
    else if (/\.tsx?$/.test(path)) {
      const base = path.replace(/\.tsx?$/, "");
      for (const ext of [".test.ts", ".test.tsx"]) if (exists(base + ext)) tests.add(base + ext);
    }
  }
  return [...tests].sort();
}

// What a passing run keeps: the hashes it checked always, and the key only for a tree that held
// still, since another session's edit mid-run went unchecked.
export const nextGreen = (key: string, files: Hashes, stable: boolean, at: string): Green => ({
  key: stable ? key : null,
  at,
  files,
});

function readGreen(): Green | null {
  try {
    const parsed = Green.safeParse(JSON.parse(readFileSync(GREEN, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// One command of the check. A check that is killed never leaves its tsc running beside the next
// one: a signal that ends this process ends the command and what it started (`endWithChild`),
// and for a kill that cannot be caught the command's pid is kept in the lock folder, where the
// next owner finds it and ends it (lock.ts).
let child: Bun.Subprocess | null = null;
export async function step(argv: string[], cwd = ROOT, lockDir?: string): Promise<boolean> {
  child = Bun.spawn(argv, { cwd, stdio: ["inherit", "inherit", "inherit"] });
  if (lockDir) writeFileSync(join(lockDir, CHILD), String(child.pid));
  const code = await child.exited;
  child = null;
  return code === 0;
}

export function endWithChild(cleanup: () => void) {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => {
      if (child) endFamily(child.pid);
      cleanup();
      process.exit(128 + constants.signals[signal]);
    });
}

// TypeScript 7 checks with 4 checkers by default. Measured on this tree (peak memory, time):
// default 2.10 GB in 2.3 s, `--checkers 2` 1.50 GB in 2.3 s, `--checkers 1` 1.16 GB in 3.0 s.
const TSC = ["--noEmit", "--checkers", "1"];

// The exit code of a check that gave up waiting for another session's check: nothing was checked.
export const BUSY = 75;

type Run = {
  force: boolean;
  lockDir: string;
  hashes: () => Hashes;
  green: () => Green | null;
  keep: (green: Green) => void;
  // The tests of what changed, then the whole check; false when a step fails.
  steps: (first: string[]) => Promise<boolean>;
  // Called with the release once the lock is held, to free it when the process is killed.
  held?: (release: () => void) => void;
  // What the memory guard holds paused, by label.
  paused?: () => string[];
  waitMs?: number;
  pollMs?: number;
  say?: (line: string) => void;
};

// One check at a time in this tree: a tsc takes 0.6-1.4 GB, and several sessions used to run
// theirs at once. The skip is asked again once the lock is held, because the session that held it
// may have just left this same tree green.
export async function run(r: Run): Promise<number> {
  const say = r.say ?? console.log;
  const pending = () => {
    const [green, files] = [r.green(), r.hashes()];
    const key = treeKey(files);
    if (r.force || green?.key !== key) return { green, files, key };
    say(
      `check: skipped, no file changed since it passed at ${green.at} (${key}). Use --force to run it.`,
    );
    return null;
  };
  const before = pending();
  if (!before) return 0;
  const short = () => heldByGuard("check", r.paused?.() ?? [], say);
  if (short()) return BUSY;
  let waited = false;
  let release: () => void;
  try {
    release = await lock(r.lockDir, "check", {
      waitMs: r.waitMs ?? 60_000,
      tellEveryMs: 15_000,
      pollMs: r.pollMs,
      onWait: () => {
        waited = true;
      },
    });
  } catch (err) {
    if (!(err instanceof LockBusy)) throw err;
    say(
      `check: busy, pid ${err.owner} is running check in this tree. Nothing was checked: run it again, or in the background.`,
    );
    return BUSY;
  }
  r.held?.(release);
  try {
    // Asked again only after a wait: nothing else can have left this tree green meanwhile, and
    // the guard may have paused something in that minute.
    const todo = waited ? pending() : before;
    if (!todo) return 0;
    if (waited && short()) return BUSY;
    const first = touchedTests(todo.green?.files ?? null, todo.files, (p) =>
      existsSync(join(ROOT, p)),
    );
    if (!(await r.steps(first))) return 1;
    const stable = treeKey(r.hashes()) === todo.key;
    if (!stable) say("check: passed, but files changed during the run, so the next one runs too.");
    r.keep(nextGreen(todo.key, todo.files, stable, new Date().toISOString()));
    return 0;
  } finally {
    release();
  }
}

if (import.meta.main) {
  const lockDir = join(ROOT, "data", "check.lock");
  const one = (argv: string[]) => step(argv, ROOT, lockDir);
  const code = await run({
    force: process.argv.includes("--force"),
    lockDir,
    hashes: () => treeHashes(ROOT),
    green: readGreen,
    keep: (green) => {
      mkdirSync(dirname(GREEN), { recursive: true });
      writeFileSync(GREEN, `${JSON.stringify(green)}\n`);
    },
    held: endWithChild,
    paused: () => pausedByGuard(),
    steps: async (first) => {
      if (first.length > 0) {
        console.log(`check: running the ${first.length} test file(s) of what changed first`);
        if (!(await one([process.execPath, "test", ...first.map((p) => `./${p}`)]))) return false;
      }
      return (
        (await one([join(BIN, "tsc"), ...TSC])) &&
        (await one([join(BIN, "biome"), "check", "."])) &&
        (await one([process.execPath, "test"]))
      );
    },
  });
  process.exit(code);
}
