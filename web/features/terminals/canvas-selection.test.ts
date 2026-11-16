import { expect, test } from "bun:test";
import {
  clearSelection,
  lassoed,
  sameQuestions,
  selection,
  toggleSelected,
} from "./canvas-selection.ts";
import { terminal } from "./test-fixtures.ts";

const card = (id: string, x: number, y: number) => ({ id, x, y, w: 100, h: 50 });

test("a lasso picks every card it touches, drawn in any direction", () => {
  const cards = [card("a", 0, 0), card("b", 200, 0), card("c", 0, 200)];
  expect(lassoed(cards, { x: 50, y: 25 }, { x: 250, y: 30 })).toEqual(["a", "b"]);
  expect(lassoed(cards, { x: 250, y: 30 }, { x: 50, y: 25 })).toEqual(["a", "b"]);
  // A lasso between the cards touches none.
  expect(lassoed(cards, { x: 120, y: 60 }, { x: 180, y: 190 })).toEqual([]);
});

test("S puts a card in the selection and takes it out again", () => {
  clearSelection();
  toggleSelected("a");
  toggleSelected("b");
  toggleSelected("a");
  expect([...selection.get()]).toEqual(["b"]);
  clearSelection();
});

test("only Claude agents with the very same ask, two or more, are grouped", () => {
  const asks = (id: string, askKey: string, harness: "claude" | "codex" = "claude") =>
    terminal({
      id,
      harness,
      agent: {
        sessionId: "s",
        state: "needs_you",
        asks: "question",
        question: "Which database?",
        askKey,
      },
    });
  const groups = sameQuestions([
    asks("1", "db"),
    asks("2", "db"),
    // The same words with other options: another ask.
    asks("3", "db-other-options"),
    asks("4", "db", "codex"),
    terminal({ id: "5", agent: { sessionId: "s", state: "needs_you", asks: "permission" } }),
  ]);
  expect(groups).toEqual([{ askKey: "db", question: "Which database?", ids: ["1", "2"] }]);
});
