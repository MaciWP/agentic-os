import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHILD, LockBusy, leftChild, lock, noteChild } from "./lock.ts";

const base = mkdtempSync(join(tmpdir(), "aos-lock-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fast = { pollMs: 5 };

describe("lock", () => {
  test("a held lock makes the next one wait, and the wait ends as LockBusy naming the owner", async () => {
    const dir = join(base, "held");
    const release = await lock(dir, "t", fast);
    const busy = await lock(dir, "t", { ...fast, waitMs: 20 }).catch((e) => e);
    expect(busy).toBeInstanceOf(LockBusy);
    expect((busy as LockBusy).owner).toBe(process.pid);
    release();
    expect(existsSync(dir)).toBe(false);
    (await lock(dir, "t", fast))();
  });

  test("a lock whose owner is gone is taken over", async () => {
    const dir = join(base, "dead");
    mkdirSync(dir);
    // No process has this pid: the kernel caps pids well below it.
    writeFileSync(join(dir, "pid"), "99999999");
    (await lock(dir, "t", { ...fast, waitMs: 20 }))();
  });

  test("a folder without a pid is waited for while fresh and taken over once stale", async () => {
    const dir = join(base, "nopid");
    mkdirSync(dir);
    expect(await lock(dir, "t", { ...fast, waitMs: 20 }).catch((e) => e)).toBeInstanceOf(LockBusy);
    const old = new Date(Date.now() - 11_000);
    utimesSync(dir, old, old);
    (await lock(dir, "t", { ...fast, waitMs: 20 }))();
  });

  test("a dead owner's child is ended only while it is still that same process", () => {
    const dir = join(base, "child");
    mkdirSync(dir);
    const sleeper = Bun.spawn(["sleep", "30"]);
    try {
      noteChild(dir, sleeper.pid);
      expect(leftChild(dir)).toBe(sleeper.pid);
      // The same pid with another start time: a reused pid, someone else's process.
      writeFileSync(join(dir, CHILD), `${sleeper.pid} Thu Jan  1 00:00:00 1970`);
      expect(leftChild(dir)).toBeNull();
      // A note without a start time, as written before it was kept: never ended.
      writeFileSync(join(dir, CHILD), String(sleeper.pid));
      expect(leftChild(dir)).toBeNull();
    } finally {
      sleeper.kill();
    }
  });
});
