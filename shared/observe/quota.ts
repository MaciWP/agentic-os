import { z } from "zod";

// The chart payload of pain A1 (GET /api/observe/quota): the Claude plan's weekly percent hour
// by hour, where it ends and how far that projection has been right. Historical: computed only
// from readings at or before `at`. Percent of the plan, never derived from dollars.

const iso = z.iso.datetime();
const Method = z.enum(["profile", "pace"]);

const BacktestRow = z.object({
  // Days gone by when the projection was made, 1 to 6.
  day: z.number().int().min(1).max(6),
  method: Method,
  // Weeks tested on that day.
  n: z.number().int().positive(),
  // Points between the projected close and the real one, mean and worst.
  mean: z.number().nonnegative(),
  max: z.number().nonnegative(),
});

export const QuotaView = z.object({
  // The cut.
  at: iso,
  week: z.object({
    start: iso,
    end: iso,
    // Hours gone by at the cut.
    elapsed: z.number().int().nonnegative(),
    // Percent at the end of each hour gone by; null: no data that hour, never zero.
    level: z.array(z.number().nullable()),
    // The last reading at the cut.
    now: z.number().nullable(),
    peak: z.number().nullable(),
    // Hours without data so far.
    noData: z.number().int().nonnegative(),
  }),
  // The week before, for the dashed line, and its percent at the same hour.
  previous: z.object({
    start: iso,
    level: z.array(z.number().nullable()),
    atSamePoint: z.number().nullable(),
    // The last weekly reading of that week up to the same hour; null when it had none yet, so
    // `atSamePoint` is the 0 its reset left (flat: no Claude call with the percent moving).
    readAt: iso.nullable(),
  }),
  // The five weeks before the open one, oldest first.
  before: z.array(
    z.object({
      start: iso,
      peak: z.number().nullable(),
      // Stopped by the limit, so what it would have used is unknown.
      capped: z.boolean(),
      // The plan reset the percent mid-week.
      outOfBand: z.boolean(),
      // The readings cover the whole week.
      whole: z.boolean(),
      noData: z.number().int().nonnegative(),
    }),
  ),
  // null when there is too little to project (or the week is closed).
  projection: z
    .object({
      method: Method,
      // One value per hour from the hour after `week.elapsed` to the end of the week. The band is
      // this method's backtest mean error at the close for this day of the week, grown in step
      // with the horizon: none at the cut, all of it at the close; never under the reading now.
      mid: z.array(z.number()),
      low: z.array(z.number()),
      high: z.array(z.number()),
      // When the path reaches 100: the middle, the high edge (early) and the low edge (late).
      crossing: z.object({ mid: iso.nullable(), early: iso.nullable(), late: iso.nullable() }),
      error: z
        .object({
          day: z.number().int(),
          points: z.number().nonnegative(),
          max: z.number().nonnegative(),
          weeks: z.number().int().positive(),
        })
        .nullable(),
    })
    .nullable(),
  backtest: z.object({
    rows: z.array(BacktestRow),
    // The method used at each elapsed day, index 0 = day 1.
    byDay: z.array(Method),
  }),
  // The Claude five-hour window at its last reading; null with no reading.
  fiveHour: z
    .object({
      percent: z.number(),
      at: iso.nullable(),
      reset: iso.nullable(),
      // false: the window ended before the cut and none has opened since.
      open: z.boolean(),
      // Percent at the reset at the pace so far, and when it reaches 100; null when unknown.
      projected: z.number().nullable(),
      crossing: iso.nullable(),
    })
    .nullable(),
  // Codex's own windows, apart: never added to Claude's.
  codex: z.array(
    z.object({
      minutes: z.number().int().positive(),
      percent: z.number(),
      at: iso.nullable(),
      reset: iso.nullable(),
      expired: z.boolean(),
    }),
  ),
  // Claude five-hour windows up to the cut, by reset: how many, and how many reached `at` %;
  // `recent` counts the windows with a reading in the 7 days before the cut.
  windows: z.object({
    at: z.number(),
    all: z.object({
      total: z.number().int().nonnegative(),
      reached: z.number().int().nonnegative(),
    }),
    recent: z.object({
      total: z.number().int().nonnegative(),
      reached: z.number().int().nonnegative(),
    }),
  }),
  // Claude tokens each session and agent burned in the hour before the cut, heaviest first.
  // `weighted` is in input-token equivalents (cache read 0.1×, cache write 1.25×, one-hour write
  // 2×, output 5×), what the ranking uses; `tokens` the raw sum; `cacheRead` its cache reads.
  // `agent` is '' for the main agent; `project` '' when the folder is unknown. Names stay local.
  burn: z.array(
    z.object({
      harness: z.string(),
      session: z.string(),
      agent: z.string(),
      project: z.string(),
      tokens: z.number().nonnegative(),
      cacheRead: z.number().nonnegative(),
      weighted: z.number().nonnegative(),
    }),
  ),
  lastReading: iso.nullable(),
});
export type QuotaView = z.infer<typeof QuotaView>;
