import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import type { PainReading } from "../../../shared/observe/pain.ts";
import { type Config, loadConfig } from "../../config.ts";
import { readJson } from "../../json-file.ts";
import { openTelemetry, telemetryPath } from "../../telemetry/store.ts";
import { CrewStore } from "../crews/store.ts";
import { BACKFILL_FILE } from "../usage/ingest.ts";
import { JudgeStore } from "../usage/judge.ts";
import { gitRoot, placeOf } from "../usage/place-of.ts";

// What every observability measure reads: the two databases, opened read-only so a measure can
// never write to them, and the window it covers. `bin/aos pains` opens them itself (the server may be
// down); the /observe worker opens its own pair (a connection belongs to one thread).

export type ObserveDbs = {
  app: Database;
  // null: telemetry is off or its file was never written.
  telemetry: Database | null;
  // The project of a working directory, as /usage names it (placeOf's location). Join rows on
  // `placeProject` when they carry agent_places' id.
  projectOf: (cwd: string, branch?: string) => string;
  placeProject: Map<number, string>;
  // The stores observe reads through, over `app`'s read-only connection: built once per open,
  // sharing nothing with the server's.
  crews: CrewStore;
  judges: JudgeStore;
  // data/agent-spans-backfill.json, read once at open; null before the first backfill.
  backfill?: Record<string, unknown> | null;
  // The data folder, for the daily snapshot of live readings (snapshots.ts) and the inventory
  // entry dates usage-left.ts writes (observe-inventory.json); absent in tests that build the
  // connections by hand.
  dataDir?: string;
};

// Epoch ms. `until` is the cut of historical measures; `now` stamps live ones.
export type PainWindow = { since: number; until: number; now: number };

// The series every historical pain reads: the window, the one before it and older blocks, each
// as long as the window and ending at the cut, oldest first.
// ponytail: trailing blocks, not the usage chart's quota weeks; switch when PainWindow carries
// the shared week edges (quotaWeeks of quota.ts).
export type Cut = { from: number; to: number };
const WEEKS = 5;
export function blocks(w: PainWindow, n = WEEKS): Cut[] {
  const span = w.until - w.since;
  return Array.from({ length: n }, (_, i) => {
    const to = w.until - (n - 1 - i) * span;
    return { from: to - span, to };
  });
}
export const inCut = (at: number, c: Cut) => at > c.from && at <= c.to;
// A cut's rows of histo_minute, as [from, to) for `minute >= ? AND minute < ?`: a row's minute
// starts at or after `from` and ends by `to`.
export const minutes = (c: Cut): [number, number] => [
  Math.ceil(c.from / 60_000),
  Math.floor(c.to / 60_000),
];

// Each area file exports one of these. It may read files beside the databases (router and Log
// Pose logs, memory notes), read-only and cut at `window.until` like the rows; usage-left.ts
// alone also writes one, observe-inventory.json, to freeze inventory entry dates.
export type PainSource = (
  dbs: ObserveDbs,
  window: PainWindow,
) => PainReading[] | Promise<PainReading[]>;

// Without a config (a fresh data folder), a project is its checkout's folder name.
export function projectNamer(config: Config | null) {
  return (cwd: string, branch = "") =>
    config ? placeOf(config, cwd, branch).location : basename(gitRoot(cwd)) || cwd;
}

export function openObserveDbs(dataDir: string): ObserveDbs {
  const appPath = join(dataDir, "agentic-os.db");
  if (!existsSync(appPath)) throw new Error(`${appPath} does not exist`);
  const configPath = join(dataDir, "config.json");
  const projectOf = projectNamer(existsSync(configPath) ? loadConfig(configPath) : null);
  const app = new Database(appPath, { readonly: true, strict: true });
  app.exec("PRAGMA busy_timeout = 1000;");
  const tPath = telemetryPath(dataDir, "server");
  return observeDbs({
    app,
    telemetry: existsSync(tPath) ? openTelemetry(tPath, true) : null,
    projectOf,
    placeProject: placesOf(app, projectOf),
    backfill: backfillOf(join(dataDir, BACKFILL_FILE)),
    dataDir,
  });
}

// The connections and their stores; tests build theirs through this too.
export const observeDbs = (parts: Omit<ObserveDbs, "crews" | "judges">): ObserveDbs => ({
  ...parts,
  crews: new CrewStore(parts.app),
  judges: new JudgeStore(parts.app),
});

function backfillOf(path: string): Record<string, unknown> | null {
  try {
    return readJson(path, z.record(z.string(), z.unknown()));
  } catch (err) {
    throw new Error(`${path} is not a backfill cursor: ${(err as Error).message}`);
  }
}

function placesOf(app: Database, projectOf: ObserveDbs["projectOf"]) {
  const table = app
    .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_places'")
    .get();
  const rows = table
    ? app
        .query<{ id: number; cwd: string; branch: string }, []>(
          "SELECT id, cwd, branch FROM agent_places",
        )
        .all()
    : [];
  return new Map(rows.map((r) => [r.id, projectOf(r.cwd, r.branch)]));
}

export function closeObserveDbs(dbs: ObserveDbs) {
  dbs.app.close();
  dbs.telemetry?.close();
}
