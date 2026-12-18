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

test("agents whose hook asks the very same thing, two or more, are grouped", () => {
  const question = { question: "Which database?", header: "", multiSelect: false, options: [] };
  const asks = (id: string, key: string) =>
    terminal({
      id,
      harness: "claude",
      agent: {
        sessionId: "s",
        state: "needs_you",
        asks: "question",
        ask: { kind: "question", id: `ask-${id}`, key, questions: [question] },
      },
    });
  const groups = sameQuestions([
    asks("1", "db"),
    asks("2", "db"),
    // The same words with other options: another ask.
    asks("3", "db-other-options"),
    // A decision in prose, or a dialog the hook did not bring, is answered one by one.
    terminal({
      id: "4",
      agent: { sessionId: "s", state: "needs_you", asks: "question", ask: { kind: "decision" } },
    }),
    terminal({ id: "5", agent: { sessionId: "s", state: "needs_you", asks: "permission" } }),
  ]);
  expect(groups).toEqual([
    {
      key: "db",
      ask: { kind: "question", id: "ask-1", key: "db", questions: [question] },
      members: [
        { id: "1", ask: "ask-1" },
        { id: "2", ask: "ask-2" },
      ],
    },
  ]);
});
