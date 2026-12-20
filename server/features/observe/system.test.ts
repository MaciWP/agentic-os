import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PainReading } from "../../../shared/observe/pain.ts";
import { emptyHisto, record } from "../../telemetry/histogram.ts";
import { HOST_GAUGES, MEMORY_GAUGES } from "../../telemetry/index.ts";
import { openTelemetry, writeBatch } from "../../telemetry/store.ts";
import { appendEpisode, EPISODES_FILE } from "../machine/episodes.ts";
import { observeDbs } from "./dbs.ts";
import { growth, MIN_RUN_MS, machine, pains, stalls } from "./system.ts";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const until = Date.parse("2026-12-05T15:00:00.000Z");
const w = { since: until - 7 * DAY, until, now: until + MINUTE };
const week = { from: w.since, to: w.until };

function appDb(callsAt: number[] = []) {
  const d = new Database(":memory:");
  d.exec("CREATE TABLE agent_usage (at TEXT NOT NULL)");
  for (const at of callsAt)
    d.query("INSERT INTO agent_usage (at) VALUES (?)").run(new Date(at).toISOString());
  return d;
}

const dbs = (telemetry: Database | null, app = appDb()) =>
  observeDbs({
    app,
    telemetry,
    projectOf: (cwd: string) => cwd,
    placeProject: new Map<number, string>(),
  });

function gauge(db: Database, at: number, key: string, value: number) {
  db.query(
    "INSERT INTO histo_minute (minute, metric, key, n, errors, sum, max, buckets) VALUES (?, 'process', ?, 1, 0, ?, ?, '{}')",
  ).run(Math.floor(at / MINUTE), key, value, value);
}

const byId = (db: Database | null) => new Map(pains(dbs(db), w).map((p) => [p.id, p]));

describe("system pains", () => {
  test("every reading parses as the contract, with or without telemetry", () => {
    for (const db of [null, openTelemetry(":memory:")])
      for (const p of pains(dbs(db), w)) expect(PainReading.parse(p)).toEqual(p);
  });

  test("no telemetry reads as unknown, never as zero", () => {
    for (const p of byId(null).values()) {
      expect(p.value).toBeNull();
      expect(p.verdict).toBe("unknown");
    }
  });

  test("a stall counts against awake minutes; a minute late by a minute or more is sleep", () => {
    const db = openTelemetry(":memory:");
    const at = (i: number) => until - DAY + i * MINUTE;
    for (let i = 0; i < 96; i++) gauge(db, at(i), "event loop max", 40);
    for (let i = 96; i < 100; i++) gauge(db, at(i), "event loop max", 1_500);
    gauge(db, at(100), "event loop max", 59_999);
    gauge(db, at(101), "event loop max", 3_600_000);
    // Past the cut: left out.
    gauge(db, until + MINUTE, "event loop max", 2_000);
    expect(stalls(db, appDb(), week)).toEqual({
      recorded: 102,
      asleep: 1,
      frozen: 0,
      stalled: 5,
      share: 5,
    });
    const c1 = byId(db).get("C1");
    expect(c1?.value).toBe(5);
    expect(c1?.verdict).toBe("bad");
    expect(c1?.series).toHaveLength(5);
    expect(c1?.series.at(-2)?.value).toBeNull();
  });

  test("a block past the first rollup tier holds 3-hour rows: no figure", () => {
    const db = openTelemetry(":memory:");
    gauge(db, until - 33 * DAY, "event loop max", 1_500);
    gauge(db, until - 27 * DAY, "event loop max", 1_500);
    const series = byId(db)
      .get("C1")
      ?.series.map((p) => p.value);
    expect(series).toEqual([null, 100, null, null, null]);
  });

  test("a long gap with agent calls inside is a freeze, not sleep", () => {
    const db = openTelemetry(":memory:");
    const m = until - DAY;
    gauge(db, m, "event loop max", 40);
    // 10 minutes late: the loop stood still from m + 1 min - 10 min.
    gauge(db, m + MINUTE, "event loop max", 600_000);
    // A call 5 minutes into the gap: awake.
    const app = appDb([m - 4 * MINUTE]);
    expect(stalls(db, app, week)).toMatchObject({ recorded: 2, asleep: 0, frozen: 1, stalled: 1 });
    // A call only at the gap's edge proves nothing.
    expect(stalls(db, appDb([m + MINUTE - 10_000]), week)).toMatchObject({ asleep: 1, frozen: 0 });
  });

  test("memory growth is the slope of the longest run, and a restart is no shrink", () => {
    const db = openTelemetry(":memory:");
    const t0 = until - 2 * DAY;
    gauge(db, t0, "start", 0);
    // 8 h at +10 MB/h, then a restart back to 200 MB for 1 h.
    for (let i = 0; i < 8 * 60; i++)
      gauge(db, t0 + i * MINUTE, MEMORY_GAUGES.footprint, 200 + i / 6);
    const t1 = t0 + 8 * HOUR;
    gauge(db, t1, "start", 0);
    for (let i = 0; i < 60; i++) gauge(db, t1 + i * MINUTE, MEMORY_GAUGES.footprint, 200);
    const g = growth(db, MEMORY_GAUGES.footprint, week);
    expect(g.slope).toBe(10);
    expect(g.hours).toBe(8);
    expect(g.last).toBe(200);
    expect(byId(db).get("C2")?.verdict).toBe("watch");
  });

  test("under six hours of one run, growth has no slope", () => {
    const db = openTelemetry(":memory:");
    const n = MIN_RUN_MS / MINUTE - 1;
    for (let i = 0; i < n; i++)
      gauge(db, until - DAY + i * MINUTE, MEMORY_GAUGES.footprint, 300 + i);
    expect(growth(db, MEMORY_GAUGES.footprint, week).slope).toBeNull();
    expect(byId(db).get("C2")?.verdict).toBe("unknown");
    // G6: no figure yet says since when it counts and when the first one is due.
    const from = new Date(until - DAY).toISOString();
    const due = new Date(until - DAY + MIN_RUN_MS).toISOString();
    expect(byId(db).get("C2")?.notComparable).toBe(
      `counting since ${from}; first figure due ${due}`,
    );
  });

  test("the PTY host's run ends at its own restart or the server's; C2b reads the longest", () => {
    const db = openTelemetry(":memory:");
    const t0 = until - 2 * DAY;
    // 7 h at +6 MB/h, a host restart, 2 h flat, a server start, 1 h flat.
    for (let i = 0; i < 10 * 60; i++)
      gauge(db, t0 + i * MINUTE, HOST_GAUGES.footprint, i < 7 * 60 ? 100 + i / 10 : 50);
    gauge(db, t0 + 7 * HOUR, HOST_GAUGES.start, 0);
    gauge(db, t0 + 9 * HOUR, "start", 0);
    const resets = ["start", HOST_GAUGES.start];
    const g = growth(db, HOST_GAUGES.footprint, week, resets);
    expect(g).toMatchObject({ slope: 6, hours: 7, last: 50, runFrom: t0 + 9 * HOUR });
    // Without the host's own key the restart reads as one 9 h run that shrank.
    expect(growth(db, HOST_GAUGES.footprint, week).hours).toBe(9);
    const c2b = byId(db).get("C2b");
    expect(c2b).toMatchObject({ value: 6, verdict: "watch", unit: "MB/h" });
    // The server's own C2 reads none of the host's gauges.
    expect(byId(db).get("C2")?.value).toBeNull();
  });

  test("a host run under six hours says when its first figure is due", () => {
    const db = openTelemetry(":memory:");
    const from = until - 3 * HOUR;
    for (let i = 0; i < 3 * 60; i++) gauge(db, from + i * MINUTE, HOST_GAUGES.footprint, 80);
    expect(byId(db).get("C2b")?.notComparable).toBe(
      `counting since ${new Date(from).toISOString()}; first figure due ${new Date(from + MIN_RUN_MS).toISOString()}`,
    );
  });

  test("the trace store is live, stamped now, with the days it holds", () => {
    const db = openTelemetry(":memory:");
    db.query(
      "INSERT INTO roots (trace_id, name, proc, start_ms, dur_ms, status, kept) VALUES ('t', 'GET /', 'server', ?, 1, 0, 'slow')",
    ).run(w.now - 21 * DAY);
    const c3 = byId(db).get("C3");
    expect(c3?.kind).toBe("live");
    expect(c3?.at).toBe(new Date(w.now).toISOString());
    expect(c3?.series).toEqual([]);
    expect(c3?.verdict).toBe("ok");
    expect(c3?.coverage).toContain("oldest trace is 21 days old (of 30 kept");
  });
});

describe("C6 machine episodes", () => {
  const W = 7 * 86_400_000;
  const until = Date.parse("2026-12-06T12:00:00Z");
  const cuts = [0, 1, 2].map((i) => ({ from: until - (3 - i) * W, to: until - (2 - i) * W }));
  const episode = (start: number, label = "claude repo:demo aaaaaaaa") => ({
    start: new Date(start).toISOString(),
    end: new Date(start + 120_000).toISOString(),
    reasons: ["pressure" as const],
    peakAt: new Date(start + 60_000).toISOString(),
    atStart: [],
    atPeak: [{ group: "agents", label, mb: 6000 }],
    grewBefore: { group: "agents", label, mb: 2500 },
  });

  test("no file is unknown, never zero, and says the sampler has not started", () => {
    const app = new Database(join(mkdtempSync(join(tmpdir(), "c6-")), "agentic-os.db"));
    const r = machine(app, cuts);
    expect(r).toMatchObject({ id: "C6", value: null, verdict: "unknown" });
    expect(r.notComparable).toContain("next server restart");
    expect(() => PainReading.parse(r)).not.toThrow();
  });

  test("with the sampler's minutes stored: no figure before a full day, then 0", () => {
    const app = new Database(join(mkdtempSync(join(tmpdir(), "c6-")), "agentic-os.db"));
    const telemetry = openTelemetry(":memory:");
    const h = emptyHisto();
    record(h, 1, false);
    const started = until - 3_600_000;
    writeBatch(
      telemetry,
      [],
      [],
      [{ minute: started / 60_000, metric: "process", key: "machine pressure", h }],
    );
    const young = machine(app, cuts, telemetry);
    expect(young.value).toBeNull();
    expect(young.notComparable).toBe(
      `counting since ${new Date(started).toISOString()}; first figure due ${new Date(started + 86_400_000).toISOString()}, or at the first episode`,
    );
    const day = cuts.map((c) => ({ from: c.from + 86_400_000, to: c.to + 86_400_000 }));
    const r = machine(app, day, telemetry);
    expect(r).toMatchObject({ value: 0, verdict: "ok", notComparable: undefined });
    expect(r.coverage).toContain(`since ${new Date(started).toISOString()}; no episode yet`);
  });

  test("counts episodes per block from the sampler's first one on, names the last", () => {
    const dir = mkdtempSync(join(tmpdir(), "c6-"));
    const app = new Database(join(dir, "agentic-os.db"));
    const file = join(dir, EPISODES_FILE);
    appendEpisode(file, episode((cuts[1] as { from: number }).from + 3_600_000));
    appendEpisode(file, episode(until - 7_200_000));
    appendEpisode(file, episode(until - 3_600_000, "codex repo:demo bbbbbbbb"));
    const r = machine(app, cuts);
    expect(r.value).toBe(2);
    expect(r.previous).toBe(1);
    // The block before the first episode may predate the sampler.
    expect(r.series.map((s) => s.value)).toEqual([null, 1, 2]);
    expect(r.verdict).toBe("watch");
    expect(r.coverage).toContain("codex repo:demo bbbbbbbb 6000 MB");
    expect(() => PainReading.parse(r)).not.toThrow();
  });
});
