import type { UnusedList } from "../../../shared/observe/controls.ts";
import { closeObserveDbs, openObserveDbs } from "./dbs.ts";
import { defaultCut } from "./report.ts";
import { unusedList } from "./usage-left.ts";

// The W3 list (GET /api/observe/unused), read off the server's thread like the pains
// (worker.ts): it sums weeks of telemetry rows and runs git log on the inventory files.

export type UnusedJob = { dataDir: string; until?: number; spanMs: number; now: number };
export type UnusedReply = { list: UnusedList } | { error: string };

declare const self: Worker;

if (!Bun.isMainThread)
  self.onmessage = async ({ data }: MessageEvent<UnusedJob>) => {
    let reply: UnusedReply;
    try {
      const dbs = openObserveDbs(data.dataDir);
      try {
        const until = data.until ?? defaultCut(dbs, data.now);
        reply = {
          list: await unusedList(dbs, { since: until - data.spanMs, until, now: data.now }),
        };
      } finally {
        closeObserveDbs(dbs);
      }
    } catch (err) {
      reply = { error: err instanceof Error ? err.message : String(err) };
    }
    self.postMessage(reply);
  };
