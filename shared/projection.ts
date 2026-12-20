// Where an open period ends, from what it spent so far and the shape of the weeks before it.
// Pure, on plain numbers, so the usage chart (money or tokens), the quota projection (percent)
// and `bin/aos pains` share one method.

export const HOUR = 3_600_000;
export const WEEK_HOURS = 168;
// Under this many hours the pace is noise, and no projection is drawn.
export const MIN_PROJECTION_HOURS = 6;
// The pace is what the last this-many hours spent.
export const PACE_HOURS = 24;
// The weeks before need this many with spend for their shape to say anything.
const MIN_PROFILE_WEEKS = 2;
// This period against the weeks before, so far: a busier week stays busier. Backtested on the
// closed weeks of sept.-oct. 2026: ×0,25-×4 erred 38 % at a quarter, half and three quarters of
// the week, ×0,5-×2 45 %, the last day's pace 53 %.
const SCALE = [0.25, 4] as const;
// Under this share of a normal week gone by, the comparison so far is noise.
const MIN_SCALE_SHARE = 0.05;

// The hour of the week, local, Monday 00:00 first: what a normal hour is matched on.
export const slotOf = (ms: number) => {
  const d = new Date(ms);
  return ((d.getDay() + 6) % 7) * 24 + d.getHours();
};

// What one week before added in each hour-of-week slot; null where it is unknown (no reading,
// or a quota already at its cap), so that slot is averaged over the other weeks.
export type WeekSlots = (number | null)[];

// Each of `weeks` weeks from `start`, as what every hour of the week added; only the weeks that
// added something. `h` counts hours from `start`.
export function weeksBySlot(
  start: number,
  weeks: number,
  rows: { h: number; value: number }[],
): number[][] {
  const out = Array.from({ length: weeks }, () => Array(WEEK_HOURS).fill(0) as number[]);
  for (const r of rows) {
    const week = out[Math.floor(r.h / WEEK_HOURS)];
    const slot = slotOf(start + r.h * HOUR);
    if (week) week[slot] = (week[slot] ?? 0) + r.value;
  }
  return out.filter((w) => w.some((v) => v > 0));
}

export type Path = { mid: number[]; low: number[]; high: number[] };

export type Rest = {
  // Where the period ends.
  projected: number;
  // What the same `window` hours of the week added on average in the weeks before.
  normalDay: number | null;
  weeks: number;
  // The running total from the hour after `elapsed` to the end: the average week's, and the
  // lowest and highest week before carried the same way.
  path: Path;
};

// The rest of a period of `hours` from `start` that has spent `spent` in its first `elapsed`
// hours, carried on the average shape of `weeks`, scaled by how this period compares so far.
// null with too few weeks to have a shape.
export function profileRest(o: {
  start: number;
  hours: number;
  elapsed: number;
  spent: number;
  window: number;
  weeks: WeekSlots[];
}): Rest | null {
  const weeks = o.weeks.filter((w) => w.some((v) => (v ?? 0) > 0));
  if (weeks.length < MIN_PROFILE_WEEKS) return null;
  const means = Array.from({ length: WEEK_HOURS }, (_, slot) => {
    const known = weeks
      .map((w) => w[slot])
      .filter((v): v is number => v !== null && v !== undefined);
    return known.length ? known.reduce((n, v) => n + v, 0) / known.length : 0;
  });
  const slotAt = (k: number) => slotOf(o.start + k * HOUR);
  let expected = 0;
  let whole = 0;
  let normalDay = 0;
  for (let k = 0; k < o.hours; k++) {
    const m = means[slotAt(k)] ?? 0;
    whole += m;
    if (k < o.elapsed) expected += m;
    if (k < o.elapsed && k >= o.elapsed - o.window) normalDay += m;
  }
  const scale =
    expected > 0 && expected >= whole * MIN_SCALE_SHARE
      ? Math.min(SCALE[1], Math.max(SCALE[0], o.spent / expected))
      : 1;
  const carry = (add: (slot: number) => number) => {
    let run = o.spent;
    const out: number[] = [];
    for (let k = o.elapsed; k < o.hours; k++) {
      run += add(slotAt(k)) * scale;
      out.push(run);
    }
    return out;
  };
  const mid = carry((slot) => means[slot] ?? 0);
  const each = weeks.map((w) => carry((slot) => w[slot] ?? means[slot] ?? 0));
  const low = mid.map((_, i) => Math.min(...each.map((c) => c[i] ?? 0)));
  const high = mid.map((_, i) => Math.max(...each.map((c) => c[i] ?? 0)));
  return {
    projected: mid.at(-1) ?? o.spent,
    normalDay: o.window > 0 ? normalDay : null,
    weeks: weeks.length,
    path: { mid, low, high },
  };
}

// The rest of the period at a steady `perHour`, from the hour after `elapsed`.
export const paceRest = (spent: number, perHour: number, hours: number, elapsed: number) =>
  Array.from({ length: Math.max(0, hours - elapsed) }, (_, i) => spent + perHour * (i + 1));
