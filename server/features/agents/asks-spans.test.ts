import { describe, expect, test } from "bun:test";
import { AskOpenBody } from "../../../shared/agent-asks.ts";
import type { Span } from "../usage/spans.ts";
import { AgentAsks } from "./asks.ts";

// Permission waits recorded as wait_permit spans (agent_spans, ADR 0008).

const permit = (over: Record<string, unknown> = {}) =>
  AskOpenBody.parse({
    sessionId: "s1",
    tool: "Bash",
    input: { command: "rm -r build", description: "Clean" },
    askId: "run-1",
    ...over,
  });
const recorder = () => {
  const spans: Span[] = [];
  return { spans, record: (s: Span) => spans.push(s) };
};

describe("wait_permit spans", () => {
  test("a permission opens a span and the page's answer closes it, with no input text", async () => {
    const { spans, record } = recorder();
    let asking: boolean | undefined;
    const asks = new AgentAsks(() => asking, undefined, record);
    const pending = asks.open("t1", permit(), new AbortController().signal);
    const id = asks.permitsOf("t1")[0]?.id ?? "";
    expect(asks.answer(id, { permit: false })).toBe("ok");
    await pending;
    expect(spans.map((s) => [s.id, s.kind, s.terminalId, s.outcome, s.endedAt === null])).toEqual([
      ["ask:run-1", "wait_permit", "t1", "open", true],
      ["ask:run-1", "wait_permit", "t1", "declined", false],
    ]);
    expect(spans[1]?.startedAt).toBe(spans[0]?.startedAt);
    expect(JSON.stringify(spans)).not.toContain("rm -r");
  });

  test("Claude leaving its dialog closes it as answered in the terminal; the hook going, as gone", () => {
    const { spans, record } = recorder();
    let asking: boolean | undefined = true;
    const asks = new AgentAsks(() => asking, undefined, record);
    void asks.open("t1", permit(), new AbortController().signal);
    asking = false;
    asks.sync();
    const hook = new AbortController();
    void asks.open("t1", permit({ askId: "" }), hook.signal);
    hook.abort();
    expect(spans.map((s) => s.outcome)).toEqual(["open", "terminal", "open", "gone"]);
    expect(spans[2]?.id).toMatch(/^s1::Bash:\d+$/);
  });

  test("questions and plans are not recorded, and a failing store does not hold the answer", async () => {
    const asks = new AgentAsks(undefined, undefined, () => {
      throw new Error("disk full");
    });
    const pending = asks.open(
      "t1",
      AskOpenBody.parse({
        sessionId: "s1",
        tool: "AskUserQuestion",
        input: { questions: [{ question: "Q?", options: [{ label: "A" }, { label: "B" }] }] },
      }),
      new AbortController().signal,
    );
    const p = asks.open("t1", permit(), new AbortController().signal);
    expect(await pending).toBeNull();
    const id = asks.permitsOf("t1")[0]?.id ?? "";
    expect(asks.answer(id, { permit: true })).toBe("ok");
    expect(await p).toEqual({ behavior: "allow" });
  });
});
