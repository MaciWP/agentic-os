import {
  CANVAS_MAX,
  type CanvasPoint,
  MAX_MEMBERS,
  type WorkspaceIntent,
} from "../../../shared/workspace.ts";
import { createStore } from "../../store.ts";
import { type CanvasLayout, FRAME, type Rect } from "./canvas-layout.ts";
import {
  moveTerminal,
  placeDeck,
  placeTile,
  readDecks,
  unplaceDeck,
  type Workspace,
} from "./decks.ts";
import { sendIntent } from "./workspace-sync.tsx";

// Moving cards and frames on the Canvas: a press becomes a drag past DRAG_START_PX, edges
// snap within SNAP_PX of the screen (Alt turns it off), and one intent goes on the drop,
// never during the drag. Shift+arrows move by KEY_STEP. Each drop can be undone in this tab.
export const DRAG_START_PX = 4;
export const SNAP_PX = 6;
export const KEY_STEP = 12;
// An arrow key → the step it moves a card, a frame or a note, as [x, y].
export const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
const GAP = 12;

// What is being moved, by how much in canvas units.
export type Drag = { kind: "card" | "frame"; id: string; dx: number; dy: number };

// The layout as it shows during a drag: only what moves gets a new rect, so the other cards
// keep theirs and are not drawn again.
export function shifted(l: CanvasLayout, d: Drag | null): CanvasLayout {
  if (!d || (!d.dx && !d.dy)) return l;
  const by = <T extends Rect>(r: T): T => ({ ...r, x: r.x + d.dx, y: r.y + d.dy });
  const deck = d.kind === "frame" ? d.id : null;
  return {
    ...l,
    frames: deck ? l.frames.map((f) => (f.id === deck ? by(f) : f)) : l.frames,
    cards: l.cards.map((c) =>
      (d.kind === "card" && c.id === d.id) || c.deck === deck ? by(c) : c,
    ),
  };
}

// The nearest line within `tol`, else the value itself.
const toLine = (v: number, lines: number[], tol: number) => {
  let best = v;
  let gap = tol;
  for (const line of lines)
    if (Math.abs(line - v) <= gap) {
      best = line;
      gap = Math.abs(line - v);
    }
  return best;
};

// A drag whose moved box lines up with another card's or frame's edge (or sits a gap beside
// it) within `tol` canvas units is pulled onto that line.
export function snapped(l: CanvasLayout, d: Drag, tol: number): Drag {
  const box =
    d.kind === "card" ? l.cards.find((c) => c.id === d.id) : l.frames.find((f) => f.id === d.id);
  if (!box) return d;
  const others: Rect[] =
    d.kind === "card"
      ? l.cards.filter((c) => c.id !== d.id)
      : l.frames.filter((f) => f.id !== d.id);
  // A frame snaps at the room the layout keeps around a moved one, so its neighbours stay put.
  const gap = d.kind === "frame" ? FRAME.space : GAP;
  const xs = others.flatMap((o) => [o.x, o.x + o.w + gap, o.x - box.w - gap]);
  const ys = others.flatMap((o) => [o.y, o.y + o.h + gap, o.y - box.h - gap]);
  const x = toLine(box.x + d.dx, xs, tol);
  const y = toLine(box.y + d.dy, ys, tol);
  return { ...d, dx: x - box.x, dy: y - box.y };
}

// A whole canvas unit inside the Canvas (from `min`, a frame's title or edge).
export const clamp = (v: number, min = 0) => Math.min(CANVAS_MAX, Math.max(min, Math.round(v)));
const inside = (r: Rect, p: CanvasPoint) =>
  p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
// The frame under `p`: the one drawn last is on top.
export const frameAt = <F extends Rect>(frames: readonly F[], p: CanvasPoint) =>
  frames.findLast((f) => inside(f, p));

// One change on the Canvas: what goes to the server, what shows here at once, and how to take
// it back while nothing else has moved it.
type Change = { intent: WorkspaceIntent; local: (s: Workspace) => Workspace };
export type Step = {
  changes: Change[];
  undo: Change[];
  // Whether the state still shows what this step left; if not, its undo would clobber a
  // move made since (here or on another device).
  still: (s: Workspace) => boolean;
};

const place = (deck: string, tile: string, at: CanvasPoint): Change => ({
  intent: { kind: "place", deck, tile, ...at },
  local: (s) => placeTile(s, deck, tile, at),
});
const placeFrame = (deck: string, at: CanvasPoint): Change => ({
  intent: { kind: "place-deck", deck, ...at },
  local: (s) => placeDeck(s, deck, at),
});
const unplace = (deck: string, only: { tile?: string; frame?: true } = {}): Change => ({
  intent: { kind: "unplace", deck, ...only },
  local: (s) => unplaceDeck(s, deck, only),
});
// A terminal into another Deck; the Deck open in the grid stays the one it was.
const move = (deck: string, tile: string): Change => ({
  intent: { kind: "move", deck, tile },
  local: (s) => ({ ...moveTerminal(s, tile, deck), activeId: s.activeId }),
});
const same = (a?: CanvasPoint, b?: CanvasPoint) => a?.x === b?.x && a?.y === b?.y;

// What a drop does: a card over another Deck's frame moves there; anywhere else it takes its
// place in its own frame (which grows to hold it). A frame takes its place on the Canvas.
// `over` is the pointer in canvas units; a move by keys has none and never changes Deck.
export function dropOf(
  l: CanvasLayout,
  d: Drag,
  over: CanvasPoint | null,
  s: Workspace,
): Step | null {
  if (d.kind === "frame") {
    const f = l.frames.find((x) => x.id === d.id);
    const deck = s.decks.find((m) => m.id === d.id);
    if (!f || !deck) return null;
    const at = { x: clamp(f.x + d.dx), y: clamp(f.y + d.dy) };
    if (deck.at && same(at, deck.at)) return null;
    return {
      changes: [placeFrame(deck.id, at)],
      undo: [deck.at ? placeFrame(deck.id, deck.at) : unplace(deck.id, { frame: true })],
      still: (now) => same(now.decks.find((m) => m.id === deck.id)?.at, at),
    };
  }
  const card = l.cards.find((c) => c.id === d.id);
  const home = card && l.frames.find((f) => f.id === card.deck);
  const from = card && s.decks.find((m) => m.id === card.deck);
  if (!card || !home || !from) return null;
  const before = from.pos?.[card.id];
  const target = over && frameAt(l.frames, over);
  if (target && target.id !== card.deck) {
    const to = target.id;
    return {
      changes: [move(to, card.id)],
      undo: [move(from.id, card.id), ...(before ? [place(from.id, card.id, before)] : [])],
      still: (now) => !!now.decks.find((m) => m.id === to)?.ids.includes(card.id),
    };
  }
  const at = {
    x: clamp(card.x + d.dx - home.x),
    // Never over the frame's title.
    y: clamp(card.y + d.dy - home.y, FRAME.head),
  };
  if (same(at, before) || same(at, { x: card.x - home.x, y: card.y - home.y })) return null;
  return {
    changes: [place(from.id, card.id, at)],
    undo: [before ? place(from.id, card.id, before) : unplace(from.id, { tile: card.id })],
    still: (now) => same(now.decks.find((m) => m.id === from.id)?.pos?.[card.id], at),
  };
}

// Every Deck back in the Canvas's own layout, undone by putting each place back.
export function arrangeAll(s: Workspace): Step | null {
  const placed = s.decks.filter((m) => m.at || m.pos);
  if (!placed.length) return null;
  return {
    changes: placed.map((m) => unplace(m.id)),
    undo: placed.flatMap((m) => [
      ...(m.at ? [placeFrame(m.id, m.at)] : []),
      ...Object.entries(m.pos ?? {}).map(([tile, at]) => place(m.id, tile, at)),
    ]),
    still: (now) =>
      placed.every((m) => {
        const d = now.decks.find((x) => x.id === m.id);
        return !d || (!d.at && !d.pos);
      }),
  };
}

// The steps this tab can undo, newest last. Browser only: another tab keeps its own.
const MAX_UNDO = 50;
export const canvasUndo = createStore<Step[]>([]);
const send = (changes: Change[]) => {
  for (const c of changes) sendIntent(c.intent, c.local);
};
// A step that did not show (the shared Decks had not loaded) has nothing to undo.
export function commit(step: Step) {
  send(step.changes);
  if (step.still(readDecks())) canvasUndo.update((all) => [...all.slice(-(MAX_UNDO - 1)), step]);
}
// "moved": something moved it since; "full": the Deck it came from has no room now. Either
// way nothing was undone (a refused move would leave its place to fail after it).
export function undoLast(): "done" | "empty" | "moved" | "full" {
  const step = canvasUndo.get().at(-1);
  if (!step) return "empty";
  canvasUndo.update((all) => all.slice(0, -1));
  const now = readDecks();
  if (!step.still(now)) return "moved";
  const back = step.undo[0]?.intent;
  if (
    back?.kind === "move" &&
    (now.decks.find((m) => m.id === back.deck)?.ids.length ?? 0) >= MAX_MEMBERS
  )
    return "full";
  send(step.undo);
  return "done";
}
