import { MIGRATIONS_DIR, openDb } from "../../db.ts";
import { errorMessage } from "../../error-message.ts";
import { failed, traced } from "../../telemetry/span.ts";
import { collectSpans, replaySpans, type WorkerSpan } from "../../telemetry/worker-spans.ts";
import { runWorker } from "../../worker-job.ts";
import { grokUsageCli } from "./grok.ts";
import { type IngestRun, UsageIngest } from "./ingest.ts";

// The usage ingest in a worker of its own (plan 010, D3): its file reads and SQLite writes held
// the server's thread for minutes (C1: slow ingests stalled 36 of their 43 minutes in the week to
// 2026-12-05). The worker opens its own connection to the same file; the server keeps the
// `usage.ingest` span and gets the worker's phase spans back as its children.
// A worker per run, not one kept: between runs it holds no memory on a Mac that is short of it.
// Measured 2026-12-06 on a copy of the live database, the server's thread writing every 100 ms:
// a forced re-read of 864 MB took 8.3 s with the loop held 5 ms at most.

type IngestJob = { path: string; home: string; grokBin: string };
type IngestReply = { run: IngestRun; phases: WorkerSpan[] };

// A full first run reached 635 s in the week to 2026-12-05; past this the worker is hung.
const INGEST_TIMEOUT_MS = 15 * 60_000;

export class WorkerIngest {
  private running: Promise<IngestRun> | undefined;
  last: IngestRun | undefined;
  failed: { at: string; message: string } | undefined;

  constructor(private readonly job: IngestJob) {}

  // One run at a time; a caller during one gets that run (as UsageIngest.run).
  run(): Promise<IngestRun> {
    this.running ??= traced("usage.ingest", "usage", {}, async (span) => {
      const { run, phases } = await runWorker<IngestJob, IngestReply>(
        new URL(import.meta.url),
        this.job,
        { timeoutMs: INGEST_TIMEOUT_MS, what: "usage ingest" },
      );
      replaySpans(phases, "usage");
      span.setAttributes({
        "usage.files": run.files,
        "usage.read": run.read,
        "usage.bytes": run.bytes,
      });
      if (run.errors.length) failed(span, `${run.errors.length} unreadable: ${run.errors[0]}`);
      this.last = run;
      return run;
    })
      .then(
        (run) => {
          this.failed = undefined;
          return run;
        },
        (err) => {
          this.failed = { at: new Date().toISOString(), message: errorMessage(err) };
          throw err;
        },
      )
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }
}

// The worker: its phase spans kept to send back, then one run.
if (!Bun.isMainThread) {
  // The phases only: a `grok usage` command's span would come back with no parent phase.
  const phases = collectSpans((name) => name.startsWith("usage.") && name !== "usage.ingest");
  self.onmessage = async ({ data }: MessageEvent<IngestJob>) => {
    try {
      // A worker loads the code on disk at each run, which may be newer than the server's: a
      // schema this server has not migrated to is refused here, before any write.
      const db = openDb(data.path, MIGRATIONS_DIR, "check");
      try {
        const grokUsage = grokUsageCli(data.grokBin);
        const run = await new UsageIngest({ db, home: data.home, grokUsage }).run();
        postMessage({ run, phases } satisfies IngestReply);
      } finally {
        db.close();
      }
    } catch (err) {
      postMessage({ error: errorMessage(err) });
    }
  };
}
