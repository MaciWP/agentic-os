import type { UnusedList } from "../../../shared/observe/controls.ts";
import type { PainsReport } from "../../../shared/observe/pain.ts";
import type { QuotaView } from "../../../shared/observe/quota.ts";
import { closeObserveDbs, openObserveDbs } from "./dbs.ts";
import { quotaView } from "./quota.ts";
import { defaultCut, painsReport } from "./report.ts";
import { unusedList } from "./usage-left.ts";

// The /observe figures, read in a worker of their own: the measures are synchronous SQLite work
// over weeks of transcripts (and the unused list runs git log on the inventory files), which on
// the server's thread would hold up every request and terminal for that long.

export type PainsJob = {
  kind: "pains";
  dataDir: string;
  until?: number;
  spanMs: number;
  now: number;
};
// A1's chart: the quota week at the cut.
export type QuotaJob = { kind: "quota"; dataDir: string; until?: number; now: number };
// The routes and controls least used (GET /api/observe/unused).
export type UnusedJob = {
  kind: "unused";
  dataDir: string;
  until?: number;
  spanMs: number;
  now: number;
};
export type ObserveJob = PainsJob | QuotaJob | UnusedJob;
export type ObserveReply =
  | { report: PainsReport }
  | { view: QuotaView }
  | { list: UnusedList }
  | { error: string };

declare const self: Worker;

if (!Bun.isMainThread)
  self.onmessage = async ({ data }: MessageEvent<ObserveJob>) => {
    let reply: ObserveReply;
    try {
      // Connections of its own: the server's belong to the other thread.
      const dbs = openObserveDbs(data.dataDir);
      try {
        const until = () => data.until ?? defaultCut(dbs, data.now);
        if (data.kind === "pains") reply = { report: await painsReport(data, dbs, data.now) };
        else if (data.kind === "quota")
          reply = { view: quotaView(dbs.app, until(), dbs.placeProject) };
        else {
          const to = until();
          reply = {
            list: await unusedList(dbs, { since: to - data.spanMs, until: to, now: data.now }),
          };
        }
      } finally {
        closeObserveDbs(dbs);
      }
    } catch (err) {
      reply = { error: err instanceof Error ? err.message : String(err) };
    }
    self.postMessage(reply);
  };
