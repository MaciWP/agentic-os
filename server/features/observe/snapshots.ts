import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { PainId, type PainReading } from "../../../shared/observe/pain.ts";
import { readJson, writeJson } from "../../json-file.ts";
import { log } from "../../log.ts";

// History for `live` readings, which are read now and keep no rows of their own: the first
// report of each UTC day writes their figures to data/observe-snapshots/<day>.json, and a later
// report compares each live reading with the snapshot of about a week before. Figures, times
// and coverage only (ADR 0008). One file a day, a few KB: no table, nothing in telemetry.db.

const DIR = "observe-snapshots";
const DAY_MS = 86_400_000;
// A week before first; a day either side when no report ran that day.
const DAYS_BACK = [7, 6, 8];
const iso = z.iso.datetime();
const snapLog = log("observe-snapshots");

const Snapshot = z.object({
  at: iso,
  readings: z.array(
    z.object({ id: PainId, value: z.number().nullable(), at: iso, coverage: z.string() }),
  ),
});

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const pathOf = (dataDir: string, day: string) => join(dataDir, DIR, `${day}.json`);

// Writes today's snapshot unless one exists. A failed write (a report from the CLI and one from
// the page racing on the first run of a day) costs only that day's history: logged, never a
// failed report.
export function writeDaily(dataDir: string, live: PainReading[], now: number): void {
  const path = pathOf(dataDir, dayOf(now));
  if (!live.length) return;
  try {
    if (readJson(path, Snapshot)) return;
  } catch {
    // A broken file of today is rewritten.
  }
  try {
    mkdirSync(join(dataDir, DIR), { recursive: true });
    writeJson(path, {
      at: new Date(now).toISOString(),
      readings: live.map(({ id, value, at, coverage }) => ({ id, value, at, coverage })),
    } satisfies z.infer<typeof Snapshot>);
  } catch (error) {
    snapLog.warn("not written", { path, error });
  }
}

// Each live reading with no `previous` takes the figure it had in the snapshot of seven days
// before (six or eight when that day has none), with `previousAt`; no snapshot leaves it as it
// was. A bad file is an error with its path, never a silent "no history".
export function withWeekBefore(dataDir: string, live: PainReading[], now: number): PainReading[] {
  for (const back of DAYS_BACK) {
    const path = pathOf(dataDir, dayOf(now - back * DAY_MS));
    let snap: z.infer<typeof Snapshot> | null;
    try {
      snap = readJson(path, Snapshot);
    } catch (err) {
      throw new Error(`${path} is not a snapshot: ${(err as Error).message}`);
    }
    if (!snap) continue;
    const then = new Map(snap.readings.map((r) => [r.id, r]));
    return live.map((r) => {
      const old = then.get(r.id);
      if (r.previous !== null || !old || old.value === null) return r;
      return { ...r, previous: old.value, previousAt: old.at };
    });
  }
  return live;
}
