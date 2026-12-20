import { expect, test } from "bun:test";
import type { Ingest, IngestRun } from "./ingest.ts";
import { ensureFresh } from "./routes.ts";

const OLD: IngestRun = {
  startedAt: "2026-01-01T00:00:00Z",
  ms: 1,
  files: 0,
  read: 0,
  bytes: 0,
  errors: [],
};
const recent = (): IngestRun => ({ ...OLD, startedAt: new Date().toISOString() });

// A run the test ends by hand, so no assertion depends on how fast the machine is.
function held(over: Partial<Ingest> = {}) {
  const gate = Promise.withResolvers<IngestRun>();
  let runs = 0;
  const ingest: Ingest = {
    run: () => {
      runs++;
      return gate.promise;
    },
    last: OLD,
    ...over,
  };
  return { ingest, gate, runs: () => runs };
}

test("a page waits a moment for a long read, then shows what is stored while it carries on", async () => {
  const { ingest, gate, runs } = held();
  await ensureFresh(ingest, 60_000, 5);
  expect(runs()).toBe(1);
  // It ended after the page was served, and badly: nobody is left to catch it but the helper.
  gate.reject(new Error("worker gone"));
  await Bun.sleep(5);
});

test("a read that ends within the wait is waited for, and a recent one starts none", async () => {
  const quick = held();
  const page = ensureFresh(quick.ingest, 60_000, 60_000);
  quick.gate.resolve(OLD);
  await page;
  const none = held({ last: recent() });
  await ensureFresh(none.ingest, 60_000, 5);
  expect(none.runs()).toBe(0);
});

test("nothing read yet: the page waits for the whole first read unless the database has one", async () => {
  const first = held({ last: undefined });
  let served = false;
  const page = ensureFresh(first.ingest, 60_000, 5).then(() => {
    served = true;
  });
  await Bun.sleep(20);
  expect(served).toBe(false);
  first.gate.resolve(OLD);
  await page;
  // After a restart the earlier server's rows are there: no wait for the whole run.
  const restarted = held({ last: undefined });
  await ensureFresh(restarted.ingest, 60_000, 5, () => true);
  expect(restarted.runs()).toBe(1);
  restarted.gate.resolve(OLD);
  const failing = held({ last: undefined });
  failing.gate.reject(new Error("no database"));
  await expect(ensureFresh(failing.ingest, 60_000, 5)).rejects.toThrow("no database");
});

test("one failed run is quiet; runs that keep failing past the last good read are the page's error", async () => {
  const failed = { at: new Date().toISOString(), message: "schema is behind" };
  const once = held({
    last: { ...OLD, startedAt: new Date(Date.now() - 120_000).toISOString() },
    failed,
  });
  once.gate.reject(new Error("schema is behind"));
  await ensureFresh(once.ingest, 60_000, 50);
  const stuck = held({ failed });
  stuck.gate.reject(new Error("schema is behind"));
  await expect(ensureFresh(stuck.ingest, 60_000, 50)).rejects.toThrow(
    "keeps failing: schema is behind",
  );
});
