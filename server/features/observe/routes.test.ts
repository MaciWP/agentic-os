import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PainsReport } from "../../../shared/observe/pain.ts";
import { QuotaView } from "../../../shared/observe/quota.ts";
import { openDb } from "../../db.ts";
import { quotaView } from "./quota.ts";
import { observeRoutes } from "./routes.ts";
import type { PainsJob, QuotaJob } from "./worker.ts";

const NOW = Date.parse("2026-12-05T16:00:00.000Z");
const dir = mkdtempSync(join(tmpdir(), "observe-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const empty = (until: number): PainsReport => ({
  since: new Date(until - 7 * 86_400_000).toISOString(),
  until: new Date(until).toISOString(),
  now: new Date(NOW).toISOString(),
  cursor: { usageToUntil: { rows: 0, lastRowid: null }, telemetryToUntil: null },
  lastIngest: null,
  backfill: null,
  historical: [],
  live: [],
  costMs: [],
});

test("a bad cut is refused before any read", async () => {
  const jobs: PainsJob[] = [];
  const run = async (j: PainsJob) => {
    jobs.push(j);
    return empty(NOW);
  };
  const app = observeRoutes({ now: () => NOW, run });
  expect((await app.request("/pains?until=yesterday")).status).toBe(400);
  expect((await app.request("/pains?until=2026-12-06T00:00:00Z")).status).toBe(400);
  expect(jobs).toEqual([]);
});

test("each cut is read once a minute, and the cut reaches the worker", async () => {
  const jobs: PainsJob[] = [];
  const app = observeRoutes({
    dataDir: dir,
    now: () => NOW,
    run: async (j) => {
      jobs.push(j);
      return empty(j.until ?? NOW);
    },
  });
  await app.request("/pains");
  await app.request("/pains");
  const cut = await app.request("/pains?until=2026-12-05T15:00:42Z");
  expect(PainsReport.parse(await cut.json()).until).toBe("2026-12-05T15:00:00.000Z");
  // Cut to the minute: 15:00:42 and 15:00:10 share one read.
  await app.request("/pains?until=2026-12-05T15:00:10Z");
  expect(jobs.map((j) => j.until)).toEqual([undefined, Date.parse("2026-12-05T15:00:00Z")]);
  expect(jobs[0]).toMatchObject({ kind: "pains", dataDir: dir, spanMs: 7 * 86_400_000, now: NOW });
});

test("the real worker reads the databases read-only and answers the contract", async () => {
  // The real schema: the registry's sources read their own tables.
  const db = openDb(join(dir, "agentic-os.db"));
  db.exec(
    "INSERT INTO agent_places (id, cwd) VALUES (1, '/r'); INSERT INTO agent_usage (harness, id, session_id, place_id, model, at, input, cache_read, cache_write, cache_write_1h, output) VALUES ('claude', 'c1', 's1', 1, 'm', '2026-12-05T15:30:00.000Z', 1, 0, 0, 0, 1)",
  );
  db.close();
  const res = await observeRoutes({ dataDir: dir, now: () => NOW }).request("/pains");
  expect(res.status).toBe(200);
  const report = PainsReport.parse(await res.json());
  expect(report).toMatchObject({
    until: "2026-12-05T15:30:00.000Z",
    lastIngest: "2026-12-05T15:30:00.000Z",
    cursor: { usageToUntil: { rows: 1, lastRowid: 1 }, telemetryToUntil: null },
  });
  // The registry is wired: A1 reads even with no quota sample yet.
  expect(report.historical.map((r) => r.id)).toContain("A1");
  // Every migration and every source on a loaded machine.
}, 90_000);

test("a worker that fails is an error, never an empty register", async () => {
  const res = await observeRoutes({ dataDir: join(dir, "missing"), now: () => NOW }).request(
    "/pains",
  );
  expect(res.status).toBe(500);
});

test("the quota chart refuses a bad cut and hands the minute cut to its worker", async () => {
  const jobs: QuotaJob[] = [];
  const app = observeRoutes({
    now: () => NOW,
    runQuota: async (j) => {
      jobs.push(j);
      throw new Error("not read in this test");
    },
  });
  expect((await app.request("/quota?until=yesterday")).status).toBe(400);
  expect((await app.request("/quota?until=2026-12-06T00:00:00Z")).status).toBe(400);
  expect(jobs).toEqual([]);
  expect((await app.request("/quota?until=2026-12-05T15:00:42Z")).status).toBe(500);
  expect(jobs).toEqual([
    {
      kind: "quota",
      dataDir: expect.any(String),
      until: Date.parse("2026-12-05T15:00:00Z"),
      now: NOW,
    },
  ]);
});

test("the quota chart is read once a minute per cut", async () => {
  const db = openDb(join(dir, "quota-fixture.db"));
  const view = quotaView(db, Date.parse("2026-12-05T15:00:00Z"));
  db.close();
  const jobs: QuotaJob[] = [];
  const app = observeRoutes({
    now: () => NOW,
    runQuota: async (j) => {
      jobs.push(j);
      return view;
    },
  });
  // 15:00:42 and 15:00:10 share one read.
  expect((await app.request("/quota?until=2026-12-05T15:00:42Z")).status).toBe(200);
  expect((await app.request("/quota?until=2026-12-05T15:00:10Z")).status).toBe(200);
  expect(jobs).toHaveLength(1);
});

test("the real worker answers the quota chart at the last ingest", async () => {
  // Runs after the /pains test above, on the same databases.
  const res = await observeRoutes({ dataDir: dir, now: () => NOW }).request("/quota");
  expect(res.status).toBe(200);
  expect(QuotaView.parse(await res.json()).at).toBe("2026-12-05T15:30:00.000Z");
}, 90_000);
