// Where the canvas puts things, in its own units, and how its camera moves: pure, so the
// tests check it without a browser.

// A terminal's card. Its size never changes with the zoom: only what it shows does.
export const CARD = { w: 248, h: 140 };
// A note as drawn without a status line (canvas-summary.e2e.ts measures it): the camera and a
// summary's place keep this much clear. A note showing its status or a "Not saved" line grows
// past it, so a summary placed below one may touch that line. The point it is dropped at is its
// top-left corner's.
export const NOTE = { w: 200, h: 168 };
// The room between two cards on the Canvas.
export const GAP = 12;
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
  // Its cards that wait on a decision, drawn grown (DECISION).
  wide?: readonly string[];
};
export type CanvasBand = { key: string; decks: CanvasDeck[] };
export type CanvasLayout = {
  bands: (Rect & { key: string })[];
  frames: (Rect & { id: string })[];
  cards: (Rect & { id: string; deck: string })[];
  w: number;
  h: number;
};
// Inside a frame: the title's room, the edge, and the room a frame keeps around its cards;
// between frames, the room the layout keeps clear around one moved by hand.
export const FRAME = { head: HEAD, pad: PAD, space: SPACE };

// A card that waits on the user's decision, grown in its place to answer there
// (canvas-decision.tsx): two columns wide, so it takes a row of its Deck to itself.
export const DECISION = { w: 2 * CARD.w + GAP, h: 380 };
// Its head (canvas-card.tsx): "Decision for you", who, where and when; the answer goes below.
export const DECISION_HEAD = 36;

// A Deck's frame size and its cards, from the frame's top left: each card in its slot (up to
// two columns, row by row; a decision takes a whole row) unless the user put it somewhere; the
// frame grows to hold every card. A card put somewhere still takes its slot, at the plain size,
// so the others stay where they were; one that decides grows from its point, and any card of
// the same Deck it would cover (put there or in its slot) moves down past it, and so on down,
// in the layout only.
function deckBox(m: CanvasDeck) {
  const wide = new Set(m.wide);
  const grows = (id: string) => wide.has(id) && !m.pos?.[id];
  const cols = m.cards.some(grows) ? 2 : Math.min(2, Math.max(1, m.cards.length));
  const slot = new Map<string, Point>();
  let col = 0;
  let y = HEAD;
  let tall = 0;
  for (const id of m.cards) {
    if (grows(id) && col > 0) {
      y += tall + GAP;
      col = 0;
      tall = 0;
    }
    slot.set(id, { x: PAD + col * (CARD.w + GAP), y });
    tall = Math.max(tall, grows(id) ? DECISION.h : CARD.h);
    col += grows(id) ? cols : 1;
    if (col >= cols) {
      y += tall + GAP;
      col = 0;
      tall = 0;
    }
  }
  const cards: (Rect & { id: string })[] = m.cards.map((id) => ({
    id,
    ...(m.pos?.[id] ?? slot.get(id) ?? { x: PAD, y: HEAD }),
    ...(wide.has(id) ? DECISION : CARD),
  }));
  // Placed decisions hold their point; every other card, top first, goes below what it covers.
  if (cards.some((c) => wide.has(c.id) && m.pos?.[c.id])) {
    const held = (c: { id: string }) => wide.has(c.id) && !!m.pos?.[c.id];
    const done = cards.filter(held);
    for (const c of cards.filter((c) => !held(c)).sort((a, b) => a.y - b.y)) {
      for (let hit = done.find((d) => overlap(c, d)); hit; hit = done.find((d) => overlap(c, d)))
        c.y = hit.y + hit.h + GAP;
      done.push(c);
    }
  }
  let w = 2 * PAD + cols * CARD.w + (cols - 1) * GAP;
  let h = HEAD + PAD + CARD.h;
  for (const c of cards) {
    w = Math.max(w, c.x + c.w + PAD);
    h = Math.max(h, c.y + c.h + PAD);
  }
  return { w, h, cards };
}
const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// A band per block, one under another; in each, its Decks side by side, wrapping past `row`
// (the room the Canvas had when it was laid out: canvas.tsx), and in each Deck its terminals in up
// to two columns. A Deck without terminals keeps one card's room. A Deck the user put somewhere
// sits there and takes no room in its band: the others in its band close the gap and flow around
// it, never under it. A band whose Decks were all moved takes no room either; its
// title goes over the first one moved, so it never names an empty room.
export function canvasLayout(bands: CanvasBand[], row = ROW): CanvasLayout {
  const out: CanvasLayout = { bands: [], frames: [], cards: [], w: 0, h: 0 };
  const place = (m: CanvasDeck, x: number, y: number) => {
    const box = deckBox(m);
    out.frames.push({ id: m.id, x, y, w: box.w, h: box.h });
    for (const c of box.cards) out.cards.push({ ...c, deck: m.id, x: x + c.x, y: y + c.y });
    out.w = Math.max(out.w, x + box.w);
    out.h = Math.max(out.h, y + box.h);
    return box;
  };
  // The moved Decks first: the rest keeps clear of them, by the room between Decks.
  const moved: Rect[] = [];
  for (const band of bands)
    for (const m of band.decks)
      if (m.at) {
        const { w, h } = place(m, m.at.x, m.at.y);
        moved.push({ x: m.at.x - SPACE, y: m.at.y - SPACE, w: w + 2 * SPACE, h: h + 2 * SPACE });
      }
  let y = 0;
  for (const band of bands) {
    const flow = band.decks.filter((m) => !m.at);
    const away = band.decks.find((m) => m.at)?.at;
    if (!flow.length) {
      if (away)
        out.bands.push({ key: band.key, ...away, y: away.y - BAND_HEAD, w: 0, h: BAND_HEAD });
      continue;
    }
    let x = 0;
    let top = y + BAND_HEAD;
    let tallest = 0;
    let bottom = top;
    const kept: Rect[] = [];
    for (const m of flow) {
      const { w, h } = deckBox(m);
      // The band's first Deck keeps its title's room clear as well.
      const room = kept.length ? 0 : BAND_HEAD;
      // Each try moves right past what it hits or wraps to a new line; a moved Deck as wide as
      // the row is passed below, so this ends.
      // A new line with nothing on it yet starts below the last moved Deck it ran into.
      let last: Rect | undefined;
      for (;;) {
        if (x > 0 && x + w > row) {
          x = 0;
          top = tallest ? top + tallest + SPACE : last ? last.y + last.h + room : top;
          tallest = 0;
        }
        const hit = moved.find((o) => overlap({ x, y: top - room, w, h: h + room }, o));
        if (!hit) break;
        last = hit;
        if (x === 0 && hit.x + hit.w + w > row) top = hit.y + hit.h + room;
        else x = hit.x + hit.w;
      }
      kept.push({ x, y: top, w, h: place(m, x, top).h });
      x += w + SPACE;
      tallest = Math.max(tallest, h);
      bottom = Math.max(bottom, top + h);
    }
    // The title goes over the band's first Deck, whose room was kept clear, and reaches as far
    // right as the band does.
    const box = around(kept);
    const first = kept[0];
    if (box && first)
      out.bands.push({
        key: band.key,
        x: first.x,
        y: first.y - BAND_HEAD,
        w: box.x + box.w - first.x,
        h: box.y + box.h - first.y + BAND_HEAD,
      });
    y = bottom + BAND_GAP;
  }
  return out;
}

// Where the Canvas opens: at 1:1, so its cards read at their size, in the middle of the
// view on each side it fits, else from its top or left; the rest is reached by scrolling.
export function fitReadable(box: Size, view: Size, margin = 32): Camera {
  return {
    z: 1,
    x: Math.max(margin, (view.w - box.w) / 2),
    y: Math.max(margin, (view.h - box.h) / 2),
  };
}
// The row a band wraps at, for a view this wide at 1:1 (fitReadable's margins).
export const rowFor = (viewW: number, margin = 32) =>
  Math.max(DECISION.w + 2 * PAD, viewW - 2 * margin);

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

// A wheel's delta in pixels: a line (deltaMode 1, Firefox's mouse) is 16 px, a page (2) the
// viewport's height.
export const wheelPixels = (d: number, mode: number, page: number) =>
  d * (mode === 1 ? 16 : mode === 2 ? page : 1);
// The zoom factor of one wheel event, in proportion to its delta: a pinch's small steps zoom
// smoothly, and a mouse's notch (about 100 px) is capped at about 16 % instead of ×2.7.
const WHEEL_STEP = 15;
export const wheelZoom = (dy: number) =>
  Math.exp(-Math.min(WHEEL_STEP, Math.max(-WHEEL_STEP, dy)) * 0.01);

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
  return fitBox(box, view, margin);
}

// A box of the canvas whole in sight, as `fit` puts the whole canvas: never closer than 1:1.
export function fitBox(box: Rect, view: Size, margin = 32): Camera {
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

// What a card shows at a zoom: far, its harness and name; mid, also its task and last words.
// The rest (what it asks, where it works, its replies) is in the card's panel, at any zoom. A
// level shows only once its smallest text (12 px on the card) reads at about 8 px on screen:
// below 0.7 the card keeps to its 26 px name.
export type Detail = "far" | "mid";
export const detailAt = (z: number): Detail => (z < 0.7 ? "far" : "mid");

// The card's panel, in the viewport's pixels: as wide as the card on screen within these
// bounds, never past the viewport's edge. Under the card, over it, to its right or to its left:
// the first side with room that covers the least of the other cards, since a card under the
// panel cannot be reached by the pointer while it stays open. No side with room: under or over,
// whichever has more.
export const PANEL_W = { min: 300, max: 440 };
const PANEL_ROOM = 280;
const EDGE = 8;
export type PanelPlace = {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
};
const covered = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
export function panelAt(
  c: Camera,
  r: Rect,
  size: { w: number; h: number },
  others: Rect[] = [],
): PanelPlace {
  const x = c.x + r.x * c.z;
  const y = c.y + r.y * c.z;
  const w = r.w * c.z;
  const h = r.h * c.z;
  const width = Math.max(Math.min(Math.max(w, PANEL_W.min), PANEL_W.max, size.w - 2 * EDGE), 0);
  const left = Math.max(Math.min(x, size.w - width - EDGE), EDGE);
  const below = size.h - (y + h) - EDGE;
  const above = y - EDGE;
  const tall = (room: number) => Math.min(PANEL_ROOM, room);
  // Beside the card, from its top, moved up as far as it takes to keep the room.
  const sideTop = Math.max(Math.min(y, size.h - EDGE - PANEL_ROOM), EDGE);
  const sideRoom = size.h - sideTop - EDGE;
  // Each over the card's edge by 2 px, so the pointer crosses no gap on its way in.
  const sides: { place: PanelPlace; box: Rect; room: boolean }[] = [
    {
      place: { left, width, top: y + h - 2, maxHeight: below + 2 },
      box: { x: left, y: y + h, w: width, h: tall(below) },
      room: below >= PANEL_ROOM,
    },
    {
      place: { left, width, bottom: size.h - y - 2, maxHeight: above + 2 },
      box: { x: left, y: y - tall(above), w: width, h: tall(above) },
      room: above >= PANEL_ROOM,
    },
    {
      place: { left: x + w - 2, width, top: sideTop, maxHeight: sideRoom },
      box: { x: x + w, y: sideTop, w: width, h: tall(sideRoom) },
      room: x + w + width <= size.w - EDGE,
    },
    {
      place: { left: x - width + 2, width, top: sideTop, maxHeight: sideRoom },
      box: { x: x - width, y: sideTop, w: width, h: tall(sideRoom) },
      room: x - width >= EDGE,
    },
  ];
  const onScreen = others.map((o) => ({
    x: c.x + o.x * c.z,
    y: c.y + o.y * c.z,
    w: o.w * c.z,
    h: o.h * c.z,
  }));
  const hidden = (b: Rect) => onScreen.reduce((sum, o) => sum + covered(b, o), 0);
  let best: (typeof sides)[number] | undefined;
  let least = Number.POSITIVE_INFINITY;
  for (const side of sides) {
    if (!side.room) continue;
    const n = hidden(side.box);
    if (n < least) [best, least] = [side, n];
  }
  if (best) return best.place;
  return (below >= above ? sides[0] : sides[1])?.place as PanelPlace;
}

// When cards grow or shrink, the card the user is on (or the one nearest the middle of
// the view) stays where it was on screen: the camera moves by as much as the card did.
export function keepPlace(c: Camera, before: Rect, after: Rect): Camera {
  const dx = (after.x - before.x) * c.z;
  const dy = (after.y - before.y) * c.z;
  return dx || dy ? { ...c, x: c.x - dx, y: c.y - dy } : c;
}

// The card whose middle is nearest the middle of the view.
export function nearestMiddle<T extends Rect>(cards: readonly T[], c: Camera, view: Size) {
  const mx = (view.w / 2 - c.x) / c.z;
  const my = (view.h / 2 - c.y) / c.z;
  let best: T | undefined;
  let d = Number.POSITIVE_INFINITY;
  for (const r of cards) {
    const e = Math.hypot(r.x + r.w / 2 - mx, r.y + r.h / 2 - my);
    if (e < d) [best, d] = [r, e];
  }
  return best;
}
