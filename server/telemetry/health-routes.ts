import { Hono } from "hono";
import { z } from "zod";
import {
  HEALTH_WINDOWS,
  HealthSince,
  type TelemetryHealth,
} from "../../shared/telemetry-health.ts";
import { cachedBy } from "../cache.ts";
import { runWorker } from "../worker-job.ts";
import type { HealthJob, HealthPayload } from "./health-worker.ts";
import { activeTelemetry, type Telemetry } from "./index.ts";

// `GET /api/telemetry/health`: what `aos trace health` prints, for the Health page. The reads
// run in a worker (health-worker.ts); each window is kept a minute, the page's poll, so two
// devices or a switch between windows share one pass.
export const HEALTH_TTL_MS = 60_000;
const WORKER_TIMEOUT_MS = 30_000;

const Query = z.object({ since: HealthSince.default("24h") });

const inWorker = (job: HealthJob): Promise<HealthPayload> =>
  runWorker<HealthJob, { payload: HealthPayload }>(
    new URL("./health-worker.ts", import.meta.url),
    job,
    { timeoutMs: WORKER_TIMEOUT_MS, what: "the health read" },
  ).then((r) => r.payload);

export const healthRoutes = ({
  source = activeTelemetry,
  now = Date.now,
  run = inWorker,
}: {
  source?: () => Telemetry | null;
  now?: () => number;
  run?: (job: HealthJob) => Promise<HealthPayload>;
} = {}) => {
  const windows = cachedBy<HealthPayload>({
    ttlMs: HEALTH_TTL_MS,
    max: Object.keys(HEALTH_WINDOWS).length,
    now,
  });
  return new Hono().get("/health", async (c) => {
    const query = Query.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "bad_request", detail: query.error.issues }, 400);
    // Nothing is cached while off: a server that starts telemetry answers at once.
    if (!source()) {
      if (process.env.TELEMETRY === "off") return c.json({ on: false } satisfies TelemetryHealth);
      // On but not running: the trace file did not open, a failure and not a choice.
      return c.json(
        {
          error: "telemetry_unavailable",
          detail: "The trace file did not open when the server started; the server log says why.",
        },
        503,
      );
    }
    const { since } = query.data;
    const load = async () => {
      // Resolved when the load runs, so a cached window never holds a closed file.
      const t = source();
      if (!t) throw new Error("telemetry stopped");
      // The spans a reader cannot see yet are still in memory.
      t.flush();
      return run({ path: t.path, since, now: now() });
    };
    return c.json(await windows.of(since, load).get());
  });
};
