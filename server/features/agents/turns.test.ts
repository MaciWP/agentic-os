import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONVERSATION } from "../../../shared/terminals.ts";
import { claudeLine } from "./conversation.ts";
import {
  assemble,
  claudeImage,
  claudeTurnLine,
  codexTurnLine,
  readTurns,
  redact,
  userText,
} from "./turns.ts";

const dir = mkdtempSync(join(tmpdir(), "aos-turns-"));
afterAll(() => rmSync(dir, { recursive: true }));
const line = (r: unknown) => JSON.stringify(r);
const write = (name: string, records: unknown[]) => {
  const path = join(dir, name);
  writeFileSync(path, `${records.map(line).join("\n")}\n`);
  return path;
};

const user = (content: unknown, extra = {}) => ({ type: "user", message: { content }, ...extra });
const said = (content: unknown[], extra = {}) => ({
  type: "assistant",
  message: { content },
  ...extra,
});
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
const result = (id: string, content: unknown, is_error = false) => ({
  type: "tool_result",
  tool_use_id: id,
  content,
  is_error,
});

test("Claude: an answer keeps its steps in order, each tool paired with its result", async () => {
  const path = write("claude.jsonl", [
    user("Review the login", { timestamp: "t1" }),
    said([{ type: "thinking", thinking: "", signature: "x" }], { timestamp: "t2" }),
    said([{ type: "text", text: "Reading." }]),
    said([use("a", "Read", { file_path: "/Users/someone/repo/login.ts" })]),
    user([result("a", "export const x = 1")]),
    said([use("b", "Bash", { command: "bun test\nsecond line" })]),
    user([result("b", "1 fail\nexpected 2\nreceived 3\nmore\nmore", true)]),
    said([use("c", "mcp__github__get_pr", { url: "https://example.test/pr/1" })]),
    said([{ type: "server_tool_use", id: "d", name: "advisor", input: {} }]),
    said([{ type: "advisor_tool_result", tool_use_id: "d", content: {} }]),
    said([{ type: "mystery_block" }]),
    said([{ type: "text", text: "It fails on line 23." }]),
  ]);
  expect(await readTurns(path, claudeTurnLine)).toEqual([
    { role: "user", text: "Review the login", at: "t1" },
    {
      role: "assistant",
      text: "Reading.\n\nIt fails on line 23.",
      at: "t2",
      steps: [
        // Claude writes most thinking as a signature only: the step has no text.
        { type: "thinking" },
        { type: "text", text: "Reading." },
        { type: "tool", name: "Read", summary: "login.ts", state: "ok" },
        {
          type: "tool",
          name: "Bash",
          summary: "bun test",
          state: "error",
          error: "1 fail\nexpected 2\nreceived 3",
        },
        // The last answer: a tool without a result is still running.
        { type: "tool", name: "get_pr", summary: "https://example.test/pr/1", state: "running" },
        { type: "tool", name: "advisor", summary: "", state: "ok" },
        { type: "other", kind: "mystery_block" },
        { type: "text", text: "It fails on line 23." },
      ],
    },
  ]);
});

test("a tool without a result in an earlier answer was interrupted", async () => {
  const path = write("interrupted.jsonl", [
    user("Go"),
    said([use("a", "Bash", { command: "sleep 100" })]),
    user([{ type: "text", text: "[Request interrupted by user]" }]),
    said([{ type: "text", text: "Stopped." }]),
  ]);
  const messages = await readTurns(path, claudeTurnLine);
  expect(messages?.[1]?.steps).toEqual([
    { type: "tool", name: "Bash", summary: "sleep 100", state: "interrupted" },
  ]);
});

test("a user record with only tool results is never a user message, in either parser", () => {
  const record = line(user([result("a", "file text")]));
  expect(claudeLine(record)).toBeNull();
  expect(claudeTurnLine(record)).toEqual([{ kind: "result", id: "a", error: null, at: null }]);
});

test("meta, sidechain and compaction records stay out; queued messages are the user's", () => {
  expect(claudeTurnLine(line(user("caveat", { isMeta: true })))).toEqual([]);
  expect(
    claudeTurnLine(line(said([{ type: "text", text: "sub" }], { isSidechain: true }))),
  ).toEqual([]);
  expect(claudeTurnLine(line(user("continued", { isCompactSummary: true })))).toEqual([]);
  expect(
    claudeTurnLine(
      line({
        type: "attachment",
        timestamp: "t",
        attachment: { type: "queued_command", prompt: "Fix" },
      }),
    ),
  ).toEqual([{ kind: "msg", role: "user", text: "Fix", at: "t" }]);
  expect(claudeTurnLine("{broken")).toEqual([]);
});

const item = (it: Record<string, unknown>) => ({
  type: "event_msg",
  timestamp: "ts",
  payload: { type: "item_completed", item: it },
});

test("Codex: commands, file changes, reasoning and unknown items become steps", async () => {
  const path = write("codex.jsonl", [
    item({ type: "UserMessage", content: [{ type: "text", text: "Run the tests" }] }),
    item({ type: "Reasoning", summary_text: [], raw_content: [] }),
    item({
      type: "CommandExecution",
      command: ["/bin/zsh", "-lc", "bun test"],
      exit_code: 1,
      status: "completed",
      stderr: "TOKEN=abc123 failed",
      stdout: "",
      duration: { secs: 2, nanos: 500_000_000 },
    }),
    item({ type: "FileChange", changes: ["/home/me/a.ts", "/home/me/b.ts"], status: "completed" }),
    item({ type: "Plan", text: "x" }),
    item({ type: "AgentMessage", content: [{ type: "Text", text: "Pasan 12." }] }),
  ]);
  expect(await readTurns(path, codexTurnLine)).toEqual([
    { role: "user", text: "Run the tests", at: "ts" },
    {
      role: "assistant",
      text: "Pasan 12.",
      at: "ts",
      steps: [
        { type: "thinking" },
        {
          type: "tool",
          name: "Bash",
          summary: "bun test",
          state: "error",
          error: "TOKEN=••• failed",
          ms: 2500,
        },
        { type: "tool", name: "Edit", summary: "a.ts +1", state: "ok" },
        { type: "other", kind: "Plan" },
        { type: "text", text: "Pasan 12." },
      ],
    },
  ]);
});

test("secrets are covered in summaries and errors", () => {
  expect(redact("curl -H 'Authorization: Bearer abc.def' x")).toBe(
    "curl -H 'Authorization: •••' x",
  );
  expect(redact("Bearer abc.def")).toBe("Bearer •••");
  expect(redact("GITHUB_TOKEN=ghp_x API_KEY=1 PATH=/bin")).toBe(
    "GITHUB_TOKEN=••• API_KEY=••• PATH=/bin",
  );
  expect(redact("key sk-ant-abcdefghijklmnop end")).toBe("key ••• end");
});

test("an answer keeps its last steps and counts the earlier ones; limit counts messages", async () => {
  const many = Array.from({ length: CONVERSATION.steps + 5 }, (_, i) =>
    said([use(`t${i}`, "Read", { file_path: `/f${i}` })]),
  );
  const path = write("many.jsonl", [
    user("one"),
    said([{ type: "text", text: "a" }]),
    user("two"),
    ...many,
  ]);
  const messages = await readTurns(path, claudeTurnLine, 2);
  expect(messages?.map((m) => m.role)).toEqual(["user", "assistant"]);
  expect(messages?.[1]?.steps).toHaveLength(CONVERSATION.steps);
  expect(messages?.[1]?.earlier).toBe(5);
  expect(assemble([], 5)).toEqual([]);
});

test("a user record reads as typed; one the user did not type names its sender", async () => {
  expect(userText("Fix it<system-reminder>\nnoise\n</system-reminder>")).toEqual({
    text: "Fix it",
  });
  expect(userText('<pasted_content id="a1">\nl1\nl2\n</pasted_content>\nSee above')).toEqual({
    text: "[Pasted text · 2 lines]\nSee above",
  });
  expect(userText("<command-name>/clear</command-name>\n<command-args></command-args>")).toEqual({
    text: "/clear",
  });
  expect(
    userText("<task-notification>\n<summary>Build done</summary>\n</task-notification>"),
  ).toEqual({
    text: "Build done",
    from: "Background task",
    fromKind: "task",
  });
  expect(userText("[Request interrupted by user for tool use]")).toEqual({
    text: "Interrupted",
    from: "interrupt",
    fromKind: "interrupt",
  });
  expect(userText("<local-command-stdout>x</local-command-stdout>")).toBeNull();
  expect(userText('See <pasted_content id="b2">\nx\n</pasted_content id="b2"> above')).toEqual({
    text: "See [Pasted text · 1 line] above",
  });
  // A message that is only a paste is the message: what the composer sent reads whole.
  expect(
    userText('<pasted_content id="b2">\nline one\nline two\n</pasted_content id="b2">'),
  ).toEqual({ text: "line one\nline two" });
  // The same post through a plugin, under the header an older copy had: the room's, not the plugin's.
  expect(
    userText(
      'The courier plugin sent a message:\n\n[Agentic OS room "Sample crew" · from @ia]\nDone.',
      "courier",
    ),
  ).toEqual({ text: "Done.", from: "@ia in Sample crew", fromKind: "room" });
  // A prompt read without its origin (the last-prompt record) still loses the header.
  expect(userText("The handoff plugin sent a message: Retomando «X»")).toEqual({
    text: "Retomando «X»",
  });
  expect(userText("The courier plugin sent a message:\n\nReply to the room", "courier")).toEqual({
    text: "Reply to the room",
    from: "courier",
    fromKind: "plugin",
  });
  // Pasted whole, it may be a log: secrets covered, a long one cut.
  const log = `<pasted_content id="d4">API_TOKEN=abc123\n${"x".repeat(5000)}</pasted_content id="d4">`;
  const shown = userText(log)?.text ?? "";
  expect(shown.startsWith("API_TOKEN=•••\n")).toBe(true);
  expect(shown).toHaveLength(4000);
  expect(shown.endsWith("…")).toBe(true);
  // A post of a crew's room and a session's message, as Agentic OS pastes them: not the user's.
  const post = [
    '[Agentic OS room "Sample crew" · post 0a1b from @lead]',
    "Also in the room since your last turn, for your information (do not answer them):",
    "- 9f8e @ia: Duplicates are gone",
    "",
    "To you: answer it.",
    "@web **Ship it.**",
    "",
    "Post in the room: /app/bin/aos room post --agent t1 --text-file <file>, with --reply 0a1b.",
  ].join("\n");
  expect(userText(`<pasted_content id="c3">${post}</pasted_content id="c3">`, "human")).toEqual({
    text: "@web **Ship it.**",
    from: "@lead in Sample crew",
    fromKind: "room",
  });
  // What the user posted in the room is the user's own message.
  expect(userText(post.replace("from @lead", "from @user"), "human")).toEqual({
    text: "@web **Ship it.**",
  });
  expect(
    userText(
      "[Agentic OS message m1 from t9]\nAre you done?\n\nReply only if the message asks for one: /app/bin/aos message reply m1 --agent t1 --text-file <file>. Use /app/bin/aos help.",
    ),
  ).toEqual({ text: "Are you done?", from: "another session", fromKind: "session" });
  expect(
    userText(
      '<cross-session-message from="uds:/s" from-name="plan" from-mode="bypass">\nRestart?\n</cross-session-message>',
    ),
  ).toEqual({ text: "Restart?", from: "plan", fromKind: "session" });
  expect(
    userText(
      'Another Claude session sent a message: <cross-session-message from="uds:/s" from-name="c8">\nHi\n</cross-session-message>',
      "c8",
    ),
  ).toEqual({ text: "Hi", from: "c8", fromKind: "session" });
  const path = write("origin.jsonl", [
    user("Mine", { origin: { kind: "human" } }),
    user("A plugin's", { origin: { kind: "plugin", name: "courier" } }),
    user("Mine again", { origin: { kind: "human" } }),
    said([use("a", "Bash", { command: "rm -rf /tmp/x/y", description: "Clean the build" })]),
  ]);
  const messages = await readTurns(path, claudeTurnLine);
  expect(messages?.map((m) => [m.text, m.from])).toEqual([
    ["Mine", undefined],
    ["A plugin's", "courier"],
    ["Mine again", undefined],
    ["", undefined],
  ]);
  expect(messages?.[3]?.steps).toEqual([
    { type: "tool", name: "Bash", summary: "Clean the build", state: "running" },
  ]);
});

test("a tool call says how long it took, and thinking goes out with its secrets covered", () => {
  const tool = {
    type: "tool" as const,
    name: "Bash",
    summary: "Run the tests",
    state: "running" as const,
  };
  const [answer] = assemble(
    [
      { kind: "step", step: tool, at: "2026-10-08T09:00:00.000Z", id: "a" },
      { kind: "result", id: "a", error: null, at: "2026-10-08T09:00:03.200Z" },
      // No time on the result: no duration, never a guess.
      { kind: "step", step: tool, at: "2026-10-08T09:00:04.000Z", id: "b" },
      { kind: "result", id: "b", error: "1 fail", at: null },
    ],
    10,
  );
  expect(answer?.steps).toEqual([
    { ...tool, state: "ok", ms: 3200 },
    { ...tool, state: "error", error: "1 fail" },
  ]);
  const record = JSON.stringify({
    type: "assistant",
    timestamp: "t",
    message: {
      role: "assistant",
      content: [{ type: "thinking", thinking: "use API_TOKEN=abc123 from /Users/someone/x" }],
    },
  });
  expect(claudeTurnLine(record)).toEqual([
    { kind: "step", at: "t", step: { type: "thinking", text: "use API_TOKEN=••• from ~/x" } },
  ]);
});

// The smallest PNG and a GIF header, as Claude keeps them: base64 image blocks.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const image = (media_type: string, data = PNG) => ({
  type: "image",
  source: { type: "base64", media_type, data },
});
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

test("Claude: the images a user attached ride on the message, those a tool gave back on its step", () => {
  const records = [
    user([{ type: "text", text: "[Image #1] what is this?" }, image("image/png")], {
      uuid: U1,
      timestamp: "t1",
    }),
    said(
      [
        use("a", "Read", { file_path: "/repo/shot.png" }),
        use("b", "Read", { file_path: "/repo/b.png" }),
      ],
      {
        uuid: "33333333-3333-4333-8333-333333333333",
        parentUuid: U1,
      },
    ),
    // Two results in one record: n runs over both, in order; the toolUseResult copy is not
    // counted, and a block Claude kept another way keeps its place without a thumbnail.
    user(
      [
        result("a", [{ type: "text", text: "read" }, image("image/png")]),
        result("b", [
          image("image/gif", "R0lGODlh"),
          { type: "image", source: { type: "url", url: "x" } },
          image("image/webp"),
        ]),
      ],
      { uuid: U2, toolUseResult: { type: "image", file: { base64: PNG } } },
    ),
  ];
  const parts = records.flatMap((r) => claudeTurnLine(line(r)));
  const [asked, answer] = assemble(parts, 10);
  expect(asked).toMatchObject({ role: "user", text: "[Image #1] what is this?" });
  expect(asked?.images).toEqual([{ line: U1, n: 0, mime: "image/png" }]);
  const steps = answer?.steps ?? [];
  expect(steps.map((s) => (s.type === "tool" ? s.images : null))).toEqual([
    [{ line: U2, n: 0, mime: "image/png" }],
    [
      { line: U2, n: 1, mime: "image/gif" },
      { line: U2, n: 3, mime: "image/webp" },
    ],
  ]);
  // The route reads the same block back; a line that only names the record as parent is not it.
  expect(claudeImage(line(records[2]), U2, 3)?.mime).toBe("image/webp");
  expect(claudeImage(line(records[2]), U2, 1)?.bytes.toString("base64")).toBe("R0lGODlh");
  expect(claudeImage(line(records[2]), U2, 2)).toBeNull();
  expect(claudeImage(line(records[2]), U2, 9)).toBeNull();
  expect(claudeImage(line(records[1]), U1, 0)).toBeNull();
  expect(claudeImage(line(records[0]), U1, 0)?.bytes.toString("base64")).toBe(PNG);
});

test("Claude: images alone make a message; joined messages keep every image, up to the cap", () => {
  const many = Array.from({ length: CONVERSATION.images + 2 }, () => image("image/png"));
  const parts = [
    user([image("image/jpeg")], { uuid: U1 }),
    user([{ type: "text", text: "and these" }, ...many], { uuid: U2 }),
    // A record without a uuid names nothing the route could find.
    user([{ type: "text", text: "no id" }, image("image/png")]),
  ].flatMap((r) => claudeTurnLine(line(r)));
  const [m] = assemble(parts, 10);
  expect(m?.text).toBe("and these\n\nno id");
  expect(m?.images).toHaveLength(CONVERSATION.images);
  expect(m?.images?.[0]).toEqual({ line: U1, n: 0, mime: "image/jpeg" });
  expect(m?.images?.[1]).toEqual({ line: U2, n: 0, mime: "image/png" });
});
