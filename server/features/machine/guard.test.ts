import { describe, expect, test } from "bun:test";
import type { Orphan } from "../../../shared/orphans.ts";
import type { Proc } from "../system/orphans.ts";
import {
  BIG_KB,
  CALM_TICKS,
  GROW_KB,
  type GuardEnv,
  MemoryGuard,
  PAUSE_AFTER_TICKS,
  type Paused,
  pausableOrphans,
  RISING_KB,
  TOLD_AFTER_MS,
  trees,
} from "./guard.ts";

const T0 = Date.parse("2026-12-07T01:00:00Z");
// Born an hour before T0 plus `bornS` seconds: past 3600, during the streak that starts at T0.
const proc = (pid: number, ppid: number, exe: string, bornS = pid): Proc => ({
  pid,
  ppid,
  startedAt: new Date(T0 - 3_600_000 + bornS * 1000),
  exe,
});

// A Mac with one agent (harness 100): an MCP server (110), and a shell (120) running bun test (121).
function mac() {
  const state = {
    procs: [
      proc(100, 1, "/Users/x/.local/bin/claude"),
      proc(110, 100, "/opt/homebrew/bin/node"),
      proc(120, 100, "/bin/zsh"),
      proc(121, 120, "/opt/homebrew/bin/bun"),
    ],
    kb: new Map<number, number>([
      [100, 300_000],
      [110, 80_000],
      [120, 2_000],
      [121, 200_000],
    ]),
    orphans: [] as { pid: number; label: string }[],
    signals: [] as string[],
    notes: [] as string[],
    said: [] as string[],
    stored: [] as unknown,
    saveFails: false,
    // Another table for one reading of ps, by its number.
    reads: 0,
    swap: null as { at: number; procs: Proc[] } | null,
    now: T0,
  };
  const env: GuardEnv = {
    procs: async () => (++state.reads === state.swap?.at ? state.swap.procs : state.procs),
    kb: (pid) => state.kb.get(pid) ?? null,
    agents: async () => [{ pid: 100, label: "lead", terminal: "t1" }],
    orphans: async () => state.orphans,
    shell: (name) => name === "zsh",
    harness: (name) => name === "claude" || name === "codex",
    signal: (pid, signal) => void state.signals.push(`${signal} ${pid}`),
    notify: (title) => void state.notes.push(title),
    said: (terminal, text) => void state.said.push(`${terminal}: ${text}`),
    now: () => state.now,
    load: () => state.stored,
    save: (list: Paused[]) => {
      if (state.saveFails) throw new Error("ENOSPC");
      state.stored = JSON.parse(JSON.stringify(list));
    },
  };
  return { state, guard: new MemoryGuard(env) };
}
type Mac = ReturnType<typeof mac>;
const warn = { pressure: 2 };
const ok = { pressure: 1 };
const feed = async (guard: MemoryGuard, t: { pressure: number }, times: number) => {
  for (let i = 0; i < times; i++) await guard.feed(t);
};
const grow = (state: Mac["state"], pid: number, kb: number) =>
  state.kb.set(pid, (state.kb.get(pid) ?? 0) + kb);
// Ticks under pressure with `pid` larger at each one; the first only sets the baseline.
const press = async ({ state, guard }: Mac, pid: number, ticks: number, t = warn) => {
  await guard.feed(t);
  for (let i = 1; i < ticks; i++) {
    grow(state, pid, GROW_KB);
    await guard.feed(t);
  }
};

describe("the memory guard", () => {
  test("pauses the agent's command that grows under sustained pressure, and nothing else", async () => {
    const m = mac();
    await press(m, 121, PAUSE_AFTER_TICKS - 1);
    expect(m.state.signals).toEqual([]);
    grow(m.state, 121, RISING_KB);
    await m.guard.feed(warn);
    // The shell and its test; never the harness (100) or its MCP server (110).
    expect(m.state.signals).toEqual(["SIGSTOP 120", "SIGSTOP 121"]);
    expect(m.guard.paused()[0]).toMatchObject({ label: "lead: bun", terminal: "t1", told: false });
    expect(m.state.stored).toHaveLength(1);
    expect(m.state.said).toHaveLength(1);
    expect(m.state.said[0]).toStartWith("t1: The Mac is short of memory");
  });

  test("leaves alone a tree that grew and went flat: its end is on its way", async () => {
    const m = mac();
    await press(m, 121, 2);
    await feed(m.guard, warn, PAUSE_AFTER_TICKS + 2);
    expect(m.state.signals).toEqual([]);
  });

  test("a tree born during the streak grew from nothing, and one tick alone never stops it", async () => {
    const m = mac();
    await feed(m.guard, warn, PAUSE_AFTER_TICKS);
    // A tsc of 1.2 GB that the next tick no longer finds is never stopped mid-flight.
    m.state.procs.push(proc(130, 100, "/bin/zsh", 3660), proc(131, 130, "/usr/bin/tsc", 3660));
    m.state.kb.set(131, GROW_KB * 4);
    await m.guard.feed(warn);
    expect(m.state.signals).toEqual([]);
    // Still there and larger: all it holds is growth of this streak.
    grow(m.state, 131, RISING_KB);
    await m.guard.feed(warn);
    expect(m.state.signals).toEqual(["SIGSTOP 130", "SIGSTOP 131"]);
  });

  test("at critical the largest tree that still rises is paused at once, and a flat one never", async () => {
    const m = mac();
    m.state.kb.set(121, BIG_KB);
    await feed(m.guard, warn, PAUSE_AFTER_TICKS + 2);
    await feed(m.guard, { pressure: 4 }, 2);
    expect(m.state.signals).toEqual([]);
    const fresh = mac();
    fresh.state.kb.set(121, BIG_KB);
    await fresh.guard.feed({ pressure: 4 });
    grow(fresh.state, 121, RISING_KB);
    await fresh.guard.feed({ pressure: 4 });
    expect(fresh.state.signals).toEqual(["SIGSTOP 120", "SIGSTOP 121"]);
  });

  test("counts ticks, so a streak builds with the Mac asleep between them", async () => {
    const m = mac();
    await m.guard.feed(warn);
    for (let i = 1; i < PAUSE_AFTER_TICKS; i++) {
      m.state.now += 16 * 60_000;
      grow(m.state, 121, GROW_KB);
      await m.guard.feed(warn);
    }
    expect(m.state.signals).toContain("SIGSTOP 121");
  });

  test("resumes after calm ticks in a row, and one calm tick alone resumes nothing", async () => {
    const m = mac();
    await press(m, 121, PAUSE_AFTER_TICKS);
    m.state.signals.length = 0;
    await feed(m.guard, ok, CALM_TICKS - 1);
    await m.guard.feed(warn);
    expect(m.state.signals).toEqual([]);
    await feed(m.guard, ok, CALM_TICKS);
    expect(m.state.signals.sort()).toEqual(["SIGCONT 120", "SIGCONT 121"]);
    expect(m.guard.paused()).toEqual([]);
    expect(m.state.stored).toEqual([]);
    expect(m.state.said[1]).toStartWith("t1: The command Agentic OS had paused runs again");
  });

  test("never stops a pid that another process took between the reading and the signal", async () => {
    const m = mac();
    await press(m, 121, PAUSE_AFTER_TICKS - 1);
    // The third tick reads ps (3) and, about to pause, reads it again (4): 121 is vim by then.
    m.state.swap = {
      at: 4,
      procs: m.state.procs.map((p) => (p.pid === 121 ? proc(121, 1, "/usr/bin/vim", 9999) : p)),
    };
    grow(m.state, 121, GROW_KB);
    await m.guard.feed(warn);
    expect(m.state.signals).toEqual(["SIGSTOP 120"]);
  });

  test("never wakes a pid that another process took", async () => {
    const m = mac();
    await press(m, 121, PAUSE_AFTER_TICKS);
    m.state.signals.length = 0;
    m.state.procs = m.state.procs.map((p) =>
      p.pid === 121 ? proc(121, 1, "/usr/bin/vim", 9999) : p,
    );
    await feed(m.guard, ok, CALM_TICKS);
    expect(m.state.signals).toEqual(["SIGCONT 120"]);
  });

  test("stops nothing when the list cannot be written: no stop the next server would not know", async () => {
    const m = mac();
    await press(m, 121, PAUSE_AFTER_TICKS - 1);
    m.state.saveFails = true;
    grow(m.state, 121, GROW_KB);
    await expect(m.guard.feed(warn)).rejects.toThrow("ENOSPC");
    expect(m.state.signals).toEqual([]);
    expect(m.guard.paused()).toEqual([]);
  });

  test("a restart runs again what the server before it left stopped", async () => {
    const before = mac();
    await press(before, 121, PAUSE_AFTER_TICKS);
    const after = mac();
    after.state.stored = before.state.stored;
    // It answers how many trees it found, for the line the server logs at its start.
    expect(await after.guard.recover()).toBe(1);
    expect(after.state.signals.sort()).toEqual(["SIGCONT 120", "SIGCONT 121"]);
    expect(after.state.stored).toEqual([]);
    // A file that is not a list is said, never taken for an empty one.
    const broken = mac();
    broken.state.stored = { nonsense: true };
    await expect(broken.guard.recover()).rejects.toThrow();
    expect(broken.state.signals).toEqual([]);
  });

  test("a server that stops lets everything run at once, and leaves no list to hold the checks", async () => {
    const m = mac();
    await press(m, 121, PAUSE_AFTER_TICKS);
    m.state.signals.length = 0;
    const reads = m.state.reads;
    m.guard.release();
    expect(m.state.signals).toEqual(["SIGCONT 120", "SIGCONT 121"]);
    expect(m.state.reads).toBe(reads);
    expect(m.state.stored).toEqual([]);
    // A disk that takes no write still lets everything run.
    const full = mac();
    await press(full, 121, PAUSE_AFTER_TICKS);
    full.state.saveFails = true;
    full.guard.release();
    expect(full.state.signals.slice(-2)).toEqual(["SIGCONT 120", "SIGCONT 121"]);
  });

  test("what the owner resumed is not paused again while the streak lasts", async () => {
    const m = mac();
    await press(m, 121, PAUSE_AFTER_TICKS);
    m.state.signals.length = 0;
    await m.guard.resume();
    expect(m.state.signals.sort()).toEqual(["SIGCONT 120", "SIGCONT 121"]);
    for (let i = 0; i < PAUSE_AFTER_TICKS; i++) {
      grow(m.state, 121, GROW_KB);
      await m.guard.feed(warn);
    }
    expect(m.state.signals).toHaveLength(2);
    // Another streak is another matter.
    await feed(m.guard, ok, CALM_TICKS);
    await press(m, 121, PAUSE_AFTER_TICKS);
    expect(m.state.signals.slice(2)).toEqual(["SIGSTOP 120", "SIGSTOP 121"]);
  });

  test("a resume whose list cannot be written still runs everything, lists nothing and says so", async () => {
    const m = mac();
    await press(m, 121, PAUSE_AFTER_TICKS);
    m.state.signals.length = 0;
    m.state.saveFails = true;
    await expect(m.guard.resume()).rejects.toThrow("ENOSPC");
    expect(m.state.signals.sort()).toEqual(["SIGCONT 120", "SIGCONT 121"]);
    expect(m.guard.paused()).toEqual([]);
  });

  test("pauses nothing while the stored list cannot be read, and works again once it can", async () => {
    const m = mac();
    m.state.stored = "{ half a file";
    await expect(m.guard.recover()).rejects.toThrow();
    await expect(m.guard.feed(warn)).rejects.toThrow();
    for (let i = 0; i < PAUSE_AFTER_TICKS; i++) {
      grow(m.state, 121, GROW_KB);
      await expect(m.guard.feed(warn)).rejects.toThrow();
    }
    expect(m.state.signals).toEqual([]);
    // The record of what is stopped was never written over.
    expect(m.state.stored).toBe("{ half a file");
    // Readable again: the first tick takes its reading, the next one acts on the growth.
    m.state.stored = [];
    await press(m, 121, 2);
    expect(m.state.signals).toEqual(["SIGSTOP 120", "SIGSTOP 121"]);
  });

  test("a tree whose harness is gone runs again, so the signal that ends it can land", async () => {
    const m = mac();
    await press(m, 121, PAUSE_AFTER_TICKS);
    m.state.signals.length = 0;
    m.state.procs = m.state.procs.filter((p) => p.pid !== 100);
    grow(m.state, 121, GROW_KB);
    await m.guard.feed(warn);
    expect(m.state.signals.sort()).toEqual(["SIGCONT 120", "SIGCONT 121"]);
    expect(m.guard.paused()).toEqual([]);
  });

  test("forgets a paused tree whose processes are all gone", async () => {
    const m = mac();
    await press(m, 121, PAUSE_AFTER_TICKS);
    m.state.signals.length = 0;
    m.state.procs = m.state.procs.filter((p) => p.pid !== 120 && p.pid !== 121);
    await m.guard.feed(warn);
    expect(m.state.signals).toEqual([]);
    expect(m.guard.paused()).toEqual([]);
    expect(m.state.stored).toEqual([]);
  });

  test("pauses a process the app left behind, with what runs under it", async () => {
    const m = mac();
    m.state.procs.push(proc(500, 1, "/opt/homebrew/bin/bun"), proc(501, 500, "/usr/bin/node"));
    m.state.kb.set(500, 100_000).set(501, 50_000);
    m.state.orphans = [{ pid: 500, label: "left behind" }];
    await press(m, 500, PAUSE_AFTER_TICKS);
    expect(m.state.signals).toEqual(["SIGSTOP 500", "SIGSTOP 501"]);
    expect(m.guard.paused()[0]).toMatchObject({ owner: null, terminal: null });
    expect(m.state.said).toEqual([]);
  });

  test("never pauses a tree that holds a harness: a command that consults another agent, or one left behind", async () => {
    const m = mac();
    // The agent's shell runs `codex exec`, and a claude of an ended session has no parent.
    m.state.procs = [
      ...m.state.procs.filter((p) => p.pid !== 121),
      proc(121, 120, "/Users/x/.local/bin/codex"),
      proc(600, 1, "/Users/x/.local/bin/claude"),
      proc(601, 600, "/opt/homebrew/bin/node"),
    ];
    m.state.kb.set(601, 100_000);
    m.state.orphans = [{ pid: 600, label: "claude" }];
    await m.guard.feed({ pressure: 4 });
    for (let i = 0; i < PAUSE_AFTER_TICKS + 1; i++) {
      grow(m.state, 121, BIG_KB);
      grow(m.state, 601, BIG_KB);
      await m.guard.feed({ pressure: 4 });
    }
    expect(m.state.signals).toEqual([]);
  });

  test("sees a login shell, and skips an agent whose harness the reading does not show", () => {
    const { state } = mac();
    const env = { kb: () => 1, shell: (n: string) => n === "zsh", harness: () => false };
    const login = state.procs.map((p) => (p.pid === 120 ? proc(120, 100, "-zsh") : p));
    expect(trees(login, [{ pid: 100, label: "lead" }], [], env).map((t) => t.label)).toEqual([
      "lead: zsh",
    ]);
    const headless = state.procs.filter((p) => p.pid !== 100);
    expect(trees(headless, [{ pid: 100, label: "lead" }], [], env)).toEqual([]);
  });

  test("tells the owner once when a pause has lasted half an hour under pressure", async () => {
    const m = mac();
    await press(m, 121, PAUSE_AFTER_TICKS);
    m.state.notes.length = 0;
    m.state.now += TOLD_AFTER_MS;
    await feed(m.guard, warn, 3);
    expect(m.state.notes).toEqual(["Agentic OS: memory is still short"]);
    expect(m.guard.paused()[0]?.told).toBe(true);
  });
});

test("the guard pauses only what the PTY host left, never a parentless process or a harness", () => {
  const orphan = (pid: number, family: Orphan["family"], reason: Orphan["reason"]): Orphan => ({
    pid,
    startedAt: "2026-12-07T00:00:00Z",
    command: `${family} x`,
    family,
    ageS: 7200,
    footprintMb: 100,
    reason,
  });
  const found = pausableOrphans(
    [
      orphan(10, "bun", "hostChildWithoutTerminal"),
      orphan(11, "node", "parentless"),
      orphan(12, "claude", "hostChildWithoutTerminal"),
    ],
    new Set(["claude"]),
  );
  expect(found).toEqual([{ pid: 10, label: "bun x" }]);
});
