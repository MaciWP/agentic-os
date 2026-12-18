import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUSY, nextGreen, pausedByGuard, run, touchedTests, treeHashes, treeKey } from "./check.ts";
import { CHILD, lock } from "./lock.ts";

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

describe("one check at a time", () => {
  const fake = (lockDir: string, over: Partial<Parameters<typeof run>[0]> = {}) => {
    let green: ReturnType<typeof nextGreen> | null = null;
    const said: string[] = [];
    const base = {
      force: false,
      lockDir,
      hashes: () => ({ "a.ts": "1" }),
      green: () => green,
      keep: (g: ReturnType<typeof nextGreen>) => {
        green = g;
      },
      steps: async () => true,
      pollMs: 5,
      say: (line: string) => said.push(line),
    };
    return { said, args: { ...base, ...over } };
  };

  test("two runs never overlap, and the one that waited skips the tree the first left green", async () => {
    const lockDir = join(dir, "check.lock");
    let running = 0;
    let most = 0;
    let ran = 0;
    const { said, args } = fake(lockDir, {
      steps: async () => {
        ran++;
        most = Math.max(most, ++running);
        await Bun.sleep(40);
        running--;
        return true;
      },
    });
    expect(await Promise.all([run(args), run(args)])).toEqual([0, 0]);
    expect(most).toBe(1);
    expect(ran).toBe(1);
    expect(said.filter((l) => l.includes("skipped"))).toHaveLength(1);
    // Forced runs both run, still one after the other.
    expect(
      await Promise.all([run({ ...args, force: true }), run({ ...args, force: true })]),
    ).toEqual([0, 0]);
    expect(most).toBe(1);
    expect(ran).toBe(3);
  });

  test("with something paused by the memory guard it exits BUSY, names it and runs nothing", async () => {
    let ran = 0;
    const steps = async () => {
      ran++;
      return true;
    };
    const held = fake(join(dir, "guard.lock"), { steps, paused: () => ["lead: bun"] });
    expect(await run(held.args)).toBe(BUSY);
    expect(ran).toBe(0);
    expect(held.said.join("\n")).toContain("paused lead: bun");
    expect(held.args.green()).toBeNull();
    // Nothing paused, and it runs.
    const free = fake(join(dir, "guard.lock"), { steps, paused: () => [] });
    expect(await run(free.args)).toBe(0);
    expect(ran).toBe(1);
  });

  test("something paused while it waited for the lock still stops it", async () => {
    const lockDir = join(dir, "guard-wait.lock");
    const release = await lock(lockDir, "check");
    let ran = 0;
    let asked = 0;
    // Nothing paused when it starts; by the time the other check ends, something is.
    const late = fake(lockDir, {
      steps: async () => {
        ran++;
        return true;
      },
      paused: () => (++asked > 1 ? ["lead: tsc"] : []),
      waitMs: 2000,
    });
    const code = run(late.args);
    await Bun.sleep(30);
    release();
    expect(await code).toBe(BUSY);
    expect(ran).toBe(0);
    expect(existsSync(lockDir)).toBe(false);
  });

  test("reads what the guard wrote, and a missing or broken file holds nothing", async () => {
    const file = join(dir, "memory-guard.json");
    expect(pausedByGuard(file)).toEqual([]);
    writeFileSync(file, "{ half");
    expect(pausedByGuard(file)).toEqual([]);
    // A process really stopped, as the guard leaves one.
    const held = Bun.spawn(["/bin/sleep", "30"]);
    try {
      process.kill(held.pid, "SIGSTOP");
      const state = () => Bun.spawnSync(["/bin/ps", "-o", "state=", "-p", `${held.pid}`]);
      // Bounded: a test cut by its timeout would skip the kill below and leave it stopped.
      for (let i = 0; !state().stdout.toString().startsWith("T"); i++) {
        if (i > 100) throw new Error("the sleep never stopped");
        await Bun.sleep(10);
      }
      const entry = (label: string, pid: number) => ({ label, mb: 900, procs: [{ pid }] });
      writeFileSync(file, JSON.stringify([entry("lead: bun", held.pid)]));
      expect(pausedByGuard(file)).toEqual(["lead: bun"]);
      // A list left behind by a reboot holds nothing: its pids are gone, or belong by now to a
      // process that runs (this one).
      const gone = Bun.spawn(["/usr/bin/true"]);
      await gone.exited;
      writeFileSync(
        file,
        JSON.stringify([
          entry("gone: tsc", gone.pid),
          entry("reused: node", process.pid),
          entry("lead: bun", held.pid),
        ]),
      );
      expect(pausedByGuard(file)).toEqual(["lead: bun"]);
      writeFileSync(
        file,
        JSON.stringify([entry("gone: tsc", gone.pid), entry("reused: node", process.pid)]),
      );
      expect(pausedByGuard(file)).toEqual([]);
    } finally {
      held.kill("SIGKILL");
    }
  });

  test("a wait that runs out exits BUSY with the owner's pid, checks nothing and keeps no green", async () => {
    const lockDir = join(dir, "busy.lock");
    const release = await lock(lockDir, "check");
    let ran = 0;
    const { said, args } = fake(lockDir, {
      waitMs: 20,
      steps: async () => {
        ran++;
        return true;
      },
    });
    expect(await run(args)).toBe(BUSY);
    expect(ran).toBe(0);
    expect(args.green()).toBeNull();
    expect(said.join("\n")).toContain(`busy, pid ${process.pid}`);
    release();
  });

  test("a failing step exits 1, keeps no green and frees the lock", async () => {
    const lockDir = join(dir, "fail.lock");
    const { args } = fake(lockDir, { steps: async () => false });
    expect(await run(args)).toBe(1);
    expect(args.green()).toBeNull();
    expect(existsSync(lockDir)).toBe(false);
  });

  const gone = async (pid: string) => {
    for (let i = 0; i < 80; i++) {
      if (Bun.spawnSync(["kill", "-0", pid]).exitCode !== 0) return true;
      await Bun.sleep(25);
    }
    return false;
  };
  const under = (pid: number | string) =>
    Bun.spawnSync(["pgrep", "-P", String(pid)])
      .stdout.toString()
      .trim()
      .split("\n")
      .filter(Boolean);
  const until = async (read: () => string[]) => {
    for (let i = 0; i < 100; i++) {
      const got = read();
      if (got.length > 0) return got;
      await Bun.sleep(50);
    }
    return [];
  };
  // The command sits behind a wrapper, as tsc and Biome do behind Node's.
  const wrapped = ["sh", "-c", "sleep 30; true"];

  test("a check that is killed takes its command and what that started with it", async () => {
    const script = `import { endWithChild, step } from ${JSON.stringify(join(import.meta.dir, "check.ts"))};
      endWithChild(() => {}); await step(${JSON.stringify(wrapped)}, ${JSON.stringify(dir)});`;
    const owner = Bun.spawn([process.execPath, "-e", script], {
      stdout: "ignore",
      stderr: "ignore",
    });
    const [wrapper] = await until(() => under(owner.pid));
    const [sleeper] = await until(() => under(wrapper as string));
    owner.kill("SIGTERM");
    expect(await owner.exited).toBe(143);
    expect(await gone(wrapper as string)).toBe(true);
    expect(await gone(sleeper as string)).toBe(true);
  });

  test("a check killed outright leaves its command to the next owner of the lock, which ends it", async () => {
    const lockDir = join(dir, "killed.lock");
    const script = `import { step } from ${JSON.stringify(join(import.meta.dir, "check.ts"))};
      import { lock } from ${JSON.stringify(join(import.meta.dir, "lock.ts"))};
      await lock(${JSON.stringify(lockDir)}, "check");
      await step(${JSON.stringify(wrapped)}, ${JSON.stringify(dir)}, ${JSON.stringify(lockDir)});`;
    const owner = Bun.spawn([process.execPath, "-e", script], {
      stdout: "ignore",
      stderr: "ignore",
    });
    const [wrapper] = await until(() => under(owner.pid));
    const [sleeper] = await until(() => under(wrapper as string));
    await until(() => (existsSync(join(lockDir, CHILD)) ? ["written"] : []));
    owner.kill("SIGKILL");
    await owner.exited;
    (await lock(lockDir, "check", { pollMs: 5, waitMs: 2000 }))();
    expect(await gone(wrapper as string)).toBe(true);
    expect(await gone(sleeper as string)).toBe(true);
  });
});
