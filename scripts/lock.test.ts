import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LockBusy, lock } from "./lock.ts";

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
});
