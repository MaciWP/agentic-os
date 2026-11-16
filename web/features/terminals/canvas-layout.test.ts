import { expect, test } from "bun:test";
import {
  around,
  CARD,
  canvasLayout,
  detailAt,
  fit,
  keepInView,
  offscreen,
  reveal,
  ZOOM,
  zoomAt,
} from "./canvas-layout.ts";

const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test("each block is a band under the last; its Decks sit side by side and wrap", () => {
  const decks = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, cards: ["a", "b"] }));
  const l = canvasLayout([
    { key: "work", decks: decks(5, "w") },
    { key: "empty", decks: [] },
    { key: "", decks: [{ id: "loose", cards: [] }] },
  ]);
  expect(l.bands.map((b) => b.key)).toEqual(["work", ""]);
  const [work, loose] = l.bands;
  if (!work || !loose) throw new Error("no bands");
  expect(loose.y).toBeGreaterThan(work.y + work.h);
  // Five two-card Decks do not fit one row: the last ones wrap under the first.
  const rows = new Set(l.frames.filter((f) => f.id.startsWith("w")).map((f) => f.y));
  expect(rows.size).toBe(2);
  for (const f of l.frames)
    for (const g of l.frames) if (f !== g) expect(overlaps(f, g)).toBe(false);
  // A Deck without terminals keeps one card's room.
  const empty = l.frames.find((f) => f.id === "loose");
  expect(empty?.w).toBeGreaterThan(CARD.w);
  expect(l.w).toBe(Math.max(...l.bands.map((b) => b.w)));
});

test("a Deck's cards stay inside its frame, two columns at most", () => {
  const l = canvasLayout([{ key: "b", decks: [{ id: "m", cards: ["1", "2", "3", "4", "5"] }] }]);
  const frame = l.frames[0];
  if (!frame) throw new Error("no frame");
  expect(new Set(l.cards.map((c) => c.x)).size).toBe(2);
  expect(new Set(l.cards.map((c) => c.y)).size).toBe(3);
  for (const c of l.cards) {
    expect(c.deck).toBe("m");
    expect(c.x >= frame.x && c.x + c.w <= frame.x + frame.w).toBe(true);
    expect(c.y >= frame.y && c.y + c.h <= frame.y + frame.h).toBe(true);
  }
});

test("fit shows everything, never past 1:1, and an empty Canvas keeps the default", () => {
  const big = fit({ w: 4000, h: 1000 }, { w: 1000, h: 600 });
  expect(big.z).toBeCloseTo((1000 - 64) / 4000);
  expect(big.x).toBeCloseTo((1000 - 4000 * big.z) / 2);
  expect(fit({ w: 100, h: 100 }, { w: 1000, h: 600 }).z).toBe(1);
  expect(fit({ w: 99_999, h: 10 }, { w: 1000, h: 600 }).z).toBe(ZOOM.min);
  expect(fit({ w: 0, h: 0 }, { w: 1000, h: 600 })).toEqual({ x: 32, y: 32, z: 1 });
});

test("zooming keeps the point under the pointer, within the limits", () => {
  const c = { x: 100, y: 50, z: 1 };
  const next = zoomAt(c, 2, 400, 300);
  expect(next.z).toBe(ZOOM.max);
  // The Canvas's point under (400, 300) is the same before and after.
  expect((400 - next.x) / next.z).toBeCloseTo((400 - c.x) / c.z);
  expect((300 - next.y) / next.z).toBeCloseTo((300 - c.y) / c.z);
  expect(zoomAt(c, 0.01, 0, 0).z).toBe(ZOOM.min);
});

test("reveal moves the least to bring a card into sight, and not at all when it shows", () => {
  const view = { w: 800, h: 600 };
  const c = { x: 0, y: 0, z: 1 };
  expect(reveal(c, { x: 100, y: 100, w: 200, h: 100 }, view)).toBe(c);
  const right = reveal(c, { x: 900, y: 100, w: 200, h: 100 }, view);
  expect(right.x).toBe(800 - 24 - 1100);
  expect(right.y).toBe(0);
  const up = reveal({ x: 0, y: -500, z: 1 }, { x: 10, y: 100, w: 100, h: 100 }, view);
  expect(up.y).toBe(-500 + (24 - (100 - 500)));
});

test("the cards say more as the camera comes closer", () => {
  expect(detailAt(0.2)).toBe("far");
  // A whole workspace fits near 0.5: names only, still readable.
  expect(detailAt(0.5)).toBe("far");
  expect(detailAt(0.8)).toBe("mid");
  expect(detailAt(1.2)).toBe("near");
});

test("a card out of sight counts once, on the side it lies furthest past", () => {
  const view = { w: 1000, h: 600 };
  const card = (id: string, x: number, y: number) => ({ id, x, y, w: 100, h: 50 });
  const out = offscreen(
    { x: 0, y: 0, z: 1 },
    [
      card("in", 10, 10),
      card("half", 950, 10),
      card("left", -300, 100),
      card("below", 400, 700),
      card("corner", 1500, 640),
    ],
    view,
  );
  expect(out).toEqual({ left: ["left"], right: ["corner"], top: [], bottom: ["below"] });
  // Zoomed out, everything shows.
  expect(
    Object.values(offscreen({ x: 400, y: 200, z: 0.2 }, [card("left", -300, 100)], view)).flat(),
  ).toEqual([]);
});

test("keepInView moves a box that fits and zooms out for one that does not", () => {
  const view = { w: 1000, h: 600 };
  const c = { x: 0, y: 0, z: 1 };
  // Fits: the least move, the zoom kept.
  expect(keepInView(c, { x: 1100, y: 100, w: 200, h: 100 }, view)).toEqual({ x: -324, y: 0, z: 1 });
  // Too wide: zoomed out until it fits, inside the margins.
  const far = keepInView(c, { x: 0, y: 0, w: 3000, h: 300 }, view);
  expect(far.z).toBeLessThan(1);
  expect(far.x + 3000 * far.z).toBeLessThanOrEqual(view.w - 24 + 1e-9);
  expect(far.x).toBeGreaterThanOrEqual(24 - 1e-9);
});

test("around is the box of its rects", () => {
  expect(around([])).toBeNull();
  expect(
    around([
      { x: 10, y: 20, w: 5, h: 5 },
      { x: 0, y: 30, w: 50, h: 10 },
    ]),
  ).toEqual({ x: 0, y: 20, w: 50, h: 20 });
});

test("a placed frame sits where it was put and leaves its slot empty: the other frames stay", () => {
  const decks = [
    { id: "a", cards: ["1"] },
    { id: "b", cards: ["2"] },
    { id: "c", cards: ["3"] },
  ];
  const free = canvasLayout([{ key: "x", decks }]);
  const l = canvasLayout([
    {
      key: "x",
      decks: [{ id: "a", cards: ["1"], at: { x: 3000, y: 900 } }, ...decks.slice(1)],
    },
  ]);
  const frame = (id: string, of = l) => of.frames.find((f) => f.id === id);
  expect(frame("a")).toMatchObject({ x: 3000, y: 900 });
  expect(frame("b")).toEqual(frame("b", free));
  expect(frame("c")).toEqual(frame("c", free));
  // Its card moves with it; the canvas counts it.
  expect(l.cards.find((c) => c.id === "1")).toMatchObject({ x: 3000 + 12, y: 900 + 36 });
  expect(l.w).toBe(3000 + (frame("a")?.w ?? 0));
  expect(l.h).toBe(900 + (frame("a")?.h ?? 0));
});

test("a placed card sits where it was put in its frame, which grows to hold it; the others keep their slots", () => {
  const plain = canvasLayout([{ key: "x", decks: [{ id: "a", cards: ["1", "2"] }] }]);
  const l = canvasLayout([
    { key: "x", decks: [{ id: "a", cards: ["1", "2"], pos: { "2": { x: 700, y: 400 } } }] },
  ]);
  const at = (id: string, of = l) => of.cards.find((c) => c.id === id);
  expect(at("1")).toEqual(at("1", plain));
  const f = l.frames[0];
  expect(at("2")).toMatchObject({ x: (f?.x ?? 0) + 700, y: (f?.y ?? 0) + 400 });
  expect(f?.w).toBe(700 + 248 + 12);
  expect(f?.h).toBe(400 + 140 + 12);
});

test("a band whose every Deck was placed keeps its room: the bands under it stay", () => {
  const under = { key: "y", decks: [{ id: "b", cards: ["1"] }] };
  const free = canvasLayout([{ key: "x", decks: [{ id: "a", cards: [] }] }, under]);
  const l = canvasLayout([
    { key: "x", decks: [{ id: "a", cards: [], at: { x: 4000, y: 0 } }] },
    under,
  ]);
  expect(l.bands).toEqual(free.bands);
  expect(l.frames.find((f) => f.id === "b")).toEqual(free.frames.find((f) => f.id === "b"));
});
