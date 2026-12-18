import { Hono } from "hono";
import { z } from "zod";
import { UiUses, UnusedList, uiOp } from "../../../shared/observe/controls.ts";
import { Cut } from "../../../shared/observe/pain.ts";
import { DATA_DIR } from "../../config-host.ts";
import { traced } from "../../telemetry/span.ts";
import { runWorker } from "../../worker-job.ts";
import { minuteCut } from "./report.ts";
import type { UnusedJob } from "./unused-worker.ts";

// `POST /api/observe/ui`: the web counter reports control uses (pain C5, source b). Each use
// becomes one child span named `ui <id>` with op "ui", so the telemetry processor counts it in
// histo_minute (metric 'op') like any outside call: 100 % of uses, no new table, before
// sampling. Ids come only from the inventory (shared/observe/controls.ts); anything else is a
// 400, so no free text reaches the store. With telemetry off the spans are no-ops.
const WEEK_MS = 7 * 86_400_000;
const WORKER = new URL("./unused-worker.ts", import.meta.url);
const inWorker = (job: UnusedJob): Promise<UnusedList> =>
  runWorker<UnusedJob, { list: UnusedList }>(WORKER, job, {
    timeoutMs: 60_000,
    what: "the unused list read",
  }).then((r) => UnusedList.parse(r.list));
const Query = z.object({ until: Cut.optional() });

// `GET /api/observe/unused` (plan W3): routes and controls least used first, the ones too young
// to judge last, at the same cut and age rule as pain C5 (usage-left.ts), read in a worker.
export const uiCountRoutes = ({
  dataDir = DATA_DIR,
  now = Date.now,
  run = inWorker,
}: {
  dataDir?: string;
  now?: () => number;
  run?: (job: UnusedJob) => Promise<UnusedList>;
} = {}) =>
  new Hono()
    .post("/ui", async (c) => {
      const body = UiUses.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: "bad_request", detail: body.error.issues }, 400);
      for (const id of body.data.ids) await traced(uiOp(id), "ui", {}, async () => {});
      return c.json({ counted: body.data.ids.length });
    })
    .get("/unused", async (c) => {
      const q = Query.safeParse(c.req.query());
      if (!q.success) return c.json({ error: "bad_request", detail: q.error.issues }, 400);
      const at = now();
      const until = q.data.until === undefined ? undefined : minuteCut(Date.parse(q.data.until));
      if (until !== undefined && until > at)
        return c.json({ error: "bad_request", detail: "the cut is in the future" }, 400);
      return c.json(await run({ dataDir, until, spanMs: WEEK_MS, now: at }));
    });
