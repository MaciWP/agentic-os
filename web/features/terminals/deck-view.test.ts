import { expect, test } from "bun:test";
import { type DeckSummary, summarize, withCrewWaits } from "./deck-view.tsx";
import { terminal } from "./test-fixtures.ts";

test("a crew's waiting decisions make its Deck wait like a question, with its line", () => {
  const quiet = {
    waits: { failed: 0, asks: 0, turn: 1 },
    loud: "turn",
    line: "done",
    hover: "Docs",
    lead: null,
    count: 0,
    rank: 5,
  } as unknown as DeckSummary;
  expect(withCrewWaits(quiet, { waiting: 0 })).toBe(quiet);
  expect(withCrewWaits(quiet, { waiting: 3, mentions: 1 }).line).toBe(
    "2 decisions · 1 mention wait for you",
  );
  expect(withCrewWaits(quiet, { waiting: 2 })).toMatchObject({
    waits: { failed: 0, asks: 2, turn: 1 },
    loud: "asks",
    line: "2 decisions wait for you",
    hover: "Docs\n2 decisions wait for you",
    // Filed with the questions, not among the Decks that run.
    count: 2,
    rank: 1,
  });
});

test("a Deck with only its number is named by what its terminal was last asked", () => {
  const t = terminal({
    id: "t1",
    harness: "codex",
    agent: { sessionId: null, state: "needs_you", prompt: "Fix the handoff." },
  });
  const deck = { id: "deck-8", name: "Deck 8", ids: ["t1"], layout: null };
  const v = summarize(deck, ["t1"], [t], new Set(), null, new Map(), new Map(), undefined);
  expect(v.text).toBe("Fix the handoff.");
  // A name the user gave wins over it.
  expect(
    summarize(
      { ...deck, name: "Handoff" },
      ["t1"],
      [t],
      new Set(),
      null,
      new Map(),
      new Map(),
      undefined,
    ).text,
  ).toBe("Handoff");
});
