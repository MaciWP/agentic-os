import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../app.ts";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import type { GithubClient } from "../github/prs.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";
import { AttachTokens } from "./ws-guard.ts";

// A restart that changes the model or the effort: what happened, in order.
const log: string[] = [];
const free = { sessionId: "s1", state: "needs_you" };
const claude = (over: object = {}) =>
  ({
    id: "c",
    harness: "claude",
    state: "running",
    model: "opus",
    effort: "high",
    agent: free,
    ...over,
  }) as unknown as TerminalInfo;
let known: Record<string, TerminalInfo> = {};
// What the host does with the restart: start it again, refuse it with nothing stopped, or fail.
let host: "start" | "refuse" | "throw" = "start";
const terminals = {
  subscribe: () => () => {},
  list: () => [],
  get: (id: string) => known[id],
  setLaunch: (id: string, launch: { model: string | null; effort: string | null }) => {
    log.push(`row ${id} ${launch.model} ${launch.effort}`);
  },
  restart: async (id: string, opts: object) => {
    log.push(`restart ${id} ${JSON.stringify(opts)}`);
    if (host === "refuse") return { refused: "no_session" };
    if (host === "throw") throw new Error("no capacity");
    return known[id] ? { terminal: known[id] } : undefined;
  },
} as unknown as Terminals;

describe("restart with a model or an effort", () => {
  const dir = mkdtempSync(join(tmpdir(), "aos-restart-routes-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const app = createApp({
    config: ConfigSchema.parse({ repos: [] }),
    db: openDb(":memory:"),
    terminals,
    tokens: new AttachTokens(),
    github: {} as GithubClient,
    memoryRoots: { home: join(dir, "home"), dataDir: join(dir, "data"), repos: [] },
    pastesDir: join(dir, "pastes"),
  });
  const restart = (id: string, body: unknown) =>
    app.request(`/api/terminals/${id}/restart`, {
      method: "POST",
      headers: {
        host: "127.0.0.1:4317",
        origin: "http://127.0.0.1:4317",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  beforeEach(() => {
    log.length = 0;
    known = { c: claude() };
    host = "start";
  });

  test("a free agent: the row takes the pick before the restart, which gets no model", async () => {
    const res = await restart("c", { model: "sonnet", effort: "low" });
    expect(res.status).toBe(200);
    expect(log).toEqual(["row c sonnet low", "restart c {}"]);
  });

  test("one of the two keeps the other from the row", async () => {
    await restart("c", { effort: "max" });
    await restart("c", { model: "haiku" });
    expect(log.filter((l) => l.startsWith("row"))).toEqual(["row c opus max", "row c haiku high"]);
  });

  test("the local model drops the effort; an effort on it is refused with nothing stopped", async () => {
    await restart("c", { model: "local" });
    expect(log[0]).toBe("row c local null");
    log.length = 0;
    const res = await restart("c", { model: "local", effort: "high" });
    expect(res.status).toBe(400);
    expect(log).toEqual([]);
  });

  test.each([
    ["working", { agent: { ...free, state: "working" } }, "busy"],
    ["asking", { agent: { ...free, asks: "question" } }, "busy"],
    ["a subagent asking leave", { agent: { ...free, permits: [{ sub: "a1" }] } }, "busy"],
    ["not started", { agent: { ...free, sessionId: null } }, "no_session"],
    ["hibernated", { state: "hibernated" }, "not_running"],
    ["another harness", { harness: "codex" }, "not_claude"],
  ])("%s: refused, nothing written and nothing stopped", async (_, over, error) => {
    known = { c: claude(over) };
    const res = await restart("c", { model: "sonnet" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(error);
    expect(log).toEqual([]);
  });

  test("a plain restart still stops a working agent, and writes no row", async () => {
    known = { c: claude({ agent: { ...free, state: "working" } }) };
    const res = await restart("c", { codeMode: true });
    expect(res.status).toBe(200);
    expect(log).toEqual(['restart c {"codeMode":true}']);
  });

  test("an empty body still restarts a working agent, and writes no row", async () => {
    known = { c: claude({ agent: { ...free, state: "working" } }) };
    const res = await restart("c", {});
    expect(res.status).toBe(200);
    expect(log).toEqual(["restart c {}"]);
  });

  test("a restart the host refuses or fails puts the row back as it was", async () => {
    host = "refuse";
    expect((await restart("c", { model: "sonnet", effort: "low" })).status).toBe(409);
    expect(log).toEqual(["row c sonnet low", "restart c {}", "row c opus high"]);
    log.length = 0;
    host = "throw";
    expect((await restart("c", { model: "sonnet" })).status).toBe(500);
    expect(log).toEqual(["row c sonnet high", "restart c {}", "row c opus high"]);
  });

  test("an effort Claude does not take is a bad request", async () => {
    const res = await restart("c", { effort: "minimal" });
    expect(res.status).toBe(400);
    expect(log).toEqual([]);
  });
});
