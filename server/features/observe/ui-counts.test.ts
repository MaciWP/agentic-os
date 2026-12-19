import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { AlwaysOnSampler, TracerProvider } from "@opentelemetry/sdk-trace";
import { Hono } from "hono";
import { MAX_UI_BATCH, UI_CONTROLS } from "../../../shared/observe/controls.ts";
import { traceRequests } from "../../telemetry/http.ts";
import { TailProcessor } from "../../telemetry/processor.ts";
import { openTelemetry, writeBatch } from "../../telemetry/store.ts";
import { uiCountRoutes } from "./ui-counts.ts";

let db: Database;
let processor: TailProcessor;

beforeEach(() => {
  db = openTelemetry(":memory:");
  processor = new TailProcessor({ proc: "server", write: (s, r, h) => writeBatch(db, s, r, h) });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(
    new TracerProvider({ sampler: new AlwaysOnSampler(), spanProcessors: [processor] }),
  );
});

afterEach(async () => {
  await processor.shutdown();
  trace.disable();
  context.disable();
  db.close();
});

const app = () => new Hono().use("*", traceRequests()).route("/api/observe", uiCountRoutes());
const post = (body: unknown) =>
  app().request("/api/observe/ui", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const uses = (key: string) =>
  (
    db.query("SELECT sum(n) AS n FROM histo_minute WHERE metric = 'op' AND key = ?").get(key) as {
      n: number | null;
    }
  ).n;

describe("POST /api/observe/ui", () => {
  test("each use lands in the histogram as the op `ui <id>`", async () => {
    const res = await post({ ids: ["page.deck", "page.deck", "palette.open"] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ counted: 3 });
    await processor.forceFlush();
    expect(uses("ui page.deck")).toBe(2);
    expect(uses("ui palette.open")).toBe(1);
  });

  test("refuses ids outside the inventory, free text and empty or oversized batches", async () => {
    for (const body of [
      { ids: ["page.unknown"] },
      { ids: ["PROJ-123 my ticket"] },
      { ids: [] },
      { ids: Array(MAX_UI_BATCH + 1).fill("page.deck") },
      null,
    ])
      expect((await post(body)).status).toBe(400);
    await processor.forceFlush();
    expect(
      (
        db.query("SELECT count(*) AS n FROM histo_minute WHERE metric = 'op'").get() as {
          n: number;
        }
      ).n,
    ).toBe(0);
  });
});

test("every inventoried id has the stable shape", () => {
  // `<surface>.<control>` or `<surface>.<kind>.<control>`, lower case (controls.ts).
  for (const id of UI_CONTROLS) expect(id).toMatch(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+){1,2}$/);
  expect(new Set(UI_CONTROLS).size).toBe(UI_CONTROLS.length);
});

describe("GET /api/observe/unused", () => {
  const NOW = Date.parse("2026-12-06T12:00:00.000Z");
  const list = { at: "2026-12-06T12:00:00.000Z", rows: [] };
  const route = (seen: unknown[]) =>
    new Hono().route(
      "/api/observe",
      uiCountRoutes({
        dataDir: "/data",
        now: () => NOW,
        run: async (job) => {
          seen.push(job);
          return list;
        },
      }),
    );

  test("reads the list in the worker at the asked cut, to the minute", async () => {
    const seen: unknown[] = [];
    const res = await route(seen).request("/api/observe/unused?until=2026-12-05T15:00:30.000Z");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(list);
    expect(seen).toEqual([
      {
        kind: "unused",
        dataDir: "/data",
        until: Date.parse("2026-12-05T15:00:00.000Z"),
        spanMs: 7 * 86_400_000,
        now: NOW,
      },
    ]);
  });

  test("refuses a bad or future cut", async () => {
    const seen: unknown[] = [];
    for (const q of ["?until=yesterday", "?until=2026-12-07T00:00:00.000Z"])
      expect((await route(seen).request(`/api/observe/unused${q}`)).status).toBe(400);
    expect(seen).toEqual([]);
  });
});
