import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nextGreen, touchedTests, treeHashes, treeKey } from "./check.ts";

const dir = mkdtempSync(join(tmpdir(), "aos-check-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("check's green key", () => {
  test("any content change, a new untracked file or a deletion changes the key; ignored files do not", () => {
    const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: dir });
    git("init", "-q");
    writeFileSync(join(dir, ".gitignore"), "data/\n");
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    git("add", ".");
    const start = treeKey(treeHashes(dir));
    expect(treeKey(treeHashes(dir))).toBe(start);
    writeFileSync(join(dir, "a.ts"), "export const a = 2;\n");
    const edited = treeKey(treeHashes(dir));
    expect(edited).not.toBe(start);
    writeFileSync(join(dir, "b.ts"), "");
    const added = treeKey(treeHashes(dir));
    expect(added).not.toBe(edited);
    Bun.spawnSync(["mkdir", "-p", join(dir, "data")]);
    writeFileSync(join(dir, "data", "x.json"), "{}");
    expect(treeKey(treeHashes(dir))).toBe(added);
    unlinkSync(join(dir, "a.ts"));
    expect(treeHashes(dir)["a.ts"]).toBe("gone");
    expect(treeKey(treeHashes(dir))).not.toBe(added);
  });

  test("another Bun is another key", () => {
    expect(treeKey({ "a.ts": "1" }, "1.3.0")).not.toBe(treeKey({ "a.ts": "1" }, "1.3.1"));
  });

  test("the tests that go first: changed test files and the tests beside changed sources", () => {
    const before = { "web/a.tsx": "1", "web/a.test.tsx": "1", "server/b.ts": "1", "c.md": "1" };
    const now = { ...before, "web/a.tsx": "2", "server/b.ts": "2", "c.md": "2", "d.test.ts": "1" };
    const exists = (p: string) => p === "web/a.test.tsx" || p === "d.test.ts";
    expect(touchedTests(before, now, exists)).toEqual(["d.test.ts", "web/a.test.tsx"]);
    // No green run yet: nothing to put first, the whole check runs.
    expect(touchedTests(null, now, exists)).toEqual([]);
  });

  test("a pass keeps its hashes always, and the key that allows a skip only if the tree held still", () => {
    const files = { "a.ts": "1" };
    expect(nextGreen("k", files, true, "t")).toEqual({ key: "k", at: "t", files });
    expect(nextGreen("k", files, false, "t")).toEqual({ key: null, at: "t", files });
  });
});
