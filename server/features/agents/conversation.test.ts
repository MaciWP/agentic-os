import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentRoutes } from "../monitor/routes.ts";
import type { TerminalInfo } from "../terminals/contract.ts";
import { codexRunning, terminalConversation } from "./conversation.ts";

const home = mkdtempSync(join(tmpdir(), "aos-conversation-"));
afterAll(() => rmSync(home, { recursive: true }));

const CLAUDE_ID = "11111111-2222-4333-8444-555555555555";
const CODEX_ID = "019a0000-1111-7222-8333-444444444444";
const jsonl = (records: unknown[]) => `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;

mkdirSync(join(home, ".claude", "projects", "-repo"), { recursive: true });
writeFileSync(
  join(home, ".claude", "projects", "-repo", `${CLAUDE_ID}.jsonl`),
  jsonl([
    { type: "user", isMeta: true, message: { content: "Caveat: local command" } },
    {
      type: "user",
      isCompactSummary: true,
      message: { content: "This session is being continued" },
    },
    { type: "user", timestamp: "t1", message: { content: "Can you review the login?" } },
    { type: "ai-title", aiTitle: "Login" },
    { type: "assistant", message: { content: [{ type: "thinking", thinking: "hmm" }] } },
    {
      type: "assistant",
      timestamp: "t2",
      message: { content: [{ type: "text", text: "I am reading the code." }] },
    },
    { type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: {} }] } },
    { type: "user", message: { content: [{ type: "tool_result", content: "file text" }] } },
    {
      type: "assistant",
      isSidechain: true,
      message: { content: [{ type: "text", text: "subagent" }] },
    },
    { type: "assistant", message: { content: [{ type: "text", text: "It fails on line 23." }] } },
    {
      type: "attachment",
      timestamp: "t3",
      attachment: { type: "queued_command", prompt: "Fix it" },
    },
    { type: "attachment", attachment: { type: "hook_success", content: "ok" } },
    "not json",
  ]).replace('"not json"', "{broken"),
);

mkdirSync(join(home, ".codex", "sessions", "2026", "10", "08"), { recursive: true });
// As Codex writes them: the user's blocks are "text", the agent's "Text".
const item = (type: string, text: string) => ({
  type: "event_msg",
  timestamp: `ts-${text}`,
  payload: {
    type: "item_completed",
    item: { type, content: [{ type: type === "AgentMessage" ? "Text" : "text", text }] },
  },
});
writeFileSync(
  join(
    home,
    ".codex",
    "sessions",
    "2026",
    "10",
    "08",
    `rollout-2026-10-08T09-00-00-${CODEX_ID}.jsonl`,
  ),
  jsonl([
    item("UserMessage", "Run the tests"),
    item("Reasoning", "thinking"),
    { type: "response_item", payload: { type: "function_call", name: "shell" } },
    item("AgentMessage", "Pasan 12."),
  ]),
);

const terminal = (harness: TerminalInfo["harness"], sessionId: string | null) =>
  ({ id: `t-${harness}`, harness, agent: { sessionId, state: null } }) as TerminalInfo;

test("Claude: the user's words and the answers, without tool calls, thinking or subagents", async () => {
  expect(await terminalConversation(home, terminal("claude", CLAUDE_ID))).toEqual([
    { role: "user", text: "Can you review the login?", at: "t1" },
    // One answer split by a tool call reads as one message.
    { role: "assistant", text: "I am reading the code.\n\nIt fails on line 23.", at: "t2" },
    // Sent while Claude worked.
    { role: "user", text: "Fix it", at: "t3" },
  ]);
});

test("the last messages only, oldest first", async () => {
  const last = await terminalConversation(home, terminal("claude", CLAUDE_ID), 2);
  expect(last?.map((m) => m.text)).toEqual(["It fails on line 23.", "Fix it"]);
});

test("Codex: the user's messages and the agent's, from the rollout of its session", async () => {
  expect(await terminalConversation(home, terminal("codex", CODEX_ID))).toEqual([
    { role: "user", text: "Run the tests", at: "ts-Run the tests" },
    { role: "assistant", text: "Pasan 12.", at: "ts-Pasan 12." },
  ]);
});

test("no conversation for a shell, an unknown session or an id that is not a session id", async () => {
  expect(await terminalConversation(home, terminal("shell", null))).toBeNull();
  expect(await terminalConversation(home, terminal("grok", CLAUDE_ID))).toBeNull();
  expect(
    await terminalConversation(home, terminal("claude", "99999999-2222-4333-8444-555555555555")),
  ).toBeNull();
  expect(await terminalConversation(home, terminal("claude", "../../etc/passwd"))).toBeNull();
});

test("the route answers the messages, 409 without a conversation, 404 for another id", async () => {
  const list = [terminal("claude", CLAUDE_ID), terminal("shell", null)];
  // Only the terminals are read on this route.
  const app = agentRoutes(
    {
      terminals: { list: () => list, get: (id: string) => list.find((t) => t.id === id) },
    } as unknown as Parameters<typeof agentRoutes>[0],
    {
      home,
      procs: async () => new Map(),
    },
  );
  const ok = await app.request(`/t-claude/conversation?limit=1`);
  expect(await ok.json()).toEqual({ messages: [{ role: "user", text: "Fix it", at: "t3" }] });
  expect((await app.request("/t-claude/conversation?limit=abc")).status).toBe(200);
  expect((await app.request("/t-shell/conversation")).status).toBe(409);
  expect((await app.request("/nope/conversation")).status).toBe(404);
});

const turnContext = (payload: Record<string, unknown>) => ({ type: "turn_context", payload });
const tokenCount = (total: number | null) => ({
  type: "event_msg",
  payload: {
    type: "token_count",
    info:
      total === null
        ? null
        : { last_token_usage: { total_tokens: total }, model_context_window: 200_000 },
  },
});

test("a Codex rollout gives the newest turn's model, effort and policies, and the context its last request used", async () => {
  const path = join(home, "codex-running.jsonl");
  writeFileSync(
    path,
    jsonl([
      turnContext({ model: "old-model", effort: "low", approval_policy: "on-request" }),
      tokenCount(10_000),
      turnContext({
        model: "gpt-x",
        effort: "high",
        approval_policy: "never",
        sandbox_policy: { type: "danger-full-access" },
      }),
      tokenCount(50_000),
      // A count before the first request carries no info: the last one with info counts.
      tokenCount(null),
    ]),
  );
  expect(await codexRunning(path)).toEqual({
    model: "gpt-x",
    effort: "high",
    approval: "never",
    sandbox: "danger-full-access",
    contextPercent: 25,
  });
  // A field of another shape is dropped alone; the rest of the turn still reads.
  writeFileSync(path, jsonl([turnContext({ model: "gpt-y", approval_policy: { odd: 1 } })]));
  expect(await codexRunning(path)).toEqual({ model: "gpt-y" });
  writeFileSync(path, "not json\n");
  expect(await codexRunning(path)).toEqual({});
});

test("the reader's route gives a Codex terminal what its rollout says of the turn", async () => {
  const id = "019a0000-1111-7222-8333-555555555555";
  writeFileSync(
    join(home, ".codex", "sessions", "2026", "10", "08", `rollout-2026-10-08T10-00-00-${id}.jsonl`),
    jsonl([
      turnContext({ model: "gpt-x", effort: "medium", approval_policy: "never" }),
      item("UserMessage", "Hola"),
      tokenCount(20_000),
    ]),
  );
  const app = agentRoutes(
    { terminals: { get: () => terminal("codex", id) } } as unknown as Parameters<
      typeof agentRoutes
    >[0],
    { home, procs: async () => new Map() },
  );
  const body = await (await app.request("/t-codex/conversation?steps=1")).json();
  expect(body).toMatchObject({
    model: "gpt-x",
    effort: "medium",
    approval: "never",
    contextPercent: 10,
  });
});

test("agy: its conversation file by session id, words only unless the reader asks for steps", async () => {
  const { Database } = await import("bun:sqlite");
  const id = "22222222-3333-4444-8555-666666666666";
  const folder = join(home, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(folder, { recursive: true });
  const db = new Database(join(folder, `${id}.db`));
  db.run("create table steps (idx integer primary key, step_type integer, step_payload blob)");
  // Step 14, field 19.2: the user's words ("Hola"), as agy writes them.
  db.prepare("insert into steps values (0, 14, ?)").run(
    new Uint8Array([0x08, 14, 0x9a, 0x01, 6, 0x12, 4, ...new TextEncoder().encode("Hola")]),
  );
  db.close();
  const agy = terminal("agy", id);
  expect(await terminalConversation(home, agy)).toEqual([{ role: "user", text: "Hola", at: null }]);
  expect(await terminalConversation(home, agy, 40, true)).toEqual([
    { role: "user", text: "Hola", at: null },
  ]);
  expect(await terminalConversation(home, terminal("agy", CLAUDE_ID))).toBeNull();
});
