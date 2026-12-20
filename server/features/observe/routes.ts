import { Hono } from "hono";
import type { PainsReport } from "../../../shared/observe/pain.ts";
import { QuotaView } from "../../../shared/observe/quota.ts";
import { cachedBy } from "../../cache.ts";
import { DATA_DIR } from "../../config-host.ts";
import { runWorker } from "../../worker-job.ts";
import { askedCut, WEEK_MS } from "./report.ts";
import type { PainsJob, QuotaJob } from "./worker.ts";

// `GET /api/observe/pains`: what `aos pains --json` prints, for the /observe page;
// `GET /api/observe/quota`: A1's chart (QuotaView). The reads run
// in a worker (worker.ts), the way the Health page's do; each cut is kept a minute so two
// devices share one pass.
export const PAINS_TTL_MS = 60_000;
// A worker that has not answered by then has hung.
const WORKER_TIMEOUT_MS = 60_000;

const WORKER = new URL("./worker.ts", import.meta.url);
const inWorker = (job: PainsJob): Promise<PainsReport> =>
  runWorker<PainsJob, { report: PainsReport }>(WORKER, job, {
    timeoutMs: WORKER_TIMEOUT_MS,
    what: "the observability read",
  }).then((r) => r.report);
const quotaInWorker = (job: QuotaJob): Promise<QuotaView> =>
  runWorker<QuotaJob, { view: QuotaView }>(WORKER, job, {
    timeoutMs: WORKER_TIMEOUT_MS,
    what: "the quota read",
  }).then((r) => QuotaView.parse(r.view));

export const observeRoutes = ({
  dataDir = DATA_DIR,
  now = Date.now,
  run = inWorker,
  runQuota = quotaInWorker,
}: {
  dataDir?: string;
  now?: () => number;
  run?: (job: PainsJob) => Promise<PainsReport>;
  runQuota?: (job: QuotaJob) => Promise<QuotaView>;
} = {}) => {
  const cuts = cachedBy<PainsReport>({ ttlMs: PAINS_TTL_MS, max: 8, now });
  const quotaCuts = cachedBy<QuotaView>({ ttlMs: PAINS_TTL_MS, max: 8, now });
  return new Hono()
    .get("/pains", async (c) => {
      const at = now();
      const cut = askedCut(c.req.query(), at);
      if ("error" in cut) return c.json({ error: "bad_request", detail: cut.error }, 400);
      const load = () =>
        run({ kind: "pains", dataDir, until: cut.until, spanMs: WEEK_MS, now: at });
      return c.json(await cuts.of(String(cut.until ?? "latest"), load).get());
    })
    .get("/quota", async (c) => {
      const at = now();
      const cut = askedCut(c.req.query(), at);
      if ("error" in cut) return c.json({ error: "bad_request", detail: cut.error }, 400);
      const load = () => runQuota({ kind: "quota", dataDir, until: cut.until, now: at });
      return c.json(await quotaCuts.of(String(cut.until ?? "latest"), load).get());
    });
};
