import { expect, test } from "bun:test";
import { panelSteps } from "./canvas-panel.ts";

const { rest, leave, blur } = panelSteps;

test("a rest of the pointer opens a card's panel, unless the focus is typing in the open one", () => {
  expect(rest(null, "a", false)).toEqual({ id: "a", by: "hover" });
  // The latest wins: a rest on b takes the panel from the focused a.
  expect(rest({ id: "a", by: "focus" }, "b", false)).toEqual({ id: "b", by: "hover" });
  // Typing in a's panel: the pointer moves nothing.
  expect(rest({ id: "a", by: "focus" }, "b", true)).toEqual({ id: "a", by: "focus" });
});

test("the pointer leaving gives the panel back to the focused card, or closes it", () => {
  expect(leave({ id: "b", by: "hover" }, "a")).toEqual({ id: "a", by: "focus" });
  expect(leave({ id: "b", by: "hover" }, null)).toBeNull();
  // A panel the focus opened stays when the pointer leaves.
  const held = { id: "a", by: "focus" } as const;
  expect(leave(held, "a")).toBe(held);
});

test("the focus leaving closes only the panel it opened for that card", () => {
  expect(blur({ id: "a", by: "focus" }, "a")).toBeNull();
  const hovered = { id: "a", by: "hover" } as const;
  expect(blur(hovered, "a")).toBe(hovered);
  const other = { id: "b", by: "focus" } as const;
  expect(blur(other, "a")).toBe(other);
});
