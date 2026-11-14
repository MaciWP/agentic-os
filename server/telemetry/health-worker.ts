import type { Database } from "bun:sqlite";
import type { z } from "zod";
import {
  HEALTH_WINDOWS,
  type HealthSince,
  type TelemetryHealth,
} from "../../shared/telemetry-health.ts";
import { health } from "./health.ts";
import {
  BUDGET_BYTES,
  LONG_POLL_OPS,
  LONG_POLLS,
  openTelemetry,
  series,
  slowest,
} from "./store.ts";

// The Health page's figures, read in a worker of their own: the reads are synchronous SQLite
// work (most of a second at 7 days), which on the server's thread would hold up every request,
// terminal and stream for that long.

// Typed against the schema's input, so a field `health()` grows has to be given a place in it.
export type HealthPayload = Extract<z.input<typeof TelemetryHealth>, { on: true }>;
export type HealthJob = { path: string; since: HealthSince; now: number };
export type HealthReply = { payload: HealthPayload } | { error: string };

// The baseline the p95 and the error groups are compared with, as in the CLI.
const VS_MS = 7 * 86_400_000;
const SLOWEST_ROWS = 10;

// "Slowest calls" lists calls: not the process gauges, and not the long polls, whose p95 is the
// wait they asked for and would top the list for nothing.
const isCall = ({ metric, key }: { metric: string; key: string }) =>
  metric === "route"
    ? !LONG_POLLS.has(key)
    : metric === "op"
      ? !LONG_POLL_OPS.has(key)
      : metric !== "process";

export function healthPayload(db: Database, { path, since, now }: HealthJob): HealthPayload {
  const { sinceMs, stepMin } = HEALTH_WINDOWS[since];
  const verdict = health(db, path, now, sinceMs, VS_MS);
  const steps = series(db, now - sinceMs, now, stepMin);
  const last = steps.at(-1);
  // The server answering this ran in the last step, even before its event-loop reading of it is
  // written. ponytail: a server down for that whole step and started under a minute ago reads
  // as idle, not stopped; check the `start` gauge's minute if that is ever seen.
  if (last && last.requests === null) Object.assign(last, { requests: 0, errors: 0 });
  return {
    on: true,
    since,
    ...verdict,
    space: { ...verdict.space, budget: BUDGET_BYTES },
    slowest: slowest(db, now - sinceMs, SLOWEST_ROWS, "p95", isCall),
    series: steps,
    stepMin,
  };
}

declare const self: Worker;

if (!Bun.isMainThread)
  self.onmessage = ({ data }: MessageEvent<HealthJob>) => {
    let reply: HealthReply;
    let db: Database | undefined;
    try {
      // A reader of its own: the server's connection belongs to the other thread.
      db = openTelemetry(data.path, true);
      reply = { payload: healthPayload(db, data) };
    } catch (err) {
      reply = { error: err instanceof Error ? err.message : String(err) };
    } finally {
      db?.close();
    }
    self.postMessage(reply);
  };
