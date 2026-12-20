import { describe, expect, test } from "bun:test";
import { ClaudeState, claudeLines } from "./claude.ts";
import { type CodexState, codexLines } from "./codex.ts";
import { askOutcome, starterOf } from "./spans.ts";

const file = { sessionId: "s1", agent: "" };
const cli = {
  isSidechain: false,
  entrypoint: "cli",
  cwd: "/r",
  gitBranch: "main",
  sessionId: "s1",
};
const line = (o: object) => JSON.stringify({ ...cli, ...o });

const prompt = (uuid: string, at: string, extra: object = {}) =>
  line({ type: "user", uuid, timestamp: at, message: { role: "user", content: "hola" }, ...extra });
const ask = (id: string, at: string, name = "AskUserQuestion") =>
  line({
    type: "assistant",
    uuid: `a-${id}`,
    timestamp: at,
    message: {
      id: `m-${id}`,
      model: "claude-opus-5-5",
      content: [{ type: "tool_use", id, name, input: { questions: [] } }],
    },
  });
const result = (id: string, at: string, isError: boolean, text: string) =>
  line({
    type: "user",
    uuid: `r-${id}`,
    timestamp: at,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: text }],
    },
  });
const turnEnd = (uuid: string, at: string, ms: number) =>
  line({ type: "system", subtype: "turn_duration", durationMs: ms, uuid, timestamp: at });
const boundary = (uuid: string, at: string, trigger = "auto") =>
  line({
    type: "system",
    subtype: "compact_boundary",
    uuid,
    timestamp: at,
    compactMetadata: { trigger, preTokens: 270_000, postTokens: 40_000, durationMs: 60_000 },
  });
const idle = (uuid: string, at: string) =>
  line({
    type: "system",
    subtype: "informational",
    uuid,
    timestamp: at,
    content: "Compacted while idle, before the prompt cache expired",
    tag: "compacted_while_away",
  });

const spansOf = (lines: string[], state = ClaudeState.parse({ cwd: "", branch: "" })) =>
  claudeLines(lines, file, state).spans ?? [];

describe("claude spans", () => {
  test("a question opens, then closes with its answer's time and class", () => {
    const spans = spansOf([
      ask("t1", "2026-12-01T10:00:00.000Z"),
      result("t1", "2026-12-01T10:03:51.000Z", false, "Your questions have been answered: secret"),
    ]);
    expect(spans.map((s) => [s.kind, s.endedAt, s.outcome])).toEqual([
      ["wait_question", null, "open"],
      ["wait_question", "2026-12-01T10:03:51.000Z", "answered"],
    ]);
    expect(spans[1]?.startedAt).toBe("2026-12-01T10:00:00.000Z");
    expect(JSON.stringify(spans)).not.toContain("secret");
  });

  test("a question answered in a later read is paired through the saved state", () => {
    let state = ClaudeState.parse({ cwd: "", branch: "" });
    spansOf([ask("t2", "2026-12-01T10:00:00.000Z", "ExitPlanMode")], state);
    state = ClaudeState.parse(JSON.parse(JSON.stringify(state)));
    const spans = spansOf(
      [result("t2", "2026-12-01T11:00:00.000Z", true, "The user doesn't want to proceed")],
      state,
    );
    expect(spans).toMatchObject([
      { kind: "wait_plan", startedAt: "2026-12-01T10:00:00.000Z", outcome: "declined" },
    ]);
    expect(state.spans?.open).toEqual([]);
  });

  test("a result read for spans alone does not reach the usage rows", () => {
    const out = claudeLines(
      [
        ask("t3", "2026-12-01T10:00:00.000Z"),
        result("t3", "2026-12-01T10:01:00.000Z", false, "ok"),
      ],
      file,
      ClaudeState.parse({ cwd: "", branch: "" }),
    );
    expect(out.events.filter((e) => e.kind === "turn")).toEqual([]);
  });

  test("a turn takes its time from turn_duration and its starter from the prompt at its start", () => {
    const courier = { origin: { kind: "plugin", name: "courier" } };
    const spans = spansOf([
      // Left without a turn: the user interrupted it.
      prompt("p0", "2026-12-01T09:50:00.000Z"),
      prompt("p1", "2026-12-01T10:00:00.000Z", courier),
      // Typed while the turn ran: queued, it does not start it.
      prompt("p2", "2026-12-01T10:00:30.000Z"),
      turnEnd("d1", "2026-12-01T10:01:30.000Z", 90_000),
      prompt("p3", "2026-12-01T10:05:00.000Z"),
      turnEnd("d2", "2026-12-01T10:05:10.000Z", 10_000),
    ]);
    expect(spans.map((s) => [s.kind, s.startedAt, s.starter, s.n1])).toEqual([
      ["turn", "2026-12-01T10:00:00.000Z", "agent", 1],
      ["turn", "2026-12-01T10:05:00.000Z", "user", 0],
    ]);
  });

  test("an auto compaction followed by the idle notice is idle; a manual one stays manual", () => {
    const spans = spansOf([
      boundary("c1", "2026-12-01T10:01:00.000Z"),
      idle("n1", "2026-12-01T10:01:00.500Z"),
      boundary("c2", "2026-12-01T11:00:00.000Z"),
      boundary("c3", "2026-12-01T12:00:00.000Z", "manual"),
      idle("n2", "2026-12-01T12:00:01.000Z"),
    ]);
    expect(spans.map((s) => [s.id, s.outcome, s.startedAt])).toEqual([
      ["c1", "auto", "2026-12-01T10:00:00.000Z"],
      ["c1", "idle", "2026-12-01T10:00:00.000Z"],
      ["c2", "auto", "2026-12-01T10:59:00.000Z"],
      ["c3", "manual", "2026-12-01T11:59:00.000Z"],
    ]);
    expect(spans[0]).toMatchObject({ n1: 270_000, n2: 40_000 });
  });

  test("a notice long after the compaction is not about it", () => {
    const spans = spansOf([
      boundary("c1", "2026-12-01T10:01:00.000Z"),
      idle("n1", "2026-12-01T10:02:00.000Z"),
    ]);
    expect(spans.map((s) => s.outcome)).toEqual(["auto"]);
  });

  test("a subagent's spans carry its id", () => {
    const out = claudeLines(
      [boundary("c1", "2026-12-01T10:01:00.000Z")],
      { sessionId: "s1", agent: "a7" },
      ClaudeState.parse({ cwd: "", branch: "" }),
    );
    expect(out.spans?.[0]?.agentId).toBe("a7");
  });
});

describe("classes", () => {
  test("how a question ended", () => {
    expect(askOutcome(false, "anything")).toBe("answered");
    expect(askOutcome(true, "The user doesn't want to proceed with this")).toBe("declined");
    expect(askOutcome(true, "PreToolUse:ExitPlanMode hook error: gate")).toBe("denied");
    expect(askOutcome(true, "You are in a crew: the user does not watch")).toBe("denied");
    expect(askOutcome(true, [{ type: "text", text: "[Tool call interrupted: x]" }])).toBe(
      "interrupted",
    );
    expect(askOutcome(true, "boom")).toBe("error");
  });

  test("who sent a prompt", () => {
    const user = { type: "user", message: { content: "hola" } };
    expect(starterOf(user)).toBe("user");
    expect(starterOf({ ...user, origin: { kind: "human" } })).toBe("user");
    expect(starterOf({ ...user, origin: { kind: "peer" } })).toBe("agent");
    expect(starterOf({ ...user, origin: { kind: "task-notification" } })).toBe("system");
    expect(
      starterOf({ type: "user", message: { content: "[Agentic OS message 1 from 2] x" } }),
    ).toBe("agent");
    expect(starterOf({ ...user, isMeta: true })).toBeNull();
  });
});

describe("codex spans", () => {
  const state = (): CodexState => ({
    sessionId: "",
    cwd: "",
    branch: "",
    model: "",
    records: false,
  });
  const meta = JSON.stringify({
    timestamp: "2026-12-01T10:00:00.000Z",
    type: "session_meta",
    payload: { id: "c1", cwd: "/r" },
  });
  const done = (payload: object) =>
    JSON.stringify({
      timestamp: "2026-12-01T10:08:00.000Z",
      type: "event_msg",
      payload: { type: "task_complete", turn_id: "t1", ...payload },
    });

  test("task_complete gives the turn's ends", () => {
    const out = codexLines(
      [meta, done({ started_at: 1796464546, completed_at: 1796465025 })],
      state(),
    );
    expect(out.spans).toMatchObject([
      {
        harness: "codex",
        id: "t1",
        sessionId: "c1",
        kind: "turn",
        startedAt: new Date(1796464546_000).toISOString(),
        endedAt: new Date(1796465025_000).toISOString(),
        outcome: "done",
      },
    ]);
  });

  test("an error turn without ends falls back on the line time and duration", () => {
    const out = codexLines([meta, done({ duration_ms: 60_000, error: { message: "x" } })], state());
    expect(out.spans).toMatchObject([
      {
        startedAt: "2026-12-01T10:07:00.000Z",
        endedAt: "2026-12-01T10:08:00.000Z",
        outcome: "error",
      },
    ]);
  });
});
