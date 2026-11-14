import type { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TelemetryHealth } from "../../shared/telemetry-health.ts";
import { healthRoutes } from "./health-routes.ts";
import { healthPayload } from "./health-worker.ts";
import { emptyHisto, record } from "./histogram.ts";
import type { Telemetry } from "./index.ts";
import { openTelemetry, writeBatch } from "./store.ts";

const NOW = Date.parse("2026-10-25T12:00:00.000Z");
const minuteOf = (at: number) => Math.floor(at / 60_000);

const ENV = process.env.TELEMETRY;
afterEach(() => {
  if (ENV === undefined) delete process.env.TELEMETRY;
  else process.env.TELEMETRY = ENV;
});

// A server that ran the last hour: one busy route, a failure, an event-loop reading.
function fill(db: Database) {
  const histo = (minute: number, key: string, metric = "route") => {
    const h = emptyHisto();
    record(h, 40, false);
    return { minute, metric, key, h };
  };
  writeBatch(
    db,
    [],
    [
      {
        trace_id: "fail1",
        request_id: null,
        name: "GET /api/jira/issues",
        proc: "server",
        start_ms: NOW - 120_000,
        dur_ms: 8,
        status: 2,
        error: "upstream 502",
        kept: "error",
      },
    ],
    [
      histo(minuteOf(NOW) - 58, "event loop p99", "process"),
      histo(minuteOf(NOW) - 8, "GET /api/jira/issues"),
      histo(minuteOf(NOW) - 8, "event loop p99", "process"),
    ],
  );
}

function telemetry(path = ":memory:") {
  const db = openTelemetry(path);
  fill(db);
  let flushed = 0;
  const t = { path, db, flush: () => flushed++ } as unknown as Telemetry;
  return { t, flushed: () => flushed };
}

// The worker's own compute, on this thread: an in-memory file cannot be opened from another.
const app = (t: Telemetry | null) =>
  healthRoutes({
    source: () => t,
    now: () => NOW,
    run: async (job) => {
      if (!t) throw new Error("no telemetry");
      return healthPayload(t.db, job);
    },
  });

const ask = (routes: ReturnType<typeof healthRoutes>, query = "") =>
  routes.request(`/health${query}`);

test("answers the window's health, validated against the shared schema", async () => {
  const { t } = telemetry();
  const res = await ask(app(t), "?since=1h");
  expect(res.status).toBe(200);
  const body = TelemetryHealth.parse(await res.json());
  if (!body.on) throw new Error("telemetry is on");
  expect(body.since).toBe("1h");
  expect(body.stepMin).toBe(5);
  expect(body.series).toHaveLength(12);
  // The server answering ran in the last step, though no reading of it is stored yet.
  expect(body.series.at(-1)).toMatchObject({ requests: 0, errors: 0 });
  expect(body.newErrors.map((g) => g.name)).toEqual(["GET /api/jira/issues"]);
  expect(body.slowest.map((r) => r.key)).toContain("GET /api/jira/issues");
});

test("the slowest calls are calls: no long poll, its wait span or a process gauge, and still ten", () => {
  const { t } = telemetry();
  const row = (metric: string, key: string, ms: number) => {
    const h = emptyHisto();
    record(h, ms, false);
    return { minute: minuteOf(NOW) - 5, metric, key, h };
  };
  // Twelve ordinary routes, all faster than the waits and the gauge that would lead the list.
  const routes = Array.from({ length: 12 }, (_, i) => row("route", `GET /api/r${i}`, 50 + i));
  writeBatch(
    t.db,
    [],
    [],
    [
      ...routes,
      row("route", "POST /api/coordination/wait", 25_000),
      row("route", "POST /api/terminals/:id/wait", 90_000),
      row("op", "terminal wait", 90_000),
      row("process", "event loop max", 900),
    ],
  );
  const rows = healthPayload(t.db, { path: ":memory:", since: "1h", now: NOW }).slowest;
  expect(rows).toHaveLength(10);
  expect(rows.map((r) => r.metric)).toEqual(Array(10).fill("route"));
  expect(rows.map((r) => r.key)).not.toContainAnyValues([
    "POST /api/coordination/wait",
    "POST /api/terminals/:id/wait",
  ]);
});

test("the window defaults to 24 hours and anything else is a 400", async () => {
  const { t } = telemetry();
  const routes = app(t);
  const body = TelemetryHealth.parse(await (await ask(routes)).json());
  expect(body.on && body.since).toBe("24h");
  expect((await ask(routes, "?since=90d")).status).toBe(400);
});

test("TELEMETRY=off is a state; telemetry that failed to start is an error", async () => {
  process.env.TELEMETRY = "off";
  expect(await (await ask(app(null))).json()).toEqual({ on: false });
  delete process.env.TELEMETRY;
  const res = await ask(app(null));
  expect(res.status).toBe(503);
  expect(((await res.json()) as { error: string }).error).toBe("telemetry_unavailable");
});

test("a server that starts telemetry answers at once", async () => {
  process.env.TELEMETRY = "off";
  const { t } = telemetry();
  let current: Telemetry | null = null;
  const routes = healthRoutes({
    source: () => current,
    now: () => NOW,
    run: async (job) => healthPayload(t.db, job),
  });
  expect(await (await ask(routes)).json()).toEqual({ on: false });
  current = t;
  expect(((await (await ask(routes)).json()) as { on: boolean }).on).toBe(true);
});

test("a window is computed once for everyone asking within its minute", async () => {
  const { t, flushed } = telemetry();
  const routes = app(t);
  await Promise.all([ask(routes, "?since=1h"), ask(routes, "?since=1h")]);
  await ask(routes, "?since=1h");
  expect(flushed()).toBe(1);
  await ask(routes, "?since=7d");
  expect(flushed()).toBe(2);
});

test("a window kept from before a telemetry restart reads the new file once it expires", async () => {
  const a = telemetry().t;
  const b = { ...telemetry().t, path: "/data/b.db" } as Telemetry;
  let current = a;
  let clock = NOW;
  const paths: string[] = [];
  const routes = healthRoutes({
    source: () => current,
    now: () => clock,
    run: async (job) => {
      paths.push(job.path);
      return healthPayload(current.db, job);
    },
  });
  await ask(routes, "?since=1h");
  current = b;
  clock += 61_000;
  await ask(routes, "?since=1h");
  expect(paths).toEqual([":memory:", "/data/b.db"]);
});

test("a failed read is an error and is not kept", async () => {
  const { t } = telemetry();
  let runs = 0;
  const routes = healthRoutes({
    source: () => t,
    now: () => NOW,
    run: async () => {
      runs++;
      throw new Error("disk gone");
    },
  });
  expect((await ask(routes)).status).toBe(500);
  expect((await ask(routes)).status).toBe(500);
  expect(runs).toBe(2);
  // The real worker on a file that is not there fails the same way, never with an empty answer.
  const missing = { path: "/nonexistent/dir/telemetry.db", flush: () => {} } as Telemetry;
  const res = await ask(healthRoutes({ source: () => missing, now: () => NOW }));
  expect(res.status).toBe(500);
});

test("the worker reads the server's file on its own connection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aos-health-"));
  try {
    const { t } = telemetry(join(dir, "telemetry.db"));
    const res = await ask(healthRoutes({ source: () => t, now: () => NOW }), "?since=1h");
    expect(res.status).toBe(200);
    const body = TelemetryHealth.parse(await res.json());
    expect(body.on && body.newErrors.map((g) => g.name)).toEqual(["GET /api/jira/issues"]);
    t.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
