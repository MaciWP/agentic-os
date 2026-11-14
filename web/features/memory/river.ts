import { daysBefore, daysFrom } from "../../../shared/days.ts";
import { dayKey } from "./journal.ts";
import type { DocSummary, SourceId } from "./queries.ts";

// The river's plain logic: the thirteen weeks it and the activity map share, each source's notes
// by day, and the picked range of days.

export const WEEKS = 13;

// The river's rows, in the rail's order: the user's own sources, then each harness's memory.
export const RIVER_ROWS: SourceId[] = [
  "notes",
  "memory",
  "prompts",
  "claude-memory",
  "claude-md",
  "codex",
  "grok",
];

// Thirteen Monday-first weeks as local day keys: from the Monday twelve weeks before this one to
// this week's Sunday. Days after today stay in the list so the weeks line up; nothing falls there.
export function windowDays(now: number): string[] {
  const today = new Date(now);
  const fromMonday = (today.getDay() + 6) % 7;
  return daysFrom(
    daysBefore(today, fromMonday + (WEEKS - 1) * 7),
    daysBefore(today, fromMonday - 6),
  );
}

// One source's notes on one day of the window; `lit` of them match what the page narrows to.
export type Bucket = { i: number; n: number; lit: number };

// Each source's notes by day of the window, by local day key: counting milliseconds from the
// first day would put notes on the wrong day across a DST change. Notes outside the window are
// not counted.
export function riverBuckets(
  docs: DocSummary[],
  days: string[],
  lit: (d: DocSummary) => boolean = () => true,
): Map<SourceId, Bucket[]> {
  const index = new Map(days.map((day, i) => [day, i]));
  const bySource = new Map<SourceId, Map<number, Bucket>>();
  for (const d of docs) {
    const i = index.get(dayKey(d.mtime));
    if (i === undefined) continue;
    const row = bySource.get(d.source) ?? new Map<number, Bucket>();
    bySource.set(d.source, row);
    const b = row.get(i) ?? { i, n: 0, lit: 0 };
    row.set(i, b);
    b.n += 1;
    if (lit(d)) b.lit += 1;
  }
  return new Map([...bySource].map(([s, row]) => [s, [...row.values()].sort((a, b) => a.i - b.i)]));
}

// A range of days, both ends included, as local day keys.
export type Range = { from: string; to: string };

// The range between two days of the window, in either order, never past today.
export function rangeOf(days: string[], a: number, b: number, today: string): Range | null {
  const last = days.findLastIndex((day) => day <= today);
  if (last < 0) return null;
  const clamp = (i: number) => Math.min(last, Math.max(0, i));
  const [lo, hi] = [clamp(Math.min(a, b)), clamp(Math.max(a, b))];
  return { from: days[lo] as string, to: days[hi] as string };
}

// The day under a point of the axis, from its position as a fraction of the axis' width.
export const dayAt = (fraction: number, count: number) =>
  Math.min(count - 1, Math.max(0, Math.floor(fraction * count)));

export const inRange = (d: Pick<DocSummary, "mtime">, r: Range | null) => {
  if (!r) return true;
  const day = dayKey(d.mtime);
  return day >= r.from && day <= r.to;
};
