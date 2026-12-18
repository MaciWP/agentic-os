import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../app.ts";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import type { GithubClient } from "../github/prs.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";
import { interruptAll } from "./group.ts";
import { AttachTokens } from "./ws-guard.ts";

const info = (over: Partial<TerminalInfo>): TerminalInfo => ({
  id: "t",
  harness: "shell",
  location: "app",
  cwd: "/work",
  ticket: null,
  name: null,
  env: null,
  action: null,
  state: "running",
  exitCode: null,
  signal: null,
  error: null,
  overflowed: false,
  attached: false,
  activity: "idle",
  lastOutputAt: null,
  pid: null,
  startedAt: "2026-10-03T10:00:00Z",
  endedAt: null,
  ...over,
});
const asking = (question: string) => ({
  sessionId: "s",
  state: "needs_you" as const,
  asks: "question" as const,
  question,
});
const working = { sessionId: "s", state: "working" as const };

const list = [
  info({ id: "q1", harness: "claude", agent: asking("Which database?") }),
  info({ id: "perm", harness: "claude", agent: { ...asking(""), asks: "permission" } }),
  info({ id: "cx", harness: "codex", agent: asking("Which database?") }),
  info({ id: "sh" }),
  info({ id: "busy", harness: "claude", agent: working }),
  info({ id: "idle", harness: "claude", agent: { sessionId: "s", state: "needs_you" } }),
  info({ id: "cxbusy", harness: "codex", agent: working }),
  info({ id: "gk", harness: "grok", agent: null }),
  info({ id: "done", state: "exited" }),
];
const writes: { id: string; data: string }[] = [];
const terminals = {
  subscribe: () => () => {},
  list: () => list,
  get: (id: string) => list.find((t) => t.id === id),
  write: (id: string, data: string) => {
    writes.push({ id, data });
    return true;
  },
} as unknown as Terminals;

describe("interrupt all", () => {
  test("a working Claude gets Esc and a shell Ctrl+C; idle, Codex, Grok and ended ones nothing", async () => {
    writes.length = 0;
    const r = await interruptAll(terminals, ["busy", "sh", "idle", "q1", "cxbusy", "gk", "done"]);
    expect(r.sent).toEqual(["busy", "sh"]);
    expect(r.skipped).toEqual([
      { id: "idle", reason: "it is not at work" },
      { id: "q1", reason: "it is waiting for your answer" },
      { id: "cxbusy", reason: "Codex's interrupt key is not checked yet" },
      { id: "gk", reason: "this kind of terminal is not interrupted from here" },
      { id: "done", reason: "it is not running" },
    ]);
    expect(writes).toEqual([
      { id: "busy", data: "\x1b" },
      { id: "sh", data: "\x03" },
    ]);
  });
});

describe("the group routes", () => {
  const dir = mkdtempSync(join(tmpdir(), "aos-group-"));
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
  const post = (path: string, body: unknown) =>
    app.request(`/api/terminals/${path}`, {
      method: "POST",
      headers: {
        host: "127.0.0.1:4317",
        origin: "http://127.0.0.1:4317",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });

  test("an interrupt reports what went and what was skipped", async () => {
    writes.length = 0;
    const i = await post("interrupt", { ids: ["idle"] });
    expect(await i.json()).toEqual({
      sent: [],
      skipped: [{ id: "idle", reason: "it is not at work" }],
    });
    expect(writes).toEqual([]);
  });

  test("keys and an empty group are refused, nothing typed", async () => {
    writes.length = 0;
    const bad = [
      ["interrupt", { ids: [] }],
      ["interrupt", { ids: ["busy"], keys: ["esc"] }],
    ] as const;
    for (const [path, body] of bad) expect((await post(path, body)).status).toBe(400);
    expect(writes).toEqual([]);
  });
});
