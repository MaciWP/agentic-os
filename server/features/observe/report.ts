import { z } from "zod";
import { byWorst, Cut, PainReading, type PainsReport } from "../../../shared/observe/pain.ts";
import { lastCall } from "./context.ts";
import type { ObserveDbs, PainSource } from "./dbs.ts";
import { withWeekBefore, writeDaily } from "./snapshots.ts";
import { PAIN_SOURCES } from "./sources.ts";

// One cut of the register: what `aos pains` prints and the /observe worker serves.

const MINUTE_MS = 60_000;

// What the cut can see, in both databases: rows at or before it. Stamps compare as text: every
// Claude and Codex `at` is `…sss Z`; Grok's 51 `…ssssss+00:00` rows sort right except within
// the cut's own second.
export function cursorAt(dbs: ObserveDbs, until: number): PainsReport["cursor"] {
  const usage = dbs.app
    .query<{ rows: number; lastRowid: number | null }, [string]>(
      "SELECT count(*) AS rows, max(rowid) AS lastRowid FROM agent_usage WHERE at <= ?",
    )
    .get(new Date(until).toISOString());
  const telemetry = dbs.telemetry
    ?.query<{ rows: number; oldestMinute: number | null }, [number]>(
      "SELECT count(*) AS rows, min(minute) AS oldestMinute FROM histo_minute WHERE minute <= ?",
    )
    .get(Math.floor(until / MINUTE_MS));
  return {
    usageToUntil: usage ?? { rows: 0, lastRowid: null },
    telemetryToUntil: telemetry ?? null,
  };
}

// The cut a reading takes when none is asked: now, or the last ingest when it lags, so a
// window still filling is never read.
export function defaultCut(dbs: ObserveDbs, now: number): number {
  return Math.min(now, lastCall(dbs) ?? now);
}

// An asked cut, to the minute: the page and `aos pains` then stamp the same cut, and
// near-identical cuts share one read.
export const minuteCut = (ms: number) => Math.floor(ms / 60_000) * 60_000;

// The window the /observe routes read: a week up to the cut.
export const WEEK_MS = 7 * 86_400_000;

// A route's asked cut (`?until=`), to the minute; none is the default cut, a future one is
// refused.
const Query = z.object({ until: Cut.optional() });
export function askedCut(
  query: Record<string, string>,
  at: number,
): { until: number | undefined } | { error: string } {
  const q = Query.safeParse(query);
  if (!q.success) return { error: q.error.issues.map((i) => i.message).join("; ") };
  const until = q.data.until === undefined ? undefined : minuteCut(Date.parse(q.data.until));
  if (until !== undefined && until > at) return { error: "the cut is in the future" };
  return { until };
}

// `until` (epoch ms) defaults to the last completed ingest, never later than `now`: a later cut
// would read a window still filling. `spanMs` is how far back the window reaches.
export async function painsReport(
  { until: asked, spanMs }: { until?: number; spanMs: number },
  dbs: ObserveDbs,
  now: number,
  sources: PainSource[] = PAIN_SOURCES,
): Promise<PainsReport> {
  const lastAt = lastCall(dbs);
  const last = lastAt === null ? null : new Date(lastAt).toISOString();
  // A later cut would read a window still filling.
  if (asked !== undefined && asked > now) throw new Error("the cut is in the future");
  const until = asked ?? defaultCut(dbs, now);
  const since = until - spanMs;
  const cut = new Date(until).toISOString();
  const readings: PainReading[] = [];
  const costMs: number[] = [];
  for (const source of sources) {
    const t = performance.now();
    const got = PainReading.array().parse(await source(dbs, { since, until, now }));
    // A historical figure is of this cut, or it says why it is not comparable (one measured
    // once at an earlier cut); never one from after the cut. Its window may start elsewhere (a quota week starts at its reset),
    // never after the cut.
    const off = got.find(
      (r) =>
        r.kind === "historical" &&
        ((r.since !== null && Date.parse(r.since) > until) ||
          Date.parse(r.at) > until ||
          (Date.parse(r.at) !== until && !r.notComparable)),
    );
    if (off) throw new Error(`${off.id} is stamped ${off.since} → ${off.at}, not cut ${cut}`);
    readings.push(...got);
    costMs.push(Math.round(performance.now() - t));
  }
  // The page keys a block by its id, and a reader acts on one line per id.
  const seen = new Set<string>();
  for (const r of readings) {
    if (seen.has(r.id)) throw new Error(`two readings share id ${r.id}`);
    seen.add(r.id);
  }
  readings.sort(byWorst);
  let live = readings.filter((r) => r.kind === "live");
  if (dbs.dataDir) {
    live = withWeekBefore(dbs.dataDir, live, now).sort(byWorst);
    writeDaily(dbs.dataDir, live, now);
  }
  return {
    since: new Date(since).toISOString(),
    until: new Date(until).toISOString(),
    now: new Date(now).toISOString(),
    cursor: cursorAt(dbs, until),
    lastIngest: last,
    backfill: dbs.backfill ?? null,
    historical: readings.filter((r) => r.kind === "historical"),
    live,
    costMs,
  };
}
