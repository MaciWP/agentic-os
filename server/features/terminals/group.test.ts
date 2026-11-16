import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../app.ts";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import type { GithubClient } from "../github/prs.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";
import { answerAll, interruptAll } from "./group.ts";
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
// `askKey` names the whole ask (doing.ts); the same words with other options are another ask.
const asking = (question: string, askKey = question) => ({
  sessionId: "s",
  state: "needs_you" as const,
  asks: "question" as const,
  question,
  askKey,
});
const working = { sessionId: "s", state: "working" as const };

const list = [
  info({ id: "q1", harness: "claude", agent: asking("Which database?", "db") }),
  info({ id: "q2", harness: "claude", agent: asking("Which database?", "db") }),
  info({ id: "opts", harness: "claude", agent: asking("Which database?", "db-other-options") }),
  info({ id: "other", harness: "claude", agent: asking("Deploy now?") }),
  info({ id: "perm", harness: "claude", agent: { ...asking(""), asks: "permission" } }),
  info({ id: "cx", harness: "codex", agent: asking("Which database?", "db") }),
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

describe("answer all", () => {
  test("only a Claude still asking the same thing gets the keys; each other one says why", async () => {
    writes.length = 0;
    const r = await answerAll(terminals, {
      ids: ["q1", "q2", "opts", "other", "busy", "perm", "cx", "sh", "gone", "q1"],
      askKey: "db",
      keys: ["down", "enter"],
    });
    expect(r.sent).toEqual(["q1", "q2"]);
    expect(r.skipped).toEqual([
      { id: "opts", reason: "it no longer asks this question" },
      { id: "other", reason: "it no longer asks this question" },
      { id: "busy", reason: "it no longer asks this question" },
      { id: "perm", reason: "it no longer asks this question" },
      { id: "cx", reason: "only a Claude agent's question is answered here" },
      { id: "sh", reason: "only a Claude agent's question is answered here" },
      { id: "gone", reason: "it no longer exists" },
    ]);
    expect(writes).toEqual([
      { id: "q1", data: "\x1b[B" },
      { id: "q1", data: "\r" },
      { id: "q2", data: "\x1b[B" },
      { id: "q2", data: "\r" },
    ]);
  });

  test("a terminal that took only some keys is skipped and says so", async () => {
    let room = 1;
    const once = {
      get: terminals.get,
      write: () => room-- > 0,
    } as unknown as Terminals;
    const r = await answerAll(once, { ids: ["q1"], askKey: "db", keys: ["down", "enter"] });
    expect(r).toEqual({
      sent: [],
      skipped: [{ id: "q1", reason: "only 1 of 2 keys went; look at it" }],
    });
  });
});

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

  test("answer and interrupt report what went and what was skipped", async () => {
    writes.length = 0;
    const a = await post("answer", {
      ids: ["q2"],
      askKey: "db",
      keys: ["enter"],
    });
    expect(a.status).toBe(200);
    expect(await a.json()).toEqual({ sent: ["q2"], skipped: [] });
    const i = await post("interrupt", { ids: ["idle"] });
    expect(await i.json()).toEqual({
      sent: [],
      skipped: [{ id: "idle", reason: "it is not at work" }],
    });
    expect(writes).toEqual([{ id: "q2", data: "\r" }]);
  });

  test("free text, a key outside the ask card's and an empty group are refused, nothing typed", async () => {
    writes.length = 0;
    const bad = [
      ["answer", { ids: ["q1"], askKey: "db", keys: ["ctrl-c"] }],
      ["answer", { ids: ["q1"], askKey: "db", keys: ["enter"], text: "rm -rf /" }],
      ["answer", { ids: [], askKey: "x", keys: ["enter"] }],
      ["interrupt", { ids: [] }],
      ["interrupt", { ids: ["busy"], keys: ["esc"] }],
    ] as const;
    for (const [path, body] of bad) expect((await post(path, body)).status).toBe(400);
    expect(writes).toEqual([]);
  });
});
