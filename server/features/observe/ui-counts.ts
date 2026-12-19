import { Hono } from "hono";
import { UiUses, UnusedList, uiOp } from "../../../shared/observe/controls.ts";
import { DATA_DIR } from "../../config-host.ts";
import { traced } from "../../telemetry/span.ts";
import { runWorker } from "../../worker-job.ts";
import { askedCut, WEEK_MS } from "./report.ts";
import type { UnusedJob } from "./worker.ts";

// `POST /api/observe/ui`: the web counter reports control uses (pain C5, source b). Each use
// becomes one child span named `ui <id>` with op "ui", so the telemetry processor counts it in
// histo_minute (metric 'op') like any outside call: 100 % of uses, no new table, before
// sampling. Ids come only from the inventory (shared/observe/controls.ts); anything else is a
// 400, so no free text reaches the store. With telemetry off the spans are no-ops.
const WORKER = new URL("./worker.ts", import.meta.url);
const inWorker = (job: UnusedJob): Promise<UnusedList> =>
  runWorker<UnusedJob, { list: UnusedList }>(WORKER, job, {
    timeoutMs: 60_000,
    what: "the unused list read",
  }).then((r) => UnusedList.parse(r.list));

// `GET /api/observe/unused`: routes and controls least used first, the ones too young to judge
// last, at the same cut and age rule as pain C5 (usage-left.ts), read in the observe worker.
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
      const at = now();
      const cut = askedCut(c.req.query(), at);
      if ("error" in cut) return c.json({ error: "bad_request", detail: cut.error }, 400);
      return c.json(
        await run({ kind: "unused", dataDir, until: cut.until, spanMs: WEEK_MS, now: at }),
      );
    });
