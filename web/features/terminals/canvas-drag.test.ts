import { afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import type { WorkspaceCommand } from "../../../shared/workspace.ts";
import {
  arrangeAll,
  canvasUndo,
  commit,
  dropOf,
  shifted,
  snapped,
  undoLast,
} from "./canvas-drag.ts";
import { type CanvasDeck, canvasLayout } from "./canvas-layout.ts";
import { type DeckState, placeTile, readDecks, type Workspace, writeMembership } from "./decks.ts";
import { workspaceSync } from "./workspace-sync.tsx";

const deck = (id: string, ids: string[], more: Partial<DeckState> = {}): DeckState => ({
  id,
  name: id.toUpperCase(),
  ids,
  layout: null,
  ...more,
});
const ws = (...decks: DeckState[]): Workspace => ({ version: 1, activeId: "a", decks });
const layoutOf = (s: Workspace) =>
  canvasLayout([
    {
      key: "",
      decks: s.decks.map(
        (m): CanvasDeck => ({
          id: m.id,
          cards: m.ids,
          ...(m.at && { at: m.at }),
          ...(m.pos && { pos: m.pos }),
        }),
      ),
    },
  ]);

test("during a drag only what moves gets a new rect", () => {
  const l = layoutOf(ws(deck("a", ["1", "2"]), deck("b", ["3"])));
  const card = shifted(l, { kind: "card", id: "1", dx: 10, dy: 5 });
  expect(card.cards[1]).toBe(l.cards[1] as never);
  expect(card.cards[0]).toMatchObject({ x: (l.cards[0]?.x ?? 0) + 10 });
  // A frame takes its cards with it, and leaves the other Deck's alone.
  const frame = shifted(l, { kind: "frame", id: "a", dx: 0, dy: 50 });
  expect(frame.cards.slice(0, 2).map((c) => c.y)).toEqual(l.cards.slice(0, 2).map((c) => c.y + 50));
  expect(frame.cards[2]).toBe(l.cards[2] as never);
  expect(shifted(l, null)).toBe(l);
});

test("a card near another card's edge snaps onto it, within the tolerance only", () => {
  const l = layoutOf(ws(deck("a", ["1", "2"])));
  const second = l.cards[1];
  const first = l.cards[0];
  if (!first || !second) throw new Error("no cards");
  // Dragged so its left edge lands 3 units from the first card's: pulled onto it.
  const dx = first.x + 3 - second.x;
  expect(snapped(l, { kind: "card", id: "2", dx, dy: 0 }, 6).dx).toBe(first.x - second.x);
  // 20 units away: left where it was dropped.
  const far = first.x + 20 - second.x;
  expect(snapped(l, { kind: "card", id: "2", dx: far, dy: 200 }, 6).dx).toBe(far);
});

test("a card dropped in its own frame takes a place there, never over the title nor off the Canvas", () => {
  const s = ws(deck("a", ["1"]));
  const l = layoutOf(s);
  const step = dropOf(l, { kind: "card", id: "1", dx: 100, dy: -500 }, null, s);
  expect(step?.changes.map((c) => c.intent)).toEqual([
    { kind: "place", deck: "a", tile: "1", x: 112, y: 36 },
  ]);
  // Undone: back to its slot.
  expect(step?.undo.map((c) => c.intent)).toEqual([{ kind: "unplace", deck: "a", tile: "1" }]);
  // Shown here at once, and its undo knows it still holds.
  const after = step?.changes[0]?.local(s);
  expect(after?.decks[0]?.pos).toEqual({ "1": { x: 112, y: 36 } });
  expect(after && step?.still(after)).toBe(true);
  expect(step?.still(s)).toBe(false);
});

test("a card dropped on another Deck's frame moves there; its undo moves it back to its place", () => {
  const s = ws(deck("a", ["1"], { pos: { "1": { x: 40, y: 50 } } }), deck("b", ["2"]));
  const l = layoutOf(s);
  const b = l.frames.find((f) => f.id === "b");
  if (!b) throw new Error("no frame");
  const step = dropOf(l, { kind: "card", id: "1", dx: 0, dy: 0 }, { x: b.x + 5, y: b.y + 5 }, s);
  expect(step?.changes.map((c) => c.intent)).toEqual([{ kind: "move", deck: "b", tile: "1" }]);
  expect(step?.undo.map((c) => c.intent)).toEqual([
    { kind: "move", deck: "a", tile: "1" },
    { kind: "place", deck: "a", tile: "1", x: 40, y: 50 },
  ]);
  const after = step?.changes[0]?.local(s);
  // The open Deck stays; the place it had goes with it.
  expect(after?.activeId).toBe("a");
  expect(after?.decks[0]?.pos).toBeUndefined();
  expect(after?.decks[1]?.ids).toEqual(["2", "1"]);
});

test("a frame dropped takes its place on the Canvas; dropped where it is, nothing goes", () => {
  const s = ws(deck("a", ["1"]), deck("b", []));
  const l = layoutOf(s);
  const step = dropOf(l, { kind: "frame", id: "b", dx: 30.4, dy: 10.6 }, null, s);
  const b = l.frames.find((f) => f.id === "b");
  expect(step?.changes.map((c) => c.intent)).toEqual([
    {
      kind: "place-deck",
      deck: "b",
      x: Math.round((b?.x ?? 0) + 30.4),
      y: Math.round((b?.y ?? 0) + 10.6),
    },
  ]);
  expect(step?.undo.map((c) => c.intent)).toEqual([{ kind: "unplace", deck: "b", frame: true }]);
  const placed = ws(deck("a", ["1"], { at: { x: 0, y: 0 } }));
  expect(
    dropOf(layoutOf(placed), { kind: "frame", id: "a", dx: 0.2, dy: 0 }, null, placed),
  ).toBeNull();
});

test("Arrange gives every Deck back to the layout, and its undo puts each place back", () => {
  const s = ws(
    deck("a", ["1"], { at: { x: 900, y: 0 }, pos: { "1": { x: 20, y: 40 } } }),
    deck("b", ["2"]),
  );
  const step = arrangeAll(s);
  expect(step?.changes.map((c) => c.intent)).toEqual([{ kind: "unplace", deck: "a" }]);
  expect(step?.undo.map((c) => c.intent)).toEqual([
    { kind: "place-deck", deck: "a", x: 900, y: 0 },
    { kind: "place", deck: "a", tile: "1", x: 20, y: 40 },
  ]);
  expect(arrangeAll(ws(deck("a", ["1"])))).toBeNull();
});

// The undo stack against the real store: the server answers 500, so what shows stays as sent.
const posted: WorkspaceCommand[] = [];
let fetchSpy: Mock<typeof fetch>;
const tick = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const intents = () => posted.map((c) => c.action.kind === "intent" && c.action.intent);
const start = ws(deck("a", ["1"]));
const loaded = (yes: boolean) =>
  workspaceSync.set({
    ready: yes,
    sending: 0,
    error: null,
    unconfirmed: [],
    remote: yes ? { revision: 1, decks: [{ id: "a", name: "A", ids: ["1"] }], blocks: [] } : null,
  });
const dropDown = (s: Workspace) =>
  dropOf(layoutOf(s), { kind: "card", id: "1", dx: 0, dy: 300 }, null, s);
beforeEach(() => {
  posted.length = 0;
  canvasUndo.set([]);
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
    _url: string,
    init?: RequestInit,
  ) => {
    posted.push(JSON.parse(String(init?.body)) as WorkspaceCommand);
    return new Response("{}", { status: 500 });
  }) as unknown as typeof fetch);
  writeMembership(() => start);
  loaded(true);
});
afterEach(async () => {
  await tick();
  fetchSpy.mockRestore();
  canvasUndo.set([]);
  loaded(false);
  writeMembership(() => ({
    version: 1,
    activeId: "deck-1",
    decks: [{ id: "deck-1", name: "Deck 1", ids: [], layout: null }],
  }));
});

test("⌘Z takes back the last move; with nothing left it says so", async () => {
  const step = dropDown(readDecks());
  if (!step) throw new Error("no step");
  commit(step);
  expect(readDecks().decks[0]?.pos?.["1"]).toBeTruthy();
  expect(undoLast()).toBe("done");
  expect(readDecks().decks[0]?.pos).toBeUndefined();
  await tick();
  expect(intents()).toEqual([
    ...step.changes.map((c) => c.intent),
    { kind: "unplace", deck: "a", tile: "1" },
  ]);
  expect(undoLast()).toBe("empty");
});

test("⌘Z after a move from elsewhere leaves it there and sends nothing", async () => {
  const step = dropDown(readDecks());
  if (!step) throw new Error("no step");
  commit(step);
  // Another tab's place arrives.
  writeMembership((s) => placeTile(s, "a", "1", { x: 600, y: 600 }));
  expect(undoLast()).toBe("moved");
  expect(readDecks().decks[0]?.pos).toEqual({ "1": { x: 600, y: 600 } });
  await tick();
  expect(intents()).toEqual([...step.changes.map((c) => c.intent)]);
  // The step is gone: a second ⌘Z does not try it again.
  expect(undoLast()).toBe("empty");
});

test("⌘Z of a move to another Deck whose old Deck filled since sends nothing", async () => {
  writeMembership(() => ws(deck("a", ["1"]), deck("b", [])));
  const s = readDecks();
  const l = layoutOf(s);
  const b = l.frames.find((f) => f.id === "b");
  if (!b) throw new Error("no frame");
  const step = dropOf(l, { kind: "card", id: "1", dx: 0, dy: 0 }, { x: b.x + 5, y: b.y + 5 }, s);
  if (!step) throw new Error("no step");
  commit(step);
  writeMembership((w) => ({
    ...w,
    decks: w.decks.map((m) =>
      m.id === "a" ? { ...m, ids: ["c:1", "c:2", "c:3", "c:4", "c:5", "c:6"] } : m,
    ),
  }));
  expect(undoLast()).toBe("full");
  await tick();
  expect(intents()).toEqual(step.changes.map((c) => c.intent));
});

test("a move made before the shared Decks load leaves nothing to undo", () => {
  loaded(false);
  const step = dropDown(readDecks());
  if (!step) throw new Error("no step");
  commit(step);
  expect(readDecks().decks[0]?.pos).toBeUndefined();
  expect(canvasUndo.get()).toEqual([]);
});

test("a frame snapped beside another sits at the room the layout keeps: its neighbour stays", () => {
  const decks = (at?: { x: number; y: number }): CanvasDeck[] => [
    { id: "b", cards: ["1", "2"] },
    { id: "a", cards: ["3"], ...(at && { at }) },
  ];
  const l = canvasLayout([{ key: "x", decks: decks({ x: 2000, y: 600 }) }]);
  const a = l.frames.find((f) => f.id === "a");
  const b = l.frames.find((f) => f.id === "b");
  if (!a || !b) throw new Error("no frames");
  // Dropped 5 units off the spot right of B and level with it: pulled onto that spot.
  const want = { x: b.x + b.w + 28, y: b.y };
  const d = snapped(l, { kind: "frame", id: "a", dx: want.x + 5 - a.x, dy: want.y - a.y }, 8);
  expect({ x: a.x + d.dx, y: a.y + d.dy }).toEqual(want);
  const after = canvasLayout([{ key: "x", decks: decks(want) }]);
  expect(after.frames.find((f) => f.id === "b")).toEqual(b);
});
