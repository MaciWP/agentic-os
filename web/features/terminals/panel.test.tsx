import { describe, expect, test } from "bun:test";
import { renderWith } from "../../test-render.tsx";
import {
  countKinds,
  goesAhead,
  PhasePill,
  phaseOf,
  rowText,
  standingLabel,
  standingOf,
  standingRank,
  subagentAsks,
  TerminalMarks,
  terminalHover,
  terminalState,
  waitWords,
} from "./panel.tsx";
import type { TerminalInfo } from "./queries.ts";
import { terminal } from "./test-fixtures.ts";

describe("rowText", () => {
  test("the user's name wins over the agent's title, then its last prompt, then the harness", () => {
    const agent = { sessionId: "s", state: null, title: "T", prompt: "p" } as const;
    expect(rowText(terminal({ name: "mine", agent }))).toBe("mine");
    expect(rowText(terminal({ agent }))).toBe("T");
    expect(rowText(terminal({ agent: { ...agent, title: undefined } }))).toBe("p");
    expect(rowText(terminal({}))).toBe("Claude");
  });

  test("the hover names the harness, the state and the last prompt", () => {
    const t = terminal({ agent: { sessionId: "s", state: "working", title: "Fix", prompt: "go" } });
    expect(terminalHover(t, "working")).toBe("Claude\nworking\nLast prompt: go");
  });
});

describe("TerminalMarks", () => {
  const marks = (t: TerminalInfo, needsYou: boolean) =>
    renderWith(<TerminalMarks t={t} needsYou={needsYou} state={terminalState(t, needsYou)} />);
  const agent = (over: Partial<NonNullable<TerminalInfo["agent"]>>) =>
    terminal({ agent: { sessionId: "s", state: "working", ...over } });

  test("the phase comes first, the harness as its logo with its name only in the title", async () => {
    const html = await marks(agent({ title: "Fix tabs" }), false);
    expect(html.indexOf('title="working"')).toBeLessThan(html.indexOf('title="Claude"'));
    expect(html).toContain('data-phase="working"');
    // It turns on the shared timer (web/motion.ts), never on an endless CSS loop.
    expect(html).toContain('data-spin=""');
    expect(html).not.toContain("animate-spin");
    expect(html).toContain('data-harness="claude"');
    expect(html).not.toContain(">Claude<");
  });

  test("each phase has its own colour and words", () => {
    const cases: [TerminalInfo, string, string][] = [
      [agent({}), "working", "working"],
      [agent({ state: "needs_you", asks: "question" }), "asks", "question"],
      [agent({ state: "needs_you", asks: "permission" }), "asks", "asks permission"],
      [agent({ state: "needs_you" }), "turn", "done"],
      [terminal({ harness: "shell" }), "running", "running"],
      [terminal({ state: "exited", exitCode: 0 }), "exited", "closed"],
      [terminal({ state: "exited", exitCode: 129 }), "exited", "closed"],
      [terminal({ state: "exited", exitCode: 2 }), "failed", "exited with code 2"],
      [terminal({ state: "failed" }), "failed", "error"],
      [terminal({ state: "lost" }), "failed", "lost"],
    ];
    for (const [t, key, label] of cases) expect(phaseOf(t)).toMatchObject({ key, label });
    // Closed shares the error's red, at the owner's choice; its words tell them apart.
    expect(phaseOf(terminal({ state: "exited" })).color).toBe(
      phaseOf(terminal({ state: "failed" })).color,
    );
    expect(new Set(cases.map(([t]) => phaseOf(t).color)).size).toBe(5);
  });

  test("a permission through the hook waits on the user, also a subagent's while the agent works", async () => {
    const permit = (sub: string | null) => ({
      id: "w",
      tool: "Bash",
      lead: "Run the tests",
      code: "bun test",
      clipped: false,
      sub,
      askId: "",
    });
    const sub = agent({ permits: [permit("Explore")] });
    expect(phaseOf(sub)).toMatchObject({ key: "asks", label: "subagent asks permission" });
    // Its own, before its state says so, or with a subagent's beside it: plainly a permission.
    expect(phaseOf(agent({ permits: [permit(null), permit("Explore")] })).label).toBe(
      "asks permission",
    );
    expect(
      phaseOf(agent({ state: "needs_you", asks: "permission", permits: [permit("Explore")] }))
        .label,
    ).toBe("asks permission");
    // Its own question with a subagent's permission beside it: still its question.
    expect(
      phaseOf(agent({ state: "needs_you", asks: "question", permits: [permit("Explore")] })),
    ).toMatchObject({ key: "asks", label: "question" });
    // Its pill follows: "Asks you", not "Permission", while its own question leads.
    const both = agent({ state: "needs_you", asks: "question", permits: [permit("Explore")] });
    expect(await renderWith(<PhasePill t={both} needsYou />)).not.toContain("Permission");
    expect(subagentAsks(sub)).toBe(true);
    expect(subagentAsks(agent({ permits: [permit(null), permit("Explore")] }))).toBe(false);
    expect(phaseOf(agent({ permits: [] })).key).toBe("working");
    // A terminal that ended keeps its end, whatever its agent last said.
    expect(phaseOf(terminal({ state: "exited", exitCode: 0, agent: sub.agent })).key).toBe(
      "exited",
    );
    // The chip names it, in the header and for a screen reader on a narrow one.
    const html = await renderWith(<PhasePill t={sub} needsYou />);
    expect(html).toContain('data-wait="asks"');
    expect(html).toContain("Permission");
    expect(html).not.toContain("Question");
    const question = agent({ state: "needs_you", asks: "question" });
    expect(await renderWith(<PhasePill t={question} needsYou />)).toContain("Question");
  });

  test("a terminal that needs the user pulses a few times; an ended one says so in words", async () => {
    const html = await marks(agent({ state: "needs_you" }), true);
    expect(html).toContain('data-phase="turn"');
    expect(html).toContain("motion-safe:animate-attention");
    expect(html).not.toContain("animate-pulse");
    expect(await marks(agent({ state: "needs_you" }), false)).not.toContain("animate-attention");
    expect(terminalState(terminal({ state: "exited" }), true)).toBe("closed · needs you");
  });

  test("an ended turn reads done while it waits, idle once seen", () => {
    const turn = agent({ state: "needs_you" });
    expect(terminalState(turn, true)).toBe("done");
    expect(terminalState(turn, false)).toBe("idle");
  });
});

describe("standingOf", () => {
  const needs = (asks?: "question" | "permission") =>
    ({ sessionId: "s", state: "needs_you", ...(asks && { asks }) }) as const;
  test("a question waits whether or not it was seen; a turn waits quietly once seen", () => {
    const none = new Set<string>();
    expect(standingOf(terminal({ agent: needs("question") }), none)).toEqual({
      group: "waits",
      kind: "asks",
      seen: false,
    });
    expect(standingOf(terminal({ agent: needs() }), new Set(["t1"]))).toMatchObject({
      kind: "turn",
      seen: false,
    });
    expect(standingOf(terminal({ agent: needs() }), none)).toMatchObject({
      kind: "turn",
      seen: true,
    });
  });
  test("a failure waits until seen, then it is done; a working agent and a shell run", () => {
    const failed = terminal({ state: "exited", exitCode: 1 });
    expect(standingOf(failed, new Set(["t1"]))).toMatchObject({ group: "waits", kind: "failed" });
    expect(standingOf(failed, new Set())).toEqual({ group: "done" });
    expect(
      standingOf(terminal({ agent: { sessionId: "s", state: "working" } }), new Set()),
    ).toEqual({ group: "runs", working: true });
    expect(standingOf(terminal({}), new Set())).toEqual({ group: "runs", working: false });
  });
  test("the rank puts a failure, then a question, then an unseen turn first", () => {
    const ranks = [
      { group: "done" },
      { group: "runs", working: false },
      { group: "waits", kind: "turn", seen: true },
      { group: "waits", kind: "asks", seen: false },
      { group: "runs", working: true },
      { group: "waits", kind: "failed", seen: false },
      { group: "waits", kind: "turn", seen: false },
    ] as const;
    expect(ranks.map(standingRank)).toEqual([6, 5, 3, 1, 4, 0, 2]);
  });
});

describe("standingLabel", () => {
  test("a turn nobody looked at is done; looked at, or never prompted, it is idle", () => {
    const turn = terminal({ agent: { sessionId: "s", state: "needs_you" } });
    expect(standingLabel(turn, new Set(["t1"]))).toBe("done");
    expect(standingLabel(turn, new Set())).toBe("idle");
  });
  test("every other state keeps its phase's words, seen or not", () => {
    const ask = terminal({ agent: { sessionId: "s", state: "needs_you", asks: "question" } });
    const closed = terminal({ state: "exited", exitCode: 0 });
    for (const waiting of [new Set<string>(), new Set(["t1"])]) {
      expect(standingLabel(ask, waiting)).toBe("question");
      expect(standingLabel(closed, waiting)).toBe("closed");
      expect(standingLabel(terminal({ state: "exited", exitCode: 1 }), waiting)).toBe(
        "exited with code 1",
      );
    }
  });
});

describe("waitWords", () => {
  test("names each kind in one order and drops the zeros", () => {
    expect(waitWords({ asks: 2, failed: 0, turn: 6 })).toBe("2 questions · 6 done");
    expect(waitWords({ asks: 1, failed: 1, turn: 1 })).toBe("1 question · 1 error · 1 done");
    expect(waitWords({ asks: 0, failed: 3, turn: 0 })).toBe("3 errors");
    expect(waitWords({ asks: 0, failed: 0, turn: 0 })).toBe("");
  });

  test("counts kinds one by one", () => {
    expect(waitWords(countKinds(["failed", "asks", "turn", "turn"]))).toBe(
      "1 question · 1 error · 2 done",
    );
  });
});

describe("goesAhead", () => {
  test("asks only while a turn runs, and a no stops it", () => {
    const asked: string[] = [];
    const answer = (yes: boolean) => (m: string) => {
      asked.push(m);
      return yes;
    };
    expect(goesAhead(false, "Cut the turn and stop?", answer(false))).toBe(true);
    expect(asked).toEqual([]);
    expect(goesAhead(true, "Cut the turn and stop?", answer(false))).toBe(false);
    expect(goesAhead(true, "Cut the turn and restart?", answer(true))).toBe(true);
    expect(asked).toEqual(["Cut the turn and stop?", "Cut the turn and restart?"]);
  });
});

describe("a hibernated agent", () => {
  const asleep = terminal({
    id: "h",
    harness: "claude",
    state: "hibernated",
    agent: { sessionId: "s", state: "needs_you" },
  });
  test("has its own quiet phase, and stands where an ended turn stands: it waits, it is no error", () => {
    expect(phaseOf(asleep)).toMatchObject({ key: "hibernated", label: "hibernated", icon: null });
    expect(standingOf(asleep, new Set())).toEqual({ group: "waits", kind: "turn", seen: true });
    expect(standingOf(asleep, new Set(["h"]))).toEqual({
      group: "waits",
      kind: "turn",
      seen: false,
    });
    expect(standingLabel(asleep, new Set())).toBe("hibernated");
  });
});
