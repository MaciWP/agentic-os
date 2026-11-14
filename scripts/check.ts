// check: types, Biome and unit tests, as `bun run check`. A tree whose every file (tracked or
// not, unless ignored) hashes the same as at the last green run is not checked again: it says
// so, with that run's time, and `--force` checks anyway. Otherwise the tests of the files that
// changed since the last passing run go first, so a break shows in seconds, then the whole
// check. Every passing run keeps its file hashes for that; its key, which allows the skip, only
// when no file changed while it ran.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

const ROOT = join(import.meta.dir, "..");
const BIN = join(ROOT, "node_modules", ".bin");
const GREEN = join(ROOT, "data", "check-green.json");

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

const step = (argv: string[]) =>
  Bun.spawnSync(argv, { cwd: ROOT, stdio: ["inherit", "inherit", "inherit"] }).exitCode === 0;

if (import.meta.main) {
  const force = process.argv.includes("--force");
  const green = readGreen();
  const files = treeHashes(ROOT);
  const key = treeKey(files);
  if (!force && green?.key === key) {
    console.log(
      `check: skipped, no file changed since it passed at ${green.at} (${key}). Use --force to run it.`,
    );
    process.exit(0);
  }
  const first = touchedTests(green?.files ?? null, files, (p) => existsSync(join(ROOT, p)));
  if (first.length > 0) {
    console.log(`check: running the ${first.length} test file(s) of what changed first`);
    if (!step([process.execPath, "test", ...first.map((p) => `./${p}`)])) process.exit(1);
  }
  const passed =
    step([join(BIN, "tsc"), "--noEmit"]) &&
    step([join(BIN, "biome"), "check", "."]) &&
    step([process.execPath, "test"]);
  if (!passed) process.exit(1);
  const stable = treeKey(treeHashes(ROOT)) === key;
  if (!stable)
    console.log("check: passed, but files changed during the run, so the next one runs too.");
  mkdirSync(dirname(GREEN), { recursive: true });
  writeFileSync(
    GREEN,
    `${JSON.stringify(nextGreen(key, files, stable, new Date().toISOString()))}\n`,
  );
}
