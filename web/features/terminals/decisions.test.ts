import { expect, test } from "bun:test";
import type { AgentAskData } from "../../../shared/agent-asks.ts";
import { askLine, decides, decisionList, nextAfter, stepFrom } from "./decisions.ts";
import { waitCount } from "./panel.tsx";
import type { TerminalInfo } from "./queries.ts";
import { terminal } from "./test-fixtures.ts";

const at = (min: number) => `2026-11-18T10:${String(min).padStart(2, "0")}:00Z`;
const asking = (id: string, min: number, over: Partial<NonNullable<TerminalInfo["agent"]>> = {}) =>
  terminal({
    id,
    lastOutputAt: at(min),
    agent: { sessionId: "s", state: "needs_you", asks: "question", ...over },
  });
const question = (id: string): AgentAskData => ({
  kind: "question",
  id: `ask-${id}`,
  key: "k",
  questions: [
    {
      question: "Which?",
      header: "",
      multiSelect: false,
      options: [{ label: "A", description: "" }],
    },
  ],
});

test("an asking agent decides; a finished turn, a working one and a shell do not", () => {
  expect(decides(asking("a", 1))).toBe(true);
  expect(decides(asking("p", 1, { asks: "permission" }))).toBe(true);
  expect(decides(asking("d", 1, { ask: { kind: "decision" } }))).toBe(true);
  expect(decides(terminal({ agent: { sessionId: "s", state: "needs_you" } }))).toBe(false);
  expect(decides(terminal({ agent: { sessionId: "s", state: "working" } }))).toBe(false);
  expect(decides(terminal({ harness: "shell" }))).toBe(false);
  // Its hook's question decides while the transcript still reads working.
  const early = terminal({ agent: { sessionId: "s", state: "working", ask: question("w") } });
  expect(decides(early)).toBe(true);
  // A permission only a subagent asks has no dialog on the agent's screen: it waits, on its
  // card in the tile, and the Canvas grows no card to answer it with keys.
  const permit = { id: "w", tool: "Bash", lead: "", code: "ls", clipped: false, askId: "" };
  const working = { sessionId: "s", state: "working" } as const;
  expect(
    decides(terminal({ agent: { ...working, permits: [{ ...permit, sub: "Explore" }] } })),
  ).toBe(false);
  expect(decides(terminal({ agent: { ...working, permits: [{ ...permit, sub: null }] } }))).toBe(
    true,
  );
  expect(decides(asking("q", 1, { permits: [{ ...permit, sub: "Explore" }] }))).toBe(true);
  // An ended terminal asks nothing, whatever its last agent state said.
  expect(
    decides(
      terminal({
        state: "exited",
        agent: { sessionId: "s", state: "needs_you", asks: "question" },
      }),
    ),
  ).toBe(false);
});

test("the list goes newest first, by when each one last wrote", () => {
  const list = decisionList([
    asking("old", 1),
    terminal({ id: "shell" }),
    asking("new", 9),
    asking("mid", 5),
  ]);
  expect(list.map((t) => t.id)).toEqual(["new", "mid", "old"]);
});

test("the count of asks equals the list, on the same snapshot", () => {
  const ts = [asking("a", 1), asking("b", 2, { asks: "permission" }), terminal({ id: "c" })];
  const waiting = new Set(ts.map((t) => t.id));
  expect(decisionList(ts).length).toBe(waitCount(ts, waiting).asks);
});

test("what it asks reads as one plain line with its kind", () => {
  const plan = asking("p", 1, { ask: { kind: "plan", id: "x", key: "k", plan: "# P" } });
  expect(askLine(plan)).toEqual({ kind: "Plan to approve", text: "Approve the plan?" });
  expect(askLine(asking("q", 1, { ask: question("q") }))).toEqual({
    kind: "Question",
    text: "Which?",
  });
  const prose = asking("d", 1, {
    ask: { kind: "decision" },
    lastMessage: "Which: **route** or `tests`?",
  });
  expect(askLine(prose)).toEqual({ kind: "Decision in prose", text: "Which: route or tests?" });
});

test("after an answer: the one below, the one above at the end, none when it was the last", () => {
  const list = decisionList([asking("a", 3), asking("b", 2), asking("c", 1)]);
  expect(nextAfter(list, "a")).toBe("b");
  expect(nextAfter(list, "b")).toBe("c");
  expect(nextAfter(list, "c")).toBe("b");
  expect(nextAfter(list.slice(0, 1), "a")).toBeNull();
  // Already gone from the list: the first.
  expect(nextAfter(list, "x")).toBe("a");
  // A group answered together: past all of it, never to another of its agents.
  expect(nextAfter(list, "a", new Set(["a", "b"]))).toBe("c");
  expect(nextAfter(list, "c", new Set(["b", "c"]))).toBe("a");
  expect(nextAfter(list, "a", new Set(["a", "b", "c"]))).toBeNull();
});

test("J and K step through the list, wrapping", () => {
  const list = decisionList([asking("a", 3), asking("b", 2), asking("c", 1)]);
  expect(stepFrom(list, "a", 1)).toBe("b");
  expect(stepFrom(list, "c", 1)).toBe("a");
  expect(stepFrom(list, "a", -1)).toBe("c");
  expect(stepFrom(list, null, 1)).toBe("a");
  expect(stepFrom([], "a", 1)).toBeNull();
});
