import { z } from "zod";

// One pain of the observability register, as `bin/aos pains` prints it and /observe draws it.
// Every area (server/features/observe/<area>.ts) returns these, so the agent's reader and the
// owner's page read one object. Names, times and counters only, never text (ADR 0008).

// `historical`: computed only from rows stamped at or before `at`, so two runs with the same
// cut agree. `live`: read now (memory, live sessions, orphaned reservations), stamped `at`.
export const PainKind = z.enum(["historical", "live"]);
export type PainKind = z.infer<typeof PainKind>;

export const PainVerdict = z.enum(["ok", "watch", "bad", "unknown"]);
export type PainVerdict = z.infer<typeof PainVerdict>;

// Register ids: A1…A5, B1…B9, C1…C4, and D1… for the rows the crew adds; a letter tells two
// measures of one pain apart (A2a, A2b). Unique within a report: the page keys blocks by it.
export const PainId = z.string().regex(/^[A-D]\d{1,2}[a-z]?$/);

const iso = z.iso.datetime();

// A cut as a reader types it (`--until`, `?until=`): an ISO time with its offset, never a
// local time read in whatever zone the reader runs.
export const Cut = z.iso.datetime({ offset: true });

// The agents a figure covers. A Claude-only figure says so on the page and in `aos pains --wide`
// and `--json`.
export const Harness = z.enum(["claude", "codex", "grok"]);
export type Harness = z.infer<typeof Harness>;

// The same measure for one project: the repository (or env, or worktree) the session ran in, as
// /usage names it. Project names stay local: never in git, never sent out.
const ProjectPoint = z.object({
  project: z.string().min(1),
  value: z.number().nullable(),
  previous: z.number().nullable(),
  // The project's own verdict, when the source judges it; `aos pains --project` shows
  // "unknown" otherwise, never the verdict of all projects.
  verdict: z.enum(["ok", "watch", "bad", "unknown"]).optional(),
});

const WeekPoint = z.object({
  // Start of the week, on the same edges as the usage chart (server/features/usage/period.ts).
  weekStart: iso,
  // null: no data that week, never zero.
  value: z.number().nullable(),
});

export const PainReading = z.object({
  id: PainId,
  title: z.string().min(1),
  kind: PainKind,
  // historical: the cut (`--until`); live: when it was read.
  at: iso,
  // Start of the window the figure covers; null for a live snapshot.
  since: iso.nullable(),
  // null: no data in the window, never zero.
  value: z.number().nullable(),
  // How to print `value`: "%", "s", "count", "MB", "MB/h", "tokens".
  unit: z.string().min(1),
  // The same measure over the window before, for the change; null when there is none.
  previous: z.number().nullable(),
  // Why `previous` cannot be compared, when the window before covers less than this one
  // (logging started inside it, fewer sessions, a rollup): the reader prints the reason, never a
  // change. With `value` null it says why there is no figure yet: since when the measure counts
  // and when its first figure is due ("counting since <ISO>; first figure due <ISO>").
  notComparable: z.string().min(1).optional(),
  // When `previous` was read, if not over the window before: a live figure compared with its
  // daily snapshot of a week before (server/features/observe/snapshots.ts). The reader names
  // this time instead of the window.
  previousAt: iso.optional(),
  better: z.enum(["lower", "higher"]),
  // Oldest first, the current week last. Empty for a measure with no history yet.
  series: z.array(WeekPoint),
  verdict: PainVerdict,
  // What to do on seeing it, one line.
  action: z.string().min(1),
  // What the figure covers and what it misses: sessions, gaps, and why it cannot be split by
  // project when `byProject` is null.
  coverage: z.string().min(1),
  harnesses: z.array(Harness).min(1),
  // Per project, largest first; null when the source carries no working directory. The
  // project figures of a count add up to `value`.
  byProject: z.array(ProjectPoint).nullable(),
});
export type PainReading = z.infer<typeof PainReading>;

// Ordered worst first, the order `aos pains` prints and the page reads.
export const VERDICT_ORDER: PainVerdict[] = ["bad", "watch", "unknown", "ok"];

// How much worse a figure got against the window before, as a share of where it was: 1 means it
// doubled the wrong way. 0 when it improved, held or has nothing to compare (a live reading
// with no history is not "new", it is unmeasured before).
export function worsening(r: PainReading): number {
  if (r.value === null || r.previous === null || r.notComparable) return 0;
  const d = (r.value - r.previous) * (r.better === "lower" ? 1 : -1);
  if (d <= 0) return 0;
  return r.previous === 0 ? Number.POSITIVE_INFINITY : d / Math.abs(r.previous);
}

// Worst verdict first; within a verdict, what got worse the most; then register order (A2
// before A10). The first line is the one a reader acts on.
export const byWorst = (x: PainReading, y: PainReading) =>
  VERDICT_ORDER.indexOf(x.verdict) - VERDICT_ORDER.indexOf(y.verdict) ||
  worsening(y) - worsening(x) ||
  x.id.localeCompare(y.id, undefined, { numeric: true });

// Every reading of one cut, as `aos pains --json` prints it and GET /api/observe/pains serves it.
const count = z.number().int().nonnegative();

export const PainsReport = z.object({
  since: iso,
  until: iso,
  now: iso,
  // What the cut can see. A rerun with the same `until` agrees with this one only while the
  // cursor is the same: it moves on a late backfill, a prune or a rollup, never on work done
  // after the cut.
  cursor: z.object({
    usageToUntil: z.object({ rows: count, lastRowid: z.number().int().nullable() }),
    // null: telemetry is off.
    telemetryToUntil: z
      .object({ rows: count, oldestMinute: z.number().int().nullable() })
      .nullable(),
  }),
  lastIngest: iso.nullable(),
  // The span backfill's own cursor (data/agent-spans-backfill.json) as it stood; null before
  // the first backfill. Two runs agree only while it is the same too.
  backfill: z.record(z.string(), z.unknown()).nullable(),
  historical: z.array(PainReading),
  live: z.array(PainReading),
  // Read cost of each area source, in ms, in the sources' order.
  costMs: z.array(z.number().nonnegative()),
});
export type PainsReport = z.infer<typeof PainsReport>;
