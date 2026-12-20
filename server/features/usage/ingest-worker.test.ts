import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../db.ts";
import { WorkerIngest } from "./ingest-worker.ts";

const dir = mkdtempSync(join(tmpdir(), "aos-ingest-worker-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("the worker ingests into the server's database file and answers with the run", async () => {
  const home = join(dir, "home");
  const project = join(home, ".claude", "projects", "-w");
  mkdirSync(project, { recursive: true });
  const line = JSON.stringify({
    type: "cost-state",
    timestamp: "2026-10-10T08:00:00.000Z",
    totalCostUSD: 2,
    modelUsage: {},
  });
  writeFileSync(join(project, "s-1.jsonl"), `${line}\n`);
  const path = join(dir, "app.db");
  // The server's own connection stays open while the worker writes through another.
  const db = openDb(path);
  const ingest = new WorkerIngest({ path, home, grokBin: "grok" });
  const run = await ingest.run();
  expect(run.errors).toEqual([]);
  expect(run.files).toBe(1);
  expect(ingest.last).toEqual(run);
  const sources = db.query<{ n: number }, []>("SELECT count(*) AS n FROM agent_sources").get();
  expect(sources?.n).toBe(1);
  // One run at a time: a second caller during a run gets that run.
  const [a, b] = await Promise.all([ingest.run(), ingest.run()]);
  expect(b).toBe(a);
  db.close();
});

test("a database the worker cannot open is the caller's error, not a hang", async () => {
  const ingest = new WorkerIngest({ path: join(dir, "none", "x.db"), home: dir, grokBin: "grok" });
  await expect(ingest.run()).rejects.toThrow();
  expect(ingest.failed?.message).toBeTruthy();
  expect(ingest.last).toBeUndefined();
});
