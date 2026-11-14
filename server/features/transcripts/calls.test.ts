import { describe, expect, test } from "bun:test";
import { CALL_TIMING, type CallTiming, CallWatcher, inCallOf } from "./calls.ts";

const S = 1000;
const T0 = Date.parse("2026-10-22T09:00:00Z");
// Asks the helper on every tick, so the start and stop rules are tested alone.
const EVERY_TICK: CallTiming = { startMs: 5 * S, stopMs: 60 * S, nearMs: 0, idleMs: 0, graceMs: 0 };

function harness(timing: CallTiming = EVERY_TICK, expected?: (at: number) => boolean) {
  const state = {
    call: false,
    probes: 0,
    logs: [] as string[],
    recs: [] as { id: string; createdAt: string; running: boolean }[],
  };
  let now = T0;
  const watcher = new CallWatcher(
    {
      inCall: async () => {
        state.probes++;
        return state.call;
      },
      running: () => state.recs.find((r) => r.running) ?? null,
      recordedSince: (at) => state.recs.some((r) => Date.parse(r.createdAt) >= at),
      expected,
      start: async () => {
        state.recs.push({
          id: `r${state.recs.length}`,
          createdAt: new Date(now).toISOString(),
          running: true,
        });
      },
      stop: (id) => {
        const rec = state.recs.find((r) => r.id === id);
        if (rec) rec.running = false;
      },
      log: (line) => state.logs.push(line),
    },
    timing,
  );
  // Ticks every `stepMs` (5 s, the server's) for `seconds`.
  const run = async (seconds: number, stepMs = 5 * S) => {
    for (let t = 0; t < seconds * S; t += stepMs) {
      await watcher.tick(now);
      now += stepMs;
    }
  };
  const startByHand = () =>
    state.recs.push({ id: "hand", createdAt: new Date(now).toISOString(), running: true });
  return { state, run, startByHand };
}

describe("CallWatcher", () => {
  test("with no meeting near the helper is asked every 2 min; in a call, on every 5 s tick", async () => {
    const h = harness(CALL_TIMING);
    await h.run(600);
    expect(h.state.probes).toBe(5);
    h.state.call = true;
    await h.run(30);
    expect(h.state.recs).toHaveLength(1);
    h.state.probes = 0;
    await h.run(60);
    expect(h.state.probes).toBe(12);
  });

  test("near a calendar meeting the helper is asked every 15 s, and back to the slow pace after", async () => {
    const start = T0 + 10 * 60 * S;
    const end = start + 30 * 60 * S;
    const h = harness(CALL_TIMING, (at) => at >= start - 5 * 60 * S && at <= end);
    await h.run(300);
    expect(h.state.probes).toBe(3);
    h.state.probes = 0;
    await h.run(300);
    expect(h.state.probes).toBe(20);
    h.state.probes = 0;
    await h.run(1800);
    expect(h.state.probes).toBe(120);
    h.state.probes = 0;
    await h.run(600);
    expect(h.state.probes).toBe(5);
  });

  test("a tick that lands a little early still probes on time", async () => {
    const h = harness(CALL_TIMING, () => true);
    // 60 ticks, each 1 ms early: one probe every third tick, never every fourth (15).
    await h.run(295, 5 * S - 1);
    expect(h.state.probes).toBe(20);
  });

  test("a calendar that cannot be read keeps the near pace and is logged once", async () => {
    const h = harness(CALL_TIMING, () => {
      throw new Error("database is locked");
    });
    await h.run(300);
    expect(h.state.probes).toBe(20);
    expect(h.state.logs).toEqual(["call: calendar unreadable: database is locked"]);
  });

  test("a meeting that overruns its slot stays on the tick pace while the microphone is taken", async () => {
    const end = T0 + 60 * S;
    const h = harness(CALL_TIMING, (at) => at <= end);
    h.state.call = true;
    await h.run(300);
    h.state.probes = 0;
    await h.run(60);
    expect(h.state.probes).toBe(12);
    expect(h.state.recs).toHaveLength(1);
  });

  test("after the microphone goes quiet the helper stays on the tick pace for a minute", async () => {
    const h = harness(CALL_TIMING);
    h.state.call = true;
    await h.run(60);
    h.state.call = false;
    h.state.probes = 0;
    await h.run(55);
    expect(h.state.probes).toBe(11);
    h.state.probes = 0;
    await h.run(240);
    expect(h.state.probes).toBe(2);
  });

  test("the second of two back to back calls is seen within a tick", async () => {
    const h = harness(CALL_TIMING);
    h.state.call = true;
    await h.run(60);
    h.state.call = false;
    await h.run(35);
    h.state.call = true;
    await h.run(10);
    expect(h.state.recs).toHaveLength(2);
  });

  test("a recording started by hand keeps the helper asked on every tick", async () => {
    const h = harness(CALL_TIMING);
    h.startByHand();
    await h.run(60);
    expect(h.state.probes).toBe(12);
  });

  test("two meetings back to back, 30 s apart, are two recordings", async () => {
    const h = harness(CALL_TIMING);
    h.state.call = true;
    await h.run(600);
    h.state.call = false;
    await h.run(30);
    h.state.call = true;
    await h.run(600);
    expect(h.state.recs.map((r) => r.running)).toEqual([false, true]);
  });

  test("a call records once it has lasted 5 s, and stops 60 s after the hang-up", async () => {
    const h = harness();
    h.state.call = true;
    await h.run(5);
    expect(h.state.recs).toHaveLength(0);
    await h.run(30);
    expect(h.state.recs).toHaveLength(1);
    h.state.call = false;
    await h.run(55);
    expect(h.state.recs[0]?.running).toBe(true);
    await h.run(10);
    expect(h.state.recs[0]?.running).toBe(false);
  });

  test("a drop shorter than the stop wait keeps one recording", async () => {
    const h = harness();
    h.state.call = true;
    await h.run(20);
    h.state.call = false;
    await h.run(40);
    h.state.call = true;
    await h.run(20);
    expect(h.state.recs).toEqual([expect.objectContaining({ running: true })]);
  });

  test("a recording stopped by hand during the call is not started again", async () => {
    const h = harness();
    h.state.call = true;
    await h.run(20);
    (h.state.recs[0] as { running: boolean }).running = false;
    await h.run(60);
    expect(h.state.recs).toHaveLength(1);
  });

  test("a recording started by hand with no call stays when nothing hangs up", async () => {
    const h = harness();
    h.startByHand();
    await h.run(120);
    expect(h.state.recs[0]?.running).toBe(true);
  });

  test("a hand recording made after a call ended survives that call's stop", async () => {
    const h = harness();
    h.state.call = true;
    await h.run(20);
    (h.state.recs[0] as { running: boolean }).running = false;
    h.state.call = false;
    await h.run(10);
    h.startByHand();
    await h.run(120);
    expect(h.state.recs.find((r) => r.id === "hand")?.running).toBe(true);
  });
});

describe("inCallOf", () => {
  const data = (bundleId: string, isRunningInput: boolean) => ({
    processes: [
      { bundleId: "local.agentic-os.audio", isRunningInput: true },
      { bundleId, isRunningInput, pid: 1 },
    ],
  });
  test("only the meeting app's input counts", () => {
    expect(inCallOf(data("com.microsoft.teams2.modulehost", true), "com.microsoft.teams2")).toBe(
      true,
    );
    expect(inCallOf(data("com.microsoft.teams2.modulehost", false), "com.microsoft.teams2")).toBe(
      false,
    );
  });
  test("an answer of another shape is an error, never 'no call'", () => {
    expect(() => inCallOf({ processes: "none" }, "com.microsoft.teams2")).toThrow();
  });
});
