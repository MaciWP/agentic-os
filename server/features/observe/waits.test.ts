import { describe, expect, test } from "bun:test";
import { compactionReading, compactionsOf, liveReading } from "./context.ts";
import {
  answerWaits,
  blocks,
  permitWaits,
  reviewWaits,
  type SpanRow,
  statsOf,
  waitReadings,
} from "./waits.ts";

const T = Date.parse("2026-12-05T15:00:00Z");
const MIN = 60_000;
const week = { since: T - 7 * 86_400_000, until: T, now: T };
const cut = { from: week.since, to: week.until };

const row = (o: Partial<SpanRow>): SpanRow => ({
  harness: "claude",
  id: Math.random().toString(36),
  sessionId: "s1",
  agentId: "",
  kind: "turn",
  startedAt: T - 60 * MIN,
  endedAt: T - 50 * MIN,
  outcome: "done",
  starter: "user",
  n1: null,
  n2: null,
  project: "app",
  ...o,
});
const ask = (startMin: number, mins: number, o: Partial<SpanRow> = {}) =>
  row({
    kind: "wait_question",
    startedAt: T - startMin * MIN,
    endedAt: T - startMin * MIN + mins * MIN,
    outcome: "answered",
    ...o,
  });

describe("answer waits", () => {
  test("count answered and declined in main conversations, by the answer's time", () => {
    const waits = answerWaits(
      [
        ask(100, 5),
        ask(90, 2, { kind: "wait_plan", outcome: "declined" }),
        ask(80, 1, { outcome: "denied" }),
        ask(70, 1, { outcome: "interrupted" }),
        ask(60, 3, { agentId: "a1" }),
        ask(50, 3, { endedAt: null, outcome: "open" }),
        // Answered after the cut: not in this window.
        ask(1, 3),
      ],
      cut,
    );
    expect(waits.map((w) => w.ms / MIN)).toEqual([5, 2]);
  });

  test("a wait opened before the window belongs to the window of its answer", () => {
    expect(answerWaits([ask(7 * 24 * 60 + 10, 20)], cut)).toHaveLength(1);
  });
});

describe("review waits", () => {
  test("gap from a turn's end to the next typed prompt of the same session", () => {
    const rows = [
      row({ startedAt: T - 100 * MIN, endedAt: T - 90 * MIN }),
      row({ startedAt: T - 80 * MIN, endedAt: T - 70 * MIN }),
      // Started by another agent: not the user's.
      row({ startedAt: T - 60 * MIN, endedAt: T - 55 * MIN, starter: "agent" }),
      // Typed while the turn before still ran: no wait.
      row({ startedAt: T - 56 * MIN, endedAt: T - 50 * MIN }),
      // Another session: its own chain.
      row({ sessionId: "s2", startedAt: T - 30 * MIN, endedAt: T - 20 * MIN }),
      row({ sessionId: "s2", startedAt: T - 10 * MIN, endedAt: T - 5 * MIN }),
      // A subagent's turn is never a link.
      row({ agentId: "a1", startedAt: T - 40 * MIN, endedAt: T - 39 * MIN }),
    ];
    expect(reviewWaits(rows, cut).map((w) => w.ms / MIN)).toEqual([10, 10]);
  });

  test("the gap to a turn that follows an interrupted one is left out", () => {
    const rows = [
      row({ startedAt: T - 100 * MIN, endedAt: T - 90 * MIN }),
      row({ startedAt: T - 50 * MIN, endedAt: T - 40 * MIN, n1: 1 }),
    ];
    expect(reviewWaits(rows, cut)).toEqual([]);
  });
});

describe("permit waits", () => {
  test("answered in the page or the terminal, subagents included; questions never", () => {
    const p = (o: Partial<SpanRow>) => ask(100, 4, { kind: "wait_permit", ...o });
    const waits = permitWaits(
      [p({}), p({ outcome: "terminal", agentId: "a1" }), p({ outcome: "gone" }), ask(90, 2)],
      cut,
    );
    expect(waits.map((w) => w.ms / MIN)).toEqual([4, 4]);
    expect(answerWaits([p({})], cut)).toEqual([]);
  });
});

describe("stats", () => {
  test("lower median, hours without the nights, long and nights apart", () => {
    const s = statsOf([1, 2, 20, 300].map((m) => ({ ms: m * MIN, project: "app" })));
    expect(s).toEqual({ count: 4, medianS: 120, p90S: 18_000, hours: 0.4, long: 2, nights: 1 });
    expect(statsOf([])).toEqual({
      count: 0,
      medianS: null,
      p90S: null,
      hours: 0,
      long: 0,
      nights: 0,
    });
  });

  test("blocks end at the cut, oldest first", () => {
    const b = blocks(week);
    expect(b).toHaveLength(5);
    expect(b[4]).toEqual(cut);
    expect(b[0]?.from).toBe(T - 35 * 86_400_000);
  });
});

describe("readings", () => {
  test("A2 gives two readings with the same shape and no data as null", () => {
    const [answer, review] = waitReadings([ask(100, 30)], week);
    expect(answer).toMatchObject({
      id: "A2a",
      value: 0.5,
      unit: "h",
      previous: null,
      verdict: "ok",
    });
    expect(answer?.series.map((s) => s.value)).toEqual([null, null, null, null, 0.5]);
    expect(answer?.byProject).toEqual([{ project: "app", value: 0.5, previous: 0 }]);
    expect(review).toMatchObject({ id: "A2b", value: null, verdict: "unknown" });
  });

  test("A3 counts stalled compactions and keeps idle, manual and subagent ones apart", () => {
    const c = (o: Partial<SpanRow>) =>
      row({ kind: "compaction", outcome: "auto", n1: 270_000, n2: 40_000, ...o });
    const rows = [
      c({}),
      c({ n1: 250_000 }),
      c({ outcome: "idle" }),
      c({ outcome: "manual" }),
      c({ agentId: "a1" }),
    ];
    expect(compactionsOf(rows, cut)).toMatchObject({
      stalled: 2,
      idle: 1,
      manual: 1,
      subagent: 1,
      stallMinutes: 20,
      medianBefore: 250_000,
    });
    expect(compactionReading(rows, week)).toMatchObject({ id: "A3a", value: 2, verdict: "ok" });
  });

  test("A3 live counts sessions over 200k tokens and says nothing without sessions", () => {
    const live = [
      { sessionId: "a", tokens: 250_000, project: "app" },
      { sessionId: "b", tokens: 90_000, project: "app" },
    ];
    expect(liveReading(live, T)).toMatchObject({
      kind: "live",
      value: 1,
      verdict: "watch",
      since: null,
    });
    expect(liveReading([], T)).toMatchObject({ value: null, verdict: "unknown" });
  });
});

describe("before migration 020", () => {
  test("the sources answer with no figure and say why", async () => {
    const { Database } = await import("bun:sqlite");
    const { pains: waits } = await import("./waits.ts");
    const { pains: context } = await import("./context.ts");
    const app = new Database(":memory:");
    app.exec(
      "CREATE TABLE agent_usage (harness TEXT, id TEXT, session_id TEXT, place_id INTEGER, agent TEXT, model TEXT, at TEXT, input INTEGER, cache_read INTEGER, cache_write INTEGER, cache_write_1h INTEGER, output INTEGER, role TEXT)",
    );
    app.exec("CREATE TABLE agent_places (id INTEGER PRIMARY KEY, cwd TEXT, branch TEXT)");
    const dbs = { app, telemetry: null, projectOf: (c: string) => c, placeProject: new Map() };
    const out = [...(await waits(dbs, week)), ...(await context(dbs, week))];
    expect(out.map((r) => [r.id, r.kind, r.value])).toEqual([
      ["A2a", "historical", null],
      ["A2b", "historical", null],
      ["A2c", "historical", null],
      ["A3a", "historical", null],
      ["A3b", "live", null],
    ]);
    expect(out[0]?.coverage).toContain("migration 020");
  });
});
