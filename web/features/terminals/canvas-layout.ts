// Where the canvas puts things, in its own units, and how its camera moves: pure, so the
// tests check it without a browser.

// A terminal's card. Its size never changes with the zoom: only what it shows does.
export const CARD = { w: 248, h: 140 };
// A note as drawn without a status line (canvas-summary.e2e.ts measures it): the camera and a
// summary's place keep this much clear. A note showing its status or a "Not saved" line grows
// past it, so a summary placed below one may touch that line. The point it is dropped at is its
// top-left corner's.
export const NOTE = { w: 200, h: 168 };
const GAP = 12;
// Inside a Deck's frame: its edge, and its title over the cards.
const PAD = 12;
const HEAD = 36;
// A block's band: its title, the room between Decks, and between bands.
const BAND_HEAD = 40;
const SPACE = 28;
const BAND_GAP = 48;
// A band wraps its Decks past this width.
const ROW = 1720;

export type Rect = { x: number; y: number; w: number; h: number };
type Point = { x: number; y: number };
export type CanvasDeck = {
  id: string;
  cards: string[];
  // Where the user put the frame, and cards inside it (from its top left); none: laid out here.
  at?: Point;
  pos?: Record<string, Point>;
};
export type CanvasBand = { key: string; decks: CanvasDeck[] };
export type CanvasLayout = {
  bands: (Rect & { key: string })[];
  frames: (Rect & { id: string })[];
  cards: (Rect & { id: string; deck: string })[];
  w: number;
  h: number;
};
// Inside a frame: the title's room, the edge, and the room a frame keeps around its cards.
export const FRAME = { head: HEAD, pad: PAD };

// A Deck's frame size and its cards, from the frame's top left: each card in its slot (up to
// two columns) unless the user put it somewhere; the frame grows to hold every card.
function deckBox(m: CanvasDeck) {
  const n = Math.max(1, m.cards.length);
  const cols = Math.min(2, n);
  const rows = Math.ceil(n / cols);
  let w = 2 * PAD + cols * CARD.w + (cols - 1) * GAP;
  let h = HEAD + PAD + rows * CARD.h + (rows - 1) * GAP;
  const cards = m.cards.map((id, i) => {
    const at = m.pos?.[id] ?? {
      x: PAD + (i % cols) * (CARD.w + GAP),
      y: HEAD + Math.floor(i / cols) * (CARD.h + GAP),
    };
    w = Math.max(w, at.x + CARD.w + PAD);
    h = Math.max(h, at.y + CARD.h + PAD);
    return { id, ...at };
  });
  return { w, h, cards };
}

// A band per block, one under another; in each, its Decks side by side, wrapping; in each Deck,
// its terminals in up to two columns. A Deck without terminals keeps one card's room. A Deck
// the user put somewhere sits there and leaves its slot empty: moving one frame never moves
// the others.
export function canvasLayout(bands: CanvasBand[]): CanvasLayout {
  const out: CanvasLayout = { bands: [], frames: [], cards: [], w: 0, h: 0 };
  const place = (m: CanvasDeck, x: number, y: number) => {
    const box = deckBox(m);
    out.frames.push({ id: m.id, x, y, w: box.w, h: box.h });
    for (const c of box.cards)
      out.cards.push({ id: c.id, deck: m.id, x: x + c.x, y: y + c.y, ...CARD });
    return box;
  };
  let y = 0;
  for (const band of bands) {
    if (!band.decks.length) continue;
    const top = y;
    let x = 0;
    let row = top + BAND_HEAD;
    let tallest = 0;
    let width = 0;
    for (const m of band.decks) {
      const { w, h } = deckBox(m);
      if (x > 0 && x + w > ROW) {
        x = 0;
        row += tallest + SPACE;
        tallest = 0;
      }
      if (!m.at) place(m, x, row);
      width = Math.max(width, x + w);
      x += w + SPACE;
      tallest = Math.max(tallest, h);
    }
    const bottom = row + tallest;
    out.bands.push({ key: band.key, x: 0, y: top, w: width, h: bottom - top });
    out.w = Math.max(out.w, width);
    out.h = bottom;
    y = bottom + BAND_GAP;
  }
  for (const band of bands)
    for (const m of band.decks) {
      if (!m.at) continue;
      const { w, h } = place(m, m.at.x, m.at.y);
      out.w = Math.max(out.w, m.at.x + w);
      out.h = Math.max(out.h, m.at.y + h);
    }
  return out;
}

// The camera: the canvas's point at the viewport's top left corner is (-x / z, -y / z).
export type Camera = { x: number; y: number; z: number };
export const ZOOM = { min: 0.2, max: 1.5 };
export const clampZoom = (z: number) => Math.min(ZOOM.max, Math.max(ZOOM.min, z));
type Size = { w: number; h: number };

// Everything in sight, never closer than 1:1; a tall canvas starts at its top.
export function fit(box: Size, view: Size, margin = 32): Camera {
  if (box.w <= 0 || box.h <= 0 || view.w <= 0 || view.h <= 0) return { x: margin, y: margin, z: 1 };
  const z = clampZoom(Math.min((view.w - 2 * margin) / box.w, (view.h - 2 * margin) / box.h, 1));
  return { z, x: (view.w - box.w * z) / 2, y: Math.max(margin, (view.h - box.h * z) / 2) };
}

// A new zoom that keeps the point under the viewport's (px, py) where it is.
export function zoomAt(c: Camera, z: number, px: number, py: number): Camera {
  const next = clampZoom(z);
  return { z: next, x: px - ((px - c.x) * next) / c.z, y: py - ((py - c.y) * next) / c.z };
}

// The least move that brings a rect of the canvas into the viewport.
export function reveal(c: Camera, r: Rect, view: Size, margin = 24): Camera {
  const left = c.x + r.x * c.z;
  const top = c.y + r.y * c.z;
  const right = left + r.w * c.z;
  const bottom = top + r.h * c.z;
  const dx = left < margin ? margin - left : right > view.w - margin ? view.w - margin - right : 0;
  const dy = top < margin ? margin - top : bottom > view.h - margin ? view.h - margin - bottom : 0;
  return dx || dy ? { ...c, x: c.x + dx, y: c.y + dy } : c;
}

// The least change that keeps a box of the canvas in sight: a move when it fits at this zoom,
// else the zoom that fits it (never closer than 1).
export function keepInView(c: Camera, box: Rect, view: Size, margin = 24): Camera {
  if (box.w * c.z <= view.w - 2 * margin && box.h * c.z <= view.h - 2 * margin)
    return reveal(c, box, view, margin);
  const f = fit(box, view, margin);
  return { z: f.z, x: f.x - box.x * f.z, y: f.y - box.y * f.z };
}

// The box around some rects, or null with none.
export function around(rects: readonly Rect[]): Rect | null {
  if (!rects.length) return null;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const w = Math.max(...rects.map((r) => r.x + r.w)) - x;
  const h = Math.max(...rects.map((r) => r.y + r.h)) - y;
  return { x, y, w, h };
}

// The cards out of sight, by the edge they lie past: what the Canvas marks on its border. A
// card past a corner counts on the side it is further past, so it counts once.
export type Side = "left" | "right" | "top" | "bottom";
export function offscreen(
  c: Camera,
  rects: Iterable<Rect & { id: string }>,
  view: Size,
): Record<Side, string[]> {
  const out: Record<Side, string[]> = { left: [], right: [], top: [], bottom: [] };
  for (const r of rects) {
    const left = c.x + r.x * c.z;
    const top = c.y + r.y * c.z;
    const right = left + r.w * c.z;
    const bottom = top + r.h * c.z;
    const past: [Side, number][] = [
      ["left", -right],
      ["right", left - view.w],
      ["top", -bottom],
      ["bottom", top - view.h],
    ];
    const [side, by] = past.reduce((a, b) => (b[1] > a[1] ? b : a));
    if (by > 0) out[side].push(r.id);
  }
  return out;
}

// What a card shows at a zoom: far, its harness and name; mid, also its task and last words;
// near, also what it asks and where it works. A level shows only once its smallest text (11 px
// on the card) reads at about 8 px on screen: below 0.7 the card keeps to its 26 px name.
export type Detail = "far" | "mid" | "near";
export const detailAt = (z: number): Detail => (z < 0.7 ? "far" : z < 1.05 ? "mid" : "near");
