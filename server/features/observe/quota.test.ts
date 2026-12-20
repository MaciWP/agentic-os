import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { PainReading } from "../../../shared/observe/pain.ts";
import { QuotaView } from "../../../shared/observe/quota.ts";
import { observeDbs } from "./dbs.ts";
import {
  backtest,
  bandOf,
  CAP,
  closeError,
  crossingOf,
  fiveHourOf,
  fiveHourWindows,
  methodsByDay,
  notComparableOf,
  pains,
  quotaView,
  quotaWeeks,
  type Sample,
  samplesOf,
  slotsOf,
  traceWeek,
  verdictOf,
  type WeekTrace,
  weeksAt,
} from "./quota.ts";

const H = 3_600_000;
const START = Date.parse("2026-11-06T18:00:00Z");
const WEEK = { start: START, end: START + 168 * H };
const weekly = (hour: number, percent: number, minute = 10): Sample => ({
  minutes: 10_080,
  at: START + hour * H + minute * 60_000,
  percent,
  reset: WEEK.end,
});
const epochHour = (hour: number) => Math.floor((START + hour * H) / H);
const trace = (samples: Sample[], calls: number[] = [], until = WEEK.end) =>
  traceWeek(WEEK, samples, new Set(calls.map(epochHour)), until, START - H);

function db() {
  const app = new Database(":memory:");
  app.exec(`CREATE TABLE plan_samples (harness TEXT, window_minutes INTEGER, at TEXT,
      percent REAL, reset_at TEXT);
    CREATE TABLE agent_usage (harness TEXT, session_id TEXT, agent TEXT, place_id INTEGER, at TEXT, input INTEGER,
      cache_read INTEGER, cache_write INTEGER, cache_write_1h INTEGER, output INTEGER);`);
  return app;
}
const sample = (
  app: Database,
  harness: string,
  minutes: number,
  at: number,
  p: number,
  reset: number,
) =>
  app
    .query("INSERT INTO plan_samples VALUES (?, ?, ?, ?, ?)")
    .run(harness, minutes, new Date(at).toISOString(), p, new Date(reset).toISOString());

// A closed week made by hand: `rate(k)` is what hour k adds, stopped at CAP like the real ones.
function made(offset: number, rate: (k: number) => number): WeekTrace {
  const level: number[] = [];
  const added: (number | null)[] = [];
  let run = 0;
  let capped: number | null = null;
  for (let k = 0; k < 168; k++) {
    const at = run >= CAP;
    const next = at ? run : Math.min(CAP, run + rate(k));
    added.push(at ? null : next - run);
    run = next;
    if (capped === null && run >= CAP) capped = k;
    level.push(run);
  }
  return {
    start: START + offset * 168 * H,
    end: START + (offset + 1) * 168 * H,
    elapsed: 168,
    level,
    last: level,
    added,
    peak: run,
    outOfBand: false,
    capped,
    noData: 0,
    whole: true,
  };
}
const steady = (offset: number) => made(offset, () => 50 / 168);
const asIs = (t: WeekTrace) => t;

// Hourly weekly readings of `weeks` closed weeks from START plus `open` hours of the next one;
// `rate(week, k)` is what hour k adds. A seed reading before START makes the first week whole.
function readings(
  app: Database,
  weeks: number,
  open: number,
  rate: (w: number, k: number) => number,
) {
  sample(app, "claude", 10_080, START - H, 0, START);
  for (let w = 0; w <= weeks; w++) {
    const start = START + w * 168 * H;
    let run = 0;
    for (let k = 0; k < (w < weeks ? 168 : open); k++) {
      run += rate(w, k);
      sample(app, "claude", 10_080, start + k * H + 10 * 60_000, run, start + 168 * H);
    }
  }
}

describe("traceWeek", () => {
  test("an hour with no reading and no calls is flat, and starts from a known 0", () => {
    const t = trace([weekly(2, 5), weekly(10, 8)]);
    expect(t.whole).toBe(true);
    expect(t.level.slice(0, 4)).toEqual([0, 0, 5, 5]);
    expect(t.added[2]).toBe(5);
    expect(t.added[10]).toBe(3);
    expect(t.noData).toBe(0);
  });

  test("calls with no reading while the percent moved are no data, and so is what closes them", () => {
    const t = trace([weekly(2, 5), weekly(10, 20)], [5, 6]);
    expect(t.level[5]).toBeNull();
    expect(t.level[6]).toBeNull();
    expect(t.noData).toBe(2);
    expect(t.added[10]).toBeNull();
    expect(t.last[6]).toBe(5);
  });

  test("calls with no reading while the percent stayed are flat", () => {
    const t = trace([weekly(2, 5), weekly(10, 5, 50), weekly(11, 6)], [5]);
    expect(t.level[5]).toBe(5);
    expect(t.noData).toBe(0);
  });

  test("a fall over 50 points is a mid-week reset; a small one is noise", () => {
    const t = trace([weekly(2, 60), weekly(3, 55), weekly(5, 2)]);
    expect(t.outOfBand).toBe(true);
    expect(t.added[3]).toBe(0);
    expect(t.added[5]).toBe(2);
  });

  test("hours after the cap add nothing known until a reset", () => {
    const t = trace([weekly(2, 50), weekly(4, CAP), weekly(9, 1)]);
    expect(t.capped).toBe(4);
    expect(t.added[4]).toBe(49);
    expect(t.added.slice(5, 9)).toEqual([null, null, null, null]);
    expect(t.added[9]).toBe(1);
  });

  test("a weekly reading whose own reset had passed belongs to the window before", () => {
    const stale: Sample = { minutes: 10_080, at: START + 3 * H, percent: 80, reset: START + 3 * H };
    const t = trace([weekly(2, 5), stale]);
    expect(t.level[3]).toBe(5);
    expect(t.peak).toBe(5);
  });

  test("an open week stops at the cut", () => {
    const t = trace([weekly(2, 5)], [], START + 20.5 * H);
    expect(t.elapsed).toBe(21);
    expect(t.level).toHaveLength(21);
  });
});

describe("reading the database at a cut", () => {
  test("a sample after the cut never moves the week edges", () => {
    const app = db();
    const until = START + 30 * H;
    sample(app, "claude", 10_080, START + 2 * H, 5, WEEK.end);
    sample(app, "claude", 10_080, until + H, 0, WEEK.end + 168 * H);
    const samples = samplesOf(app, "claude", until);
    expect(samples).toHaveLength(1);
    expect(weeksAt(samples, until, 2).at(-1)).toEqual(WEEK);
    expect(quotaWeeks(app, until, 2)).toEqual([{ start: START - 168 * H, end: START }, WEEK]);
  });

  test("A1 is one valid historical reading", async () => {
    const app = db();
    const until = START + 30 * H;
    sample(app, "claude", 10_080, START + 2 * H, 5, WEEK.end);
    sample(app, "claude", 300, START + 29 * H, 40, START + 32 * H);
    app
      .query("INSERT INTO agent_usage VALUES ('claude', 's1', '', 1, ?, 1, 2, 3, 4, 5)")
      .run(new Date(until - 60_000).toISOString());
    const [a1] = await pains(
      observeDbs({
        app,
        telemetry: null,
        projectOf: (cwd) => cwd,
        placeProject: new Map([[1, "repo"]]),
      }),
      { since: until - 7 * 24 * H, until, now: until },
    );
    expect(PainReading.parse(a1)).toMatchObject({ id: "A1", kind: "historical", value: 5 });
    // One week of readings has no shape and no pace yet worth trusting.
    expect(a1?.verdict).toBe("unknown");
    const view = QuotaView.parse(quotaView(app, until, new Map([[1, "repo"]])));
    expect(view.burn).toEqual([
      {
        harness: "claude",
        session: "s1",
        agent: "",
        project: "repo",
        tokens: 15,
        cacheRead: 2,
        weighted: 1 + 0.2 + 3 * 1.25 + 4 * 2 + 5 * 5,
      },
    ]);
    expect(view.fiveHour).toMatchObject({ percent: 40, open: true });
  });
});

describe("backtest", () => {
  test("a capped close is a floor: projecting at or over it is right", () => {
    expect(closeError(120, CAP, true)).toBe(0);
    expect(closeError(80, CAP, true)).toBe(CAP - 80);
    expect(closeError(120, 70, false)).toBe(30);
  });

  test("tests only closed whole weeks, both methods on the same cells", () => {
    const { cells, rows } = backtest([steady(0), steady(1), steady(2)], asIs);
    expect(cells.filter((c) => c.method === "profile")).toHaveLength(6);
    expect(cells.filter((c) => c.method === "pace")).toHaveLength(6);
    for (const c of cells) expect(c.error).toBeCloseTo(0, 6);
    expect(rows).toHaveLength(12);
  });

  // Under steady weeks the profile closes at spent × 168 / hours gone by, the pace at the last
  // 24 h carried on: both exact here.
  test("errors per day and method, exact, on a week that speeds up", () => {
    const fast = made(2, (k) => (k < 72 ? 0.25 : 0.5)); // closes at 66
    const { rows } = backtest([steady(0), steady(1), fast], asIs);
    const mean = (method: string) =>
      rows.filter((r) => r.method === method).map((r) => Number(r.mean.toFixed(6)));
    expect(mean("profile")).toEqual([24, 24, 24, 13.5, 7.2, 3]);
    expect(mean("pace")).toEqual([24, 24, 24, 0, 0, 0]);
    expect(methodsByDay(rows)).toEqual(["profile", "profile", "profile", "pace", "pace", "pace"]);
  });

  test("a week stopped by the cap scores a projection at or over it as right", () => {
    // 80 % at the pace of the first three days, then the cap before day 5.
    const capped = made(2, (k) => (k < 72 ? 80 / 168 : 2.5));
    const { cells } = backtest([steady(0), steady(1), capped], asIs);
    const days = cells.filter((c) => c.method === "pace").map((c) => [c.day, c.error]);
    expect(days.map(([d]) => d)).toEqual([1, 2, 3, 4]);
    for (const [d, e] of days) expect(e).toBeCloseTo(d === 4 ? 0 : CAP - 80, 6);
  });

  test("a cell never sees a reading from after its cut", () => {
    // Two versions of the tested week that differ only after day 3: calls with no reading at
    // hours 70-71, then a reading at hour 80 that is flat in one and moves in the other.
    const run = (moved: boolean) => {
      const app = db();
      readings(app, 2, 0, () => 50 / 168);
      const w2 = START + 2 * 168 * H;
      for (let k = 0; k <= 66; k++)
        sample(app, "claude", 10_080, w2 + k * H + 600_000, 0.25 * (k + 1), w2 + 168 * H);
      sample(app, "claude", 10_080, w2 + 80 * H, 0.25 * 67 + (moved ? 5 : 0), w2 + 168 * H);
      sample(app, "claude", 10_080, w2 + 167 * H, 50, w2 + 168 * H);
      const until = w2 + 168 * H;
      const samples = samplesOf(app, "claude", until);
      const calls = new Set([70, 71].map((k) => Math.floor((w2 + k * H) / H)));
      const weeks = [0, 1, 2].map((w) => ({
        start: START + w * 168 * H,
        end: START + (w + 1) * 168 * H,
      }));
      const at = (t: WeekTrace, cut: number) =>
        traceWeek({ start: t.start, end: t.end }, samples, calls, cut, START - H);
      const traces = weeks.map((w) => traceWeek(w, samples, calls, until, START - H));
      return { cut: backtest(traces, at).cells, ahead: backtest(traces, asIs).cells };
    };
    const early = (cells: { day: number }[]) => cells.filter((c) => c.day <= 3);
    expect(early(run(true).cut)).toEqual(early(run(false).cut));
    // At the end of day 3 the calls' hours are unknown, whatever came after.
    expect(run(false).cut.some((c) => c.day === 3)).toBe(false);
    // Read with the whole week, the flat reading after would have let day 3 in.
    expect(run(false).ahead.some((c) => c.day === 3)).toBe(true);
  });

  test("each day keeps the method with the lower mean error", () => {
    const row = (day: number, method: "profile" | "pace", mean: number) => ({
      day,
      method,
      n: 5,
      mean,
      max: mean,
    });
    const rows = [
      row(1, "profile", 40),
      row(1, "pace", 60),
      row(2, "profile", 20),
      row(2, "pace", 10),
    ];
    expect(methodsByDay(rows).slice(0, 3)).toEqual(["profile", "pace", "profile"]);
  });
});

describe("quotaView at a cut", () => {
  // Seven closed weeks that differ, so the backtest has error to measure, and an open one.
  const rate = (w: number, k: number) => (k < 72 ? 0.2 + 0.03 * w : 0.3 + 0.05 * (w % 3));
  const seven = () => {
    const app = db();
    readings(app, 7, 60, rate);
    return app;
  };
  const W7 = START + 7 * 168 * H;

  test("the band is the backtest error of today's method, grown with the horizon", () => {
    const until = W7 + 50.5 * H;
    const v = QuotaView.parse(quotaView(seven(), until));
    const p = v.projection;
    expect(p).not.toBeNull();
    expect(p?.error?.day).toBe(2);
    expect(p?.method).toBe(v.backtest.byDay[1] as "profile" | "pace");
    const err = p?.error?.points ?? 0;
    expect(err).toBeGreaterThan(0);
    const n = p?.mid.length ?? 0;
    expect(n).toBe(168 - 50);
    p?.mid.forEach((m, i) => {
      const c = Math.min(100, m);
      expect(p.high[i]).toBeCloseTo(c + (err * (i + 1)) / n, 6);
      expect(p.low[i]).toBeCloseTo(Math.max(v.week.now ?? 0, c - (err * (i + 1)) / n), 6);
    });
  });

  test("a reading or a call after the cut leaves the whole view as it was", () => {
    const until = W7 + 50.5 * H;
    const app = seven();
    const call = (at: number) =>
      app
        .query("INSERT INTO agent_usage VALUES ('claude', 's1', '', 1, ?, 1, 2, 3, 4, 5)")
        .run(new Date(at).toISOString());
    call(until - 10 * 60_000);
    const before = quotaView(app, until);
    sample(app, "claude", 10_080, until + H, 70, W7 + 168 * H);
    sample(app, "claude", 300, until + H, 90, until + 3 * H);
    call(until + 30 * 60_000);
    expect(quotaView(app, until)).toEqual(before);
  });

  test("last week's value at this hour says whether it was read or left by its reset", async () => {
    const app = seven();
    const until = W7 + 50.5 * H;
    const v = quotaView(app, until);
    // Hourly readings: the last one of the week before up to hour 51 is at hour 50.
    expect(v.previous.readAt).toBe(new Date(START + 6 * 168 * H + 50 * H + 600_000).toISOString());
    const quiet = db();
    // The week before has no reading until hour 60, and no call: its 0 is the reset's.
    sample(quiet, "claude", 10_080, START - H, 0, START);
    sample(quiet, "claude", 10_080, START + 60 * H, 1, WEEK.end);
    sample(quiet, "claude", 10_080, WEEK.end + 10 * H, 20, WEEK.end + 168 * H);
    const cut = WEEK.end + 30 * H;
    expect(quotaView(quiet, cut).previous).toMatchObject({ atSamePoint: 0, readAt: null });
    const [a1] = await pains(
      observeDbs({ app: quiet, telemetry: null, projectOf: (c) => c, placeProject: new Map() }),
      { since: cut - 7 * 24 * H, until: cut, now: cut },
    );
    expect(a1?.coverage).toContain("no reading yet that week: the 0 its reset left");
  });

  test("nothing is projected before the first whole day, nor compared at hour 0", () => {
    const app = seven();
    expect(quotaView(app, W7 + 20.5 * H).projection).toBeNull();
    expect(quotaView(app, W7).previous.atSamePoint).toBeNull();
  });

  test("with no backtest for today the band is unmeasured, and the verdict stops at watch", async () => {
    // Two closed weeks: enough shape to project, none tested yet. The open week runs hot.
    const app = db();
    readings(app, 2, 30, (w, _k) => (w < 2 ? 50 / 168 : 2.5));
    const until = START + 2 * 168 * H + 30 * H;
    const v = quotaView(app, until);
    expect(v.projection?.error).toBeNull();
    expect(v.projection?.crossing.late).not.toBeNull();
    expect(verdictOf(v.projection)).toBe("watch");
    const [a1] = await pains(
      observeDbs({ app, telemetry: null, projectOf: (cwd) => cwd, placeProject: new Map() }),
      { since: until - 7 * 24 * H, until, now: until },
    );
    expect(a1?.verdict).toBe("watch");
    expect(a1?.coverage).toContain("no backtest for this day of the week yet, band unmeasured");
    expect(a1?.action).toMatch(
      /^Projected to reach 100 % around \d{4}-\d\d-\d\d \d\d:\d\dZ \(earliest /,
    );
    expect(a1?.action).not.toContain("low edge");
  });

  test("a reading with no percent never moves the week edges", () => {
    const app = db();
    const until = START + 30 * H;
    sample(app, "claude", 10_080, START + 2 * H, 5, WEEK.end);
    app
      .query("INSERT INTO plan_samples VALUES ('claude', 10080, ?, NULL, ?)")
      .run(new Date(START + 3 * H).toISOString(), new Date(WEEK.end + 50 * H).toISOString());
    expect(quotaWeeks(app, until, 1)).toEqual([WEEK]);
  });
});

describe("comparing with the week before", () => {
  const view = (
    level: (number | null)[],
    whole = true,
    elapsed = level.length,
    now: (number | null)[] = [],
  ) =>
    ({
      week: { elapsed, level: now },
      previous: { level },
      before: [{ whole }],
    }) as unknown as QuotaView;
  test("comparable only with a whole week, a value at the hour and no plan reset before it", () => {
    expect(notComparableOf(view([0, 5, 10]))).toBeUndefined();
    expect(notComparableOf(view([0, 5, 10], false))).toContain("start after it began");
    expect(notComparableOf(view([0, 5, null]))).toBe("no data at hour 3 of the week before");
    expect(notComparableOf(view([90, 99, 2]))).toContain("plan reset");
    // A reset after the hour compared does not matter.
    expect(notComparableOf(view([90, 99, 2], true, 2))).toBeUndefined();
    expect(notComparableOf(view([], true, 0))).toBeUndefined();
    expect(notComparableOf(view([0, 5, 10], true, 3, [98, 99, 1]))).toBe(
      "the plan reset this week mid-week",
    );
  });
});

describe("verdict", () => {
  const projection = (late: boolean, error: boolean): QuotaView["projection"] => ({
    method: "profile",
    mid: [100],
    low: [late ? 100 : 90],
    high: [110],
    crossing: { mid: "2026-11-07T00:00:00.000Z", early: null, late: late ? "x" : null },
    error: error ? { day: 1, points: 10, max: 20, weeks: 4 } : null,
  });
  test("bad only when the low edge reaches 100 and the band was measured", () => {
    expect(verdictOf(projection(true, true))).toBe("bad");
    expect(verdictOf(projection(true, false))).toBe("watch");
    expect(verdictOf(projection(false, true))).toBe("watch");
    expect(verdictOf(null)).toBe("unknown");
    // At 90 % the week is spent whatever the projection says.
    expect(verdictOf(null, 90)).toBe("bad");
    expect(verdictOf(projection(false, true), 89)).toBe("watch");
  });
});

describe("slots", () => {
  test("the hour the clocks go back adds into its slot, never over it", () => {
    const zone = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    process.env.TZ = "Europe/Madrid";
    try {
      const t = { ...made(0, () => 0.5), start: Date.parse("2026-10-23T18:00:00Z") };
      t.end = t.start + 168 * H;
      const slots = slotsOf(t);
      expect(slots.reduce<number>((n, v) => n + (v ?? 0), 0)).toBeCloseTo(84, 6);
      expect(slots.filter((v) => v === null)).toHaveLength(1);
      expect(Math.max(...slots.map((v) => v ?? 0))).toBeCloseTo(1, 6);
    } finally {
      process.env.TZ = zone;
    }
  });
});

describe("band and windows", () => {
  test("the band grows from nothing at the cut to the close error at the close", () => {
    const { low, high } = bandOf([20, 30, 40, 50], 12, 40);
    expect(high).toEqual([30, 50, 70, 90]);
    expect(low).toEqual([12, 12, 12, 12]);
    expect(bandOf([20, 60], 12, 20).low).toEqual([12, 40]);
  });

  test("five-hour windows count by reset, recent by a reading in the window", () => {
    const w = (at: number, percent: number, reset: number): Sample => ({
      minutes: 300,
      at: START + at * H,
      percent,
      reset: START + reset * H,
    });
    const samples = [w(1, 50, 5), w(4, 96, 5), w(6, 10, 10), w(200, 99, 205), w(201, 20, 210)];
    expect(fiveHourWindows(samples, START + 202 * H, 7 * 24 * H)).toEqual({
      at: 95,
      all: { total: 4, reached: 2 },
      recent: { total: 2, reached: 1 },
    });
  });
});

describe("crossings", () => {
  test("the first hour a path reaches 100", () => {
    const t = trace([], [], START + 10 * H);
    expect(crossingOf(t, 10, [90, 99, 100, 120])).toBe(START + 13 * H);
    expect(crossingOf(t, 10, [90, 99])).toBeNull();
  });

  test("the five-hour window projects to its reset, and an expired one is closed", () => {
    const reset = START + 5 * H;
    const s: Sample = { minutes: 300, at: START + 2 * H, percent: 50, reset };
    expect(fiveHourOf([s], START + 2 * H)).toMatchObject({
      open: true,
      projected: 125,
      crossing: START + 4 * H,
    });
    expect(fiveHourOf([s], reset + 1)).toMatchObject({ open: false, percent: 0 });
  });
});
