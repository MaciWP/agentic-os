import type { PainsReport } from "../../../shared/observe/pain.ts";
import type { QuotaView } from "../../../shared/observe/quota.ts";
import { closeObserveDbs, openObserveDbs } from "./dbs.ts";
import { quotaView } from "./quota.ts";
import { defaultCut, painsReport } from "./report.ts";

// The /observe figures, read in a worker of their own: the measures are synchronous SQLite work
// over weeks of transcripts, which on the server's thread would hold up every request and
// terminal for that long (the plan's V9: /api/usage/weeks took 7.7 s there).

export type PainsJob = {
  kind: "pains";
  dataDir: string;
  until?: number;
  spanMs: number;
  now: number;
};
// A1's chart: the quota week at the cut.
export type QuotaJob = { kind: "quota"; dataDir: string; until?: number; now: number };
export type PainsReply = { report: PainsReport } | { view: QuotaView } | { error: string };

declare const self: Worker;

if (!Bun.isMainThread)
  self.onmessage = async ({ data }: MessageEvent<PainsJob | QuotaJob>) => {
    let reply: PainsReply;
    try {
      // Connections of its own: the server's belong to the other thread.
      const dbs = openObserveDbs(data.dataDir);
      try {
        reply =
          data.kind === "quota"
            ? {
                view: quotaView(dbs.app, data.until ?? defaultCut(dbs, data.now), dbs.placeProject),
              }
            : { report: await painsReport(data, dbs, data.now) };
      } finally {
        closeObserveDbs(dbs);
      }
    } catch (err) {
      reply = { error: err instanceof Error ? err.message : String(err) };
    }
    self.postMessage(reply);
  };
