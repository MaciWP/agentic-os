import type { Database } from "bun:sqlite";
import type { LimitWindow, Pace, PlanUsage } from "./plan-usage.ts";

// How fast each limit window fills, from plan_samples (usage/plan-samples.ts writes a row every
// 5 minutes when a percent changes). The pace is what the window added over the last stretch;
// the window fills at that pace unless it renews first.

const HOUR = 3_600_000;
// The stretch the pace is taken over: an hour of a 5-hour window, a day of a week.
const STRETCH_MS: Record<number, number> = { 300: HOUR, 10080: 24 * HOUR };
// Shorter than this a pace is noise: 20 minutes of a 5-hour window, 3 hours of a week.
const MIN_SPAN_MS: Record<number, number> = { 300: 20 * 60_000, 10080: 3 * HOUR };
// Readings of one window share its reset; Codex reports it to the second, so a few minutes apart
// is still the same window.
const SAME_RESET_MS = 10 * 60_000;

export type PaceSample = { at: number; percent: number; reset: number | null };

// The window's pace from its samples (oldest first) and its current reading, or undefined when
// the samples span too little time to say. Samples are written only on change, so the percent
// at the stretch's start is the last sample at or before it.
export function paceOf(samples: PaceSample[], w: LimitWindow, readAt: number): Pace | undefined {
  const stretch = STRETCH_MS[w.minutes];
  const minSpan = MIN_SPAN_MS[w.minutes];
  if (stretch === undefined || minSpan === undefined || w.percent === null || w.off) return;
  const reset = w.resetAt === null ? null : Date.parse(w.resetAt);
  const same = samples.filter(
    (s) =>
      s.at <= readAt &&
      (reset === null || s.reset === null || Math.abs(s.reset - reset) < SAME_RESET_MS),
  );
  const start = readAt - stretch;
  let base: { at: number; percent: number } | undefined;
  for (const s of same) {
    if (s.at <= start) base = { at: start, percent: s.percent };
    else {
      base ??= s;
      break;
    }
  }
  if (!base || readAt - base.at < minSpan) return;
  const perHour = ((w.percent - base.percent) / (readAt - base.at)) * HOUR;
  const rounded = Math.round(perHour * 10) / 10;
  if (perHour <= 0 || w.percent >= 100) return { perHour: Math.max(0, rounded), fullAt: null };
  const fullAt = readAt + ((100 - w.percent) / perHour) * HOUR;
  return {
    perHour: rounded,
    fullAt: reset !== null && fullAt >= reset ? null : new Date(fullAt).toISOString(),
  };
}

// The samples key: the harness, and agy's group, whose windows share their length.
export const sampleKey = (harness: string, w: Pick<LimitWindow, "group">) =>
  w.group ? `${harness}/${w.group}` : harness;

// Each window of `plan` with its pace, read from the last day of samples.
export function withPace(db: Database, harness: string, plan: PlanUsage): PlanUsage {
  if ("error" in plan) return plan;
  const readAt = Date.parse(plan.updatedAt);
  const query = db.query<
    { at: string; percent: number; reset: string | null },
    [string, number, string]
  >(
    `SELECT at, percent, reset_at AS reset FROM plan_samples
     WHERE harness = ? AND window_minutes = ? AND at >= ? AND percent IS NOT NULL ORDER BY at`,
  );
  const since = new Date(readAt - 26 * HOUR).toISOString();
  return {
    ...plan,
    windows: plan.windows.map((w) => {
      const rows = query.all(sampleKey(harness, w), w.minutes, since);
      const pace = paceOf(
        rows.map((r) => ({
          at: Date.parse(r.at),
          percent: r.percent,
          reset: r.reset ? Date.parse(r.reset) : null,
        })),
        w,
        readAt,
      );
      return pace ? { ...w, pace } : w;
    }),
  };
}
