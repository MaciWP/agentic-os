import type { Database } from "bun:sqlite";
import type { PainVerdict } from "../../../shared/observe/pain.ts";
import type { QuotaView } from "../../../shared/observe/quota.ts";
import {
  HOUR,
  MIN_PROJECTION_HOURS,
  PACE_HOURS,
  paceRest,
  profileRest,
  slotOf,
  WEEK_HOURS,
  type WeekSlots,
} from "../../../shared/projection.ts";
import { PROFILE_WEEKS, periodBounds } from "../usage/period.ts";
import type { PainSource } from "./dbs.ts";

// Pain A1, running out of Claude quota: the plan's weekly percent hour by hour, where it ends,
// and how far that projection has been right before. Reads only plan_samples and agent_usage
// rows stamped at or before the cut, so two runs with the same cut agree.

// A week at or over this percent was cut short by the limit: what it would have used is unknown.
export const CAP = 99;
// A fall larger than this under one reset is a reset the plan gave mid-week, not noise.
const OUT_OF_BAND_FALL = 50;
const WEEK_MINUTES = 10_080;
const FIVE_HOURS = 300;

export type Sample = { minutes: number; at: number; percent: number; reset: number | null };
export type Week = { start: number; end: number };

// The plan's samples of one harness up to the cut, oldest first. A reading with no percent says
// nothing and is left out.
export function samplesOf(app: Database, harness: string, until: number): Sample[] {
  return app
    .query<
      { minutes: number; at: string; percent: number; reset: string | null },
      [string, string]
    >(
      `SELECT window_minutes AS minutes, at, percent, reset_at AS reset FROM plan_samples
       WHERE harness = ? AND at <= ? AND percent IS NOT NULL ORDER BY at`,
    )
    .all(harness, new Date(until).toISOString())
    .map((r) => ({
      minutes: r.minutes,
      at: Date.parse(r.at),
      percent: r.percent,
      reset: r.reset ? Date.parse(r.reset) : null,
    }));
}

// The weekly reset as the newest sample at or before the cut knows it (never a later one).
export function weeklyReset(samples: Sample[]): string | null {
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i];
    if (s && s.minutes === WEEK_MINUTES && s.reset !== null) return new Date(s.reset).toISOString();
  }
  return null;
}

// The last `n` quota weeks up to the cut, oldest first, the open one last: the usage chart's
// edges (periodBounds), anchored on the reset known at the cut.
export function weeksAt(samples: Sample[], until: number, n: number): Week[] {
  const reset = weeklyReset(samples);
  const anchor = reset ? { at: reset, from: "sample" as const } : null;
  return Array.from({ length: n }, (_, i) => {
    const b = periodBounds({ kind: "week", offset: n - 1 - i }, new Date(until), anchor);
    return { start: b.start.getTime(), end: b.end.getTime() };
  });
}

// The last `n` quota weeks up to the cut, read straight from the database: the edges every
// area's weekly series uses (PainWindow.weeks), so all of them match the quota chart's.
export function quotaWeeks(app: Database, until: number, n: number): Week[] {
  const row = app
    .query<{ reset: string }, [string]>(
      `SELECT reset_at AS reset FROM plan_samples
       WHERE harness = 'claude' AND window_minutes = ${WEEK_MINUTES} AND reset_at IS NOT NULL
         AND percent IS NOT NULL AND at <= ? ORDER BY at DESC LIMIT 1`,
    )
    .get(new Date(until).toISOString());
  const samples: Sample[] = row
    ? [{ minutes: WEEK_MINUTES, at: until, percent: 0, reset: Date.parse(row.reset) }]
    : [];
  return weeksAt(samples, until, n);
}

// The epoch hours with at least one Claude call from this Mac, from `since` to the cut.
export function callHoursOf(app: Database, since: number, until: number): Set<number> {
  const rows = app
    .query<{ h: number }, [string, string]>(
      `SELECT DISTINCT CAST(strftime('%s', at) AS INTEGER) / 3600 AS h FROM agent_usage
       WHERE harness = 'claude' AND at >= ? AND at <= ?`,
    )
    .all(new Date(since).toISOString(), new Date(until).toISOString());
  return new Set(rows.map((r) => r.h));
}

export type WeekTrace = Week & {
  // Hours gone by at the cut: 168 for a closed week.
  elapsed: number;
  // The weekly percent at the end of each hour gone by; null where it is unknown.
  level: (number | null)[];
  // The last reading at the end of each hour, even across an unknown stretch: the step a
  // projection starts from.
  last: (number | null)[];
  // What each hour added; null when unknown, or when the week was already at the cap.
  added: (number | null)[];
  peak: number | null;
  // The plan reset the percent mid-week (a fall over OUT_OF_BAND_FALL under one reset).
  outOfBand: boolean;
  // The first hour at or over CAP; null when never.
  capped: number | null;
  // Hours with Claude calls and no reading across which the percent moved.
  noData: number;
  // The readings reach back before the week began, so it starts from a known 0.
  whole: boolean;
};

// One week of readings, hour by hour. Samples are written only when a percent changes, so an
// hour with no reading is flat unless it had Claude calls and the weekly percent around it
// moved: then it is unknown ("no data"), and so is what the hour that closes the stretch adds.
export function traceWeek(
  week: Week,
  samples: Sample[],
  callHours: Set<number>,
  until: number,
  firstReading: number,
): WeekTrace {
  const hours = Math.round((week.end - week.start) / HOUR);
  const elapsed = Math.min(hours, Math.max(0, Math.ceil((until - week.start) / HOUR)));
  const inWeek = samples.filter((s) => s.at >= week.start && s.at < week.end && s.at <= until);
  // A weekly reading whose own reset had already passed carries the window before: left out.
  const weekly = inWeek.filter(
    (s) => s.minutes === WEEK_MINUTES && (s.reset === null || s.reset > s.at),
  );
  const read = new Set(inWeek.map((s) => Math.floor((s.at - week.start) / HOUR)));
  const whole = firstReading <= week.start;
  const level: (number | null)[] = [];
  const last: (number | null)[] = [];
  const added: (number | null)[] = [];
  let current: number | null = whole ? 0 : null;
  let next = 0;
  let unknown = !whole;
  let outOfBand = false;
  let capped: number | null = null;
  let noData = 0;
  for (let k = 0; k < elapsed; k++) {
    const end = week.start + (k + 1) * HOUR;
    const before = current;
    let add: number | null = 0;
    let moved = false;
    while (next < weekly.length && (weekly[next]?.at ?? end) < end) {
      const p = weekly[next]?.percent ?? 0;
      if (current === null) add = null;
      else if (p < current - OUT_OF_BAND_FALL) {
        outOfBand = true;
        if (add !== null) add += p;
      } else if (add !== null) add += Math.max(0, p - current);
      current = p;
      moved = true;
      next++;
    }
    // An hour with no reading of its own is unknown when it had calls and the percent around
    // it moved: the next weekly reading differs from the last one, or none has come yet.
    const nextAfter = weekly[next]?.percent;
    const stretchMoves = nextAfter === undefined || nextAfter !== current;
    const blind =
      current === null ||
      (!read.has(k) && callHours.has(Math.floor((end - HOUR) / HOUR)) && !moved && stretchMoves);
    if (blind) {
      unknown = true;
      noData++;
    }
    const atCap = before !== null && before >= CAP && !(current !== null && current < before);
    if (blind || atCap) add = null;
    else if (moved && unknown) {
      add = null;
      unknown = false;
    }
    if (capped === null && current !== null && current >= CAP) capped = k;
    level.push(blind ? null : current);
    last.push(current);
    added.push(add);
  }
  const peak = weekly.length ? Math.max(...weekly.map((s) => s.percent)) : null;
  return {
    ...week,
    elapsed,
    level,
    last,
    added,
    peak,
    outOfBand,
    capped,
    noData,
    whole,
  };
}

// A week as what each hour-of-week slot added, for the profile. Two hours share a slot when the
// clocks go back: they add up, as in weeksBySlot.
export const slotsOf = (t: WeekTrace): WeekSlots => {
  const out: WeekSlots = Array(WEEK_HOURS).fill(null);
  t.added.forEach((v, k) => {
    const slot = slotOf(t.start + k * HOUR);
    if (v !== null) out[slot] = (out[slot] ?? 0) + v;
  });
  return out;
};

export type Method = "profile" | "pace";
export type Forecast = { mid: number[]; low: number[]; high: number[] };

// Where the week ends from the end of hour `elapsed`, by one method; null when the method has
// too little. `spent` defaults to the reading at that hour; a live cut inside an hour passes
// its latest reading.
export function forecast(
  t: WeekTrace,
  elapsed: number,
  before: WeekTrace[],
  method: Method,
  spent: number | null = t.last[elapsed - 1] ?? null,
): Forecast | null {
  if (spent === null || elapsed < MIN_PROJECTION_HOURS) return null;
  const hours = Math.round((t.end - t.start) / HOUR);
  const window = Math.min(PACE_HOURS, elapsed);
  if (method === "profile") {
    const rest = profileRest({
      start: t.start,
      hours,
      elapsed,
      spent,
      window,
      weeks: before.map(slotsOf),
    });
    return rest ? rest.path : null;
  }
  const known = t.added.slice(elapsed - window, elapsed).filter((v): v is number => v !== null);
  if (known.length < window / 2) return null;
  const perHour = known.reduce((n, v) => n + v, 0) / known.length;
  const mid = paceRest(spent, perHour, hours, elapsed);
  return { mid, low: mid, high: mid };
}

// Points between a projected close and the real one. A week stopped by the cap only says it
// would have used at least CAP, so a projection at or over it is right.
export function closeError(projected: number, close: number, censored: boolean): number {
  const p = Math.min(100, projected);
  return censored ? Math.max(0, CAP - p) : Math.abs(p - close);
}

export type BacktestCell = { week: string; day: number; method: Method; error: number };
export type BacktestRow = { day: number; method: Method; n: number; mean: number; max: number };

// Every closed week with a known start and no mid-week reset, projected from the end of each
// elapsed day with the PROFILE_WEEKS weeks before it, both methods on the same cells. `at`
// rebuilds a week as it stood at a cut, so a cell never sees a reading from after it.
export function backtest(
  traces: WeekTrace[],
  at: (t: WeekTrace, cut: number) => WeekTrace,
): { cells: BacktestCell[]; rows: BacktestRow[] } {
  const cells: BacktestCell[] = [];
  traces.forEach((t, i) => {
    if (t.elapsed < WEEK_HOURS || !t.whole || t.outOfBand) return;
    const close = t.last.at(-1);
    if (close === null || close === undefined) return;
    const censored = close >= CAP;
    const before = traces.slice(Math.max(0, i - PROFILE_WEEKS), i);
    for (let day = 1; day < 7; day++) {
      const e = day * 24;
      const then = at(t, t.start + e * HOUR);
      if (then.level[e - 1] === null || (then.last[e - 1] ?? 0) >= CAP) continue;
      const both = (["profile", "pace"] as const).map((m) => forecast(then, e, before, m));
      if (both.some((f) => !f)) continue;
      both.forEach((f, j) => {
        cells.push({
          week: new Date(t.start).toISOString(),
          day,
          method: j === 0 ? "profile" : "pace",
          error: closeError(f?.mid.at(-1) ?? 0, close, censored),
        });
      });
    }
  });
  const rows: BacktestRow[] = [];
  for (const method of ["profile", "pace"] as const)
    for (let day = 1; day < 7; day++) {
      const errs = cells.filter((c) => c.method === method && c.day === day).map((c) => c.error);
      if (errs.length)
        rows.push({
          day,
          method,
          n: errs.length,
          mean: errs.reduce((n, v) => n + v, 0) / errs.length,
          max: Math.max(...errs),
        });
    }
  return { cells, rows };
}

// The first instant a path (one value per hour after `elapsed`) reaches 100; null when never.
export function crossingOf(t: WeekTrace, elapsed: number, path: number[]): number | null {
  const i = path.findIndex((v) => v >= 100);
  return i < 0 ? null : t.start + (elapsed + i + 1) * HOUR;
}

// What the open five-hour window has used at its last reading and where it ends at that pace.
export function fiveHourOf(samples: Sample[], until: number) {
  const s = samples.filter((x) => x.minutes === FIVE_HOURS).at(-1);
  if (!s || s.reset === null) return null;
  if (s.reset <= until) return { percent: 0, at: s.at, reset: s.reset, open: false } as const;
  const used = (s.at - (s.reset - FIVE_HOURS * 60_000)) / HOUR;
  // Under a quarter of an hour in, the pace is noise.
  const perHour = used >= 0.25 ? s.percent / used : null;
  const projected = perHour === null ? null : s.percent + (perHour * (s.reset - s.at)) / HOUR;
  const crossing =
    perHour && projected !== null && projected >= 100
      ? s.at + ((100 - s.percent) / perHour) * HOUR
      : null;
  return { percent: s.percent, at: s.at, reset: s.reset, open: true, projected, crossing } as const;
}

// The method with the lower mean error at each elapsed day (index 0 = day 1): the backtest
// shows the shape of the weeks before is better early in the week and the last day's pace late.
export function methodsByDay(rows: BacktestRow[]): Method[] {
  return Array.from({ length: 6 }, (_, i) => {
    const at = (m: Method) => rows.find((r) => r.day === i + 1 && r.method === m)?.mean ?? null;
    const profile = at("profile");
    const pace = at("pace");
    return profile === null || pace === null || profile <= pace ? "profile" : "pace";
  });
}

// The band around a projected path: the backtest's mean error at the close, grown in step with
// the horizon (none at the cut, all of it at the close), never under the reading at the cut.
export function bandOf(mid: number[], now: number, closeError: number) {
  const share = (i: number) => (i + 1) / mid.length;
  return {
    low: mid.map((v, i) => Math.max(now, v - closeError * share(i))),
    high: mid.map((v, i) => v + closeError * share(i)),
  };
}

// The Claude five-hour windows up to the cut, by their reset: all of them and those whose
// highest reading reached `at` percent; `recent` counts the windows with a reading in the
// `recentMs` before the cut.
export function fiveHourWindows(samples: Sample[], until: number, recentMs: number, at = 95) {
  const peak = new Map<number, number>();
  const recent = new Set<number>();
  for (const s of samples) {
    if (s.minutes !== FIVE_HOURS || s.reset === null) continue;
    peak.set(s.reset, Math.max(peak.get(s.reset) ?? 0, s.percent));
    if (s.at > until - recentMs) recent.add(s.reset);
  }
  const count = (resets: number[]) => ({
    total: resets.length,
    reached: resets.filter((r) => (peak.get(r) ?? 0) >= at).length,
  });
  return { at, all: count([...peak.keys()]), recent: count([...recent]) };
}

// What a token of each kind weighs against one input token, from the ratios every Claude model's
// price keeps (cache read 0.1×, cache write 1.25×, one-hour write 2×, output 5×). Cache reads are
// most of the tokens but little of the quota, so a raw sum would name the longest context, not
// the agent that burns most.
const WEIGHT = { input: 1, cache_read: 0.1, cache_write: 1.25, cache_write_1h: 2, output: 5 };

// Claude tokens each session and agent burned in the hour before the cut, heaviest first:
// `weighted` in input-token equivalents (WEIGHT), `tokens` the raw sum, `cacheRead` apart.
export function burnOf(app: Database, until: number, limit = 10) {
  return app
    .query<
      {
        harness: string;
        session: string;
        agent: string;
        place: number;
        tokens: number;
        cacheRead: number;
        weighted: number;
      },
      [string, string]
    >(
      // The place of the session's last call: with one max() in the query, SQLite takes the
      // bare place_id from that row.
      `SELECT harness, session_id AS session, agent, place_id AS place, max(at),
         sum(input + cache_read + cache_write + cache_write_1h + output) AS tokens,
         sum(cache_read) AS cacheRead,
         sum(input * ${WEIGHT.input} + cache_read * ${WEIGHT.cache_read}
           + cache_write * ${WEIGHT.cache_write} + cache_write_1h * ${WEIGHT.cache_write_1h}
           + output * ${WEIGHT.output}) AS weighted
       FROM agent_usage WHERE harness = 'claude' AND at > ? AND at <= ?
       GROUP BY harness, session_id, agent ORDER BY weighted DESC LIMIT ${limit}`,
    )
    .all(new Date(until - HOUR).toISOString(), new Date(until).toISOString());
}

// Weeks read for the chart: the open one, the one before and the four before that.
const SHOWN_WEEKS = 2 + PROFILE_WEEKS;
// Weeks before the shown ones, so the oldest shown week still has PROFILE_WEEKS behind it in
// the backtest.
const TESTED_WEEKS = SHOWN_WEEKS + PROFILE_WEEKS;
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export function quotaView(
  app: Database,
  until: number,
  placeProject: Map<number, string> = new Map(),
): QuotaView {
  const samples = samplesOf(app, "claude", until);
  const first = samples[0]?.at ?? until;
  const weeks = weeksAt(samples, until, TESTED_WEEKS);
  const calls = callHoursOf(app, weeks[0]?.start ?? until, until);
  const trace = (w: Week, cut: number) => traceWeek(w, samples, calls, cut, first);
  const traces = weeks.map((w) => trace(w, until));
  const closed = traces.slice(0, -1);
  const { rows } = backtest(closed, trace);
  const byDay = methodsByDay(rows);
  const week = traces.at(-1) as WeekTrace;
  const previous = traces.at(-2) as WeekTrace;
  const elapsed = week.elapsed;
  // The projection runs from the last whole hour, from the latest reading; the backtest only
  // measured it from the end of a whole day, so none is drawn before the first one.
  const whole = Math.min(WEEK_HOURS, Math.floor((until - week.start) / HOUR));
  const day = Math.min(6, Math.floor(whole / 24));
  const method = byDay[day - 1] ?? "profile";
  const now = week.last[elapsed - 1] ?? null;
  const path =
    day >= 1 && whole < WEEK_HOURS
      ? forecast(week, whole, closed.slice(-PROFILE_WEEKS), method, now)
      : null;
  const err = rows.find((r) => r.day === day && r.method === method) ?? null;
  const mid = path?.mid ?? [];
  // The backtest scored closes capped at 100, so the band surrounds the capped path: an
  // overshoot it never measured cannot carry the low edge over 100.
  const { low, high } = bandOf(
    mid.map((v) => Math.min(100, v)),
    now ?? 0,
    err?.mean ?? 0,
  );
  const codex = samplesOf(app, "codex", until);
  const lastReading = samples.at(-1)?.at ?? null;
  return {
    at: iso(until) as string,
    week: {
      start: iso(week.start) as string,
      end: iso(week.end) as string,
      elapsed,
      level: week.level,
      now,
      peak: week.peak,
      noData: week.noData,
    },
    previous: {
      start: iso(previous.start) as string,
      level: previous.level,
      atSamePoint: elapsed > 0 ? (previous.last[elapsed - 1] ?? null) : null,
      readAt: iso(
        samples
          .filter(
            (x) =>
              x.minutes === WEEK_MINUTES &&
              x.at >= previous.start &&
              x.at < previous.start + elapsed * HOUR &&
              (x.reset === null || x.reset > x.at),
          )
          .at(-1)?.at ?? null,
      ),
    },
    before: traces.slice(-SHOWN_WEEKS, -1).map((t) => ({
      start: iso(t.start) as string,
      peak: t.peak,
      capped: t.capped !== null,
      outOfBand: t.outOfBand,
      whole: t.whole,
      noData: t.noData,
    })),
    projection: path
      ? {
          method,
          mid,
          low,
          high,
          crossing: {
            mid: iso(crossingOf(week, whole, mid)),
            early: iso(crossingOf(week, whole, high)),
            late: iso(crossingOf(week, whole, low)),
          },
          error: err ? { day, points: err.mean, max: err.max, weeks: err.n } : null,
        }
      : null,
    backtest: { rows, byDay },
    fiveHour: (() => {
      const f = fiveHourOf(samples, until);
      return (
        f && {
          ...f,
          at: iso(f.at),
          reset: iso(f.reset),
          crossing: iso(f.open ? f.crossing : null),
          projected: f.open ? f.projected : null,
        }
      );
    })(),
    codex: [WEEK_MINUTES, FIVE_HOURS].flatMap((minutes) => {
      const s = codex.filter((x) => x.minutes === minutes).at(-1);
      return s
        ? [
            {
              minutes,
              percent: s.percent,
              at: iso(s.at),
              reset: iso(s.reset),
              expired: s.reset !== null && s.reset <= until,
            },
          ]
        : [];
    }),
    windows: fiveHourWindows(samples, until, 7 * 24 * HOUR),
    burn: burnOf(app, until).map(({ place, ...b }) => ({
      ...b,
      project: placeProject.get(place) ?? "",
    })),
    lastReading: iso(lastReading),
  };
}

const pct = (v: number) => `${Math.round(v)} %`;
const hhmm = (s: string) => s.slice(0, 16).replace("T", " ");

// At or over this weekly percent the week is as good as spent, whatever the projection says.
export const SPENT = 90;

// Bad when the reading is at SPENT or over, or when even the low edge of a measured band reaches
// 100 (only with no error at that horizon, since the band surrounds the capped path); watch when
// the middle or the high edge does. With no backtest for today the band is unmeasured: never bad
// from the projection.
export function verdictOf(p: QuotaView["projection"], now: number | null = null): PainVerdict {
  if (now !== null && now >= SPENT) return "bad";
  if (!p) return "unknown";
  if (p.crossing.late && p.error) return "bad";
  return p.crossing.mid || p.crossing.early || p.crossing.late ? "watch" : "ok";
}

// Why the week before cannot be compared at the same hour; undefined when it can. Its readings
// must reach back before it began and give that hour a value, and neither week may carry a plan
// reset up to that hour.
export function notComparableOf(v: QuotaView): string | undefined {
  const hour = v.week.elapsed;
  if (hour === 0) return undefined;
  if (v.before.at(-1)?.whole === false)
    return "the readings of the week before start after it began";
  const before = v.previous.level.slice(0, hour);
  if (before[hour - 1] === null || before[hour - 1] === undefined)
    return `no data at hour ${hour} of the week before`;
  const reset = (level: (number | null)[]) => {
    let top = 0;
    for (const p of level) {
      if (p === null) continue;
      if (p < top - OUT_OF_BAND_FALL) return true;
      top = Math.max(top, p);
    }
    return false;
  };
  if (reset(before)) return `the plan reset the week before before hour ${hour}`;
  if (reset(v.week.level)) return "the plan reset this week mid-week";
  return undefined;
}

// Last week's percent at this hour and where it comes from: a reading, or the 0 its reset left
// before any reading came.
function sameHour(v: QuotaView): string {
  const { atSamePoint: p, readAt } = v.previous;
  const at = `at hour ${v.week.elapsed}`;
  if (p === null) return `no value ${at}`;
  return readAt
    ? `${pct(p)} ${at}, last read ${hhmm(readAt)}Z`
    : `${pct(p)} ${at}, no reading yet that week: the 0 its reset left, with no Claude call from this Mac moving it`;
}

// A1 as one reading for `aos pains` and the page: the weekly percent at the cut against the
// same point of the week before, and the verdict from where the projection lands.
export const pains: PainSource = (dbs, window) => {
  const v = quotaView(dbs.app, window.until, dbs.placeProject);
  const p = v.projection;
  const top = v.burn[0];
  const verdict = verdictOf(p, v.week.now);
  const ends = p ? pct(Math.min(100, p.mid.at(-1) ?? 0)) : null;
  const burner = top ? `${top.harness} ${top.agent || "main"} in ${top.session.slice(0, 8)}` : null;
  const by = (at: string | null | undefined) => (at ? `${hhmm(at)}Z` : "after the reset");
  const spread = p?.error ? ` ±${Math.round(p.error.points)} points by the close` : "";
  const who = burner ? ` (${burner})` : "";
  const action =
    verdict === "bad"
      ? (v.week.now ?? 0) >= SPENT
        ? `At ${pct(v.week.now ?? 0)} of the week: stop or defer the agent burning most${who}`
        : `Reaches 100 % by ${by(p?.crossing.late)} even at the low edge: stop or defer the agent burning most${who}`
      : verdict === "watch"
        ? `Projected to reach 100 % around ${by(p?.crossing.mid ?? p?.crossing.early)} (earliest ${by(p?.crossing.early)})${p?.error ? `; backtest error ~${Math.round(p.error.points)} points on day ${p.error.day}, which scores the week's end, not the crossing time` : ""}: watch the agent burning most${who}`
        : verdict === "ok"
          ? `None: projected to close the week near ${ends}${spread}`
          : "Wait for the first whole day and enough readings to project this week";
  return [
    {
      id: "A1",
      title: "Running out of Claude quota",
      kind: "historical",
      at: v.at,
      since: v.week.start,
      value: v.week.now,
      unit: "%",
      previous: v.previous.atSamePoint,
      notComparable: notComparableOf(v),
      better: "lower",
      series: [...v.before, { start: v.week.start, peak: v.week.peak }].map((w) => ({
        weekStart: w.start,
        value: w.peak,
      })),
      verdict,
      action,
      coverage: `Change against the same hour of last week (${sameHour(v)}); account-wide plan, so not split by project, read from this Mac; ${v.week.noData} h without data this week; last reading ${v.lastReading ? `${hhmm(v.lastReading)}Z` : "none"}${p ? (p.error ? `; projection erred ${p.error.points.toFixed(0)} points on day ${p.error.day} over ${p.error.weeks} weeks, scored on the close capped at 100; crossing times are the path's, not backtested` : "; no backtest for this day of the week yet, band unmeasured") : ""}`,
      harnesses: ["claude"],
      byProject: null,
    },
  ];
};
