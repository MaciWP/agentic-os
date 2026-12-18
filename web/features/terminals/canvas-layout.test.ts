import { expect, test } from "bun:test";
import {
  around,
  CARD,
  canvasLayout,
  DECISION,
  detailAt,
  fit,
  fitBox,
  fitReadable,
  keepInView,
  keepPlace,
  nearestMiddle,
  offscreen,
  PANEL_W,
  panelAt,
  reveal,
  rowFor,
  wheelPixels,
  wheelZoom,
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
  // Closer in the card says no more: the rest is in its panel.
  expect(detailAt(1.2)).toBe("mid");
});

test("a card's panel opens under it when there is room, over it otherwise, inside the viewport", () => {
  const size = { w: 1200, h: 800 };
  const card = { x: 100, y: 100, w: 280, h: 110 };
  // At 1: as wide as the card would be under the minimum, so the minimum; under the card.
  const under = panelAt({ x: 0, y: 0, z: 1 }, card, size);
  expect(under).toEqual({ left: 100, width: PANEL_W.min, top: 208, maxHeight: 800 - 210 - 8 + 2 });
  // Zoomed in, as wide as the card on screen, up to the maximum.
  expect(panelAt({ x: 0, y: 0, z: 1.5 }, card, size).width).toBe(420);
  expect(panelAt({ x: 0, y: 0, z: 1.5 }, { ...card, w: 300 }, size).width).toBe(PANEL_W.max);
  // A card in the bottom row: the panel goes over it, its foot on the card's top edge.
  const low = { ...card, y: 650 };
  const over = panelAt({ x: 0, y: 0, z: 1 }, low, size);
  expect(over.top).toBeUndefined();
  expect(over.bottom).toBe(800 - 650 - 2);
  expect(over.maxHeight).toBe(650 - 8 + 2);
  // A card past the right edge: the panel stays inside, 8 px from it.
  const right = panelAt({ x: 0, y: 0, z: 1 }, { ...card, x: 1100 }, size);
  expect(right.left + right.width).toBe(1200 - 8);
  // Past the left edge too.
  expect(panelAt({ x: -400, y: 0, z: 1 }, card, size).left).toBe(8);
  // A viewport narrower than the minimum: the panel fits it.
  expect(panelAt({ x: 0, y: 0, z: 1 }, card, { w: 250, h: 800 }).width).toBe(250 - 16);
  // A card right under it: the panel goes to the side with room that covers none.
  const next = { ...card, y: card.y + card.h + 12 };
  const side = panelAt({ x: 0, y: 0, z: 1 }, card, size, [card, next]);
  expect(side).toMatchObject({ left: card.x + card.w - 2, top: card.y });
  // Cards on every side: the one covering the least, under first on a tie.
  const ring = [next, { ...card, x: card.x + card.w + 12 }];
  expect(panelAt({ x: 0, y: 0, z: 1 }, card, size, ring)).toMatchObject({ top: 208 });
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

test("a placed frame sits where it was put and frees its slot: the next frames close the gap", () => {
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
  expect(frame("b")).toMatchObject({ x: frame("a", free)?.x, y: frame("a", free)?.y });
  expect(frame("c")).toMatchObject({ x: frame("b", free)?.x, y: frame("b", free)?.y });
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

test("a decision takes a row of its Deck to itself; its neighbours move to the next rows", () => {
  const cards = ["1", "2", "3", "4"];
  const plain = canvasLayout([{ key: "x", decks: [{ id: "a", cards }] }]);
  const l = canvasLayout([{ key: "x", decks: [{ id: "a", cards, wide: ["2"] }] }]);
  const at = (id: string, of = l) => of.cards.find((c) => c.id === id);
  // Nothing grown: the same rects as before sizes came in.
  expect(canvasLayout([{ key: "x", decks: [{ id: "a", cards, wide: [] }] }])).toEqual(plain);
  expect(at("1")).toEqual(at("1", plain));
  const one = at("1");
  const two = at("2");
  if (!one || !two) throw new Error("no cards");
  expect(two).toMatchObject({ x: one.x, y: one.y + CARD.h + 12, ...DECISION });
  expect(at("3")).toMatchObject({ x: one.x, y: two.y + DECISION.h + 12, ...CARD });
  expect(at("4")).toMatchObject({ x: one.x + CARD.w + 12, y: two.y + DECISION.h + 12 });
  for (const c of l.cards) for (const d of l.cards) if (c !== d) expect(overlaps(c, d)).toBe(false);
  const f = l.frames[0];
  expect(f?.h).toBe((at("4")?.y ?? 0) + CARD.h + 12 - (f?.y ?? 0));
});

test("two decisions in one Deck, and a lone one, widen the frame and push the next Deck right", () => {
  const l = canvasLayout([
    {
      key: "x",
      decks: [
        { id: "a", cards: ["1", "2"], wide: ["1", "2"] },
        { id: "b", cards: ["3"], wide: ["3"] },
        { id: "c", cards: ["4"] },
      ],
    },
  ]);
  const at = (id: string) => l.cards.find((c) => c.id === id);
  expect(at("2")?.y).toBe((at("1")?.y ?? 0) + DECISION.h + 12);
  const b = l.frames.find((f) => f.id === "b");
  const c = l.frames.find((f) => f.id === "c");
  expect(b?.w).toBe(DECISION.w + 24);
  expect(c?.x).toBeGreaterThanOrEqual((b?.x ?? 0) + (b?.w ?? 0));
  for (const f of l.frames)
    for (const g of l.frames) if (f !== g) expect(overlaps(f, g)).toBe(false);
});

test("a placed card that decides grows from its point; every card it covers moves down", () => {
  const pos = { "1": { x: 12, y: 36 }, "2": { x: 272, y: 36 } };
  const l = canvasLayout([
    { key: "x", decks: [{ id: "a", cards: ["1", "2", "3"], pos, wide: ["1"] }] },
  ]);
  const plain = canvasLayout([{ key: "x", decks: [{ id: "a", cards: ["1", "2", "3"], pos }] }]);
  const at = (id: string, of = l) => of.cards.find((c) => c.id === id);
  expect(at("1")).toMatchObject({ x: at("1", plain)?.x, y: at("1", plain)?.y, ...DECISION });
  expect(at("2")?.y).toBe((at("1")?.y ?? 0) + DECISION.h + 12);
  // The card in a slot under it moves down too; nothing covers anything.
  expect(at("3")?.x).toBe(at("3", plain)?.x);
  expect(at("3")?.y).toBeGreaterThanOrEqual((at("1")?.y ?? 0) + DECISION.h + 12);
  for (const c of l.cards) for (const d of l.cards) if (c !== d) expect(overlaps(c, d)).toBe(false);
});

test("a decision in a moved Deck grows its frame where the Deck was put", () => {
  const l = canvasLayout([
    { key: "x", decks: [{ id: "a", cards: ["1"], at: { x: 3000, y: 900 }, wide: ["1"] }] },
  ]);
  expect(l.frames[0]).toMatchObject({ x: 3000, y: 900, w: DECISION.w + 24 });
  expect(l.cards[0]).toMatchObject({ x: 3012, y: 936, ...DECISION });
});

test("a band whose every Deck was placed takes no room, and its title goes over the Deck", () => {
  const under = { key: "y", decks: [{ id: "b", cards: ["1"] }] };
  const alone = canvasLayout([under]);
  const l = canvasLayout([
    { key: "x", decks: [{ id: "a", cards: [], at: { x: 4000, y: 300 } }] },
    under,
  ]);
  // The band under it moves up to where it would be alone.
  expect(l.bands[1]).toEqual(alone.bands[0]);
  expect(l.frames.find((f) => f.id === "b")).toEqual(alone.frames[0]);
  // Its title sits right over the Deck.
  expect(l.bands[0]).toMatchObject({ key: "x", x: 4000, y: 300 - 40 });
});

test("a band's title spans only the Decks left in it, past a slot left empty", () => {
  const kept = canvasLayout([
    {
      key: "x",
      decks: [
        { id: "a", cards: ["1"] },
        { id: "b", cards: ["2"], at: { x: 3000, y: 900 } },
      ],
    },
  ]);
  const a = kept.frames.find((f) => f.id === "a");
  expect(kept.bands[0]).toMatchObject({ x: 0, w: a?.w });
  // The first Deck moved away: the second takes its slot, and the title goes over it.
  const l = canvasLayout([
    {
      key: "x",
      decks: [
        { id: "a", cards: ["1"], at: { x: 3000, y: 900 } },
        { id: "b", cards: ["2"] },
      ],
    },
  ]);
  const b = l.frames.find((f) => f.id === "b");
  expect(l.bands[0]).toMatchObject({ x: b?.x, w: b?.w, y: (b?.y ?? 0) - 40 });
  expect(b?.x).toBe(0);
});

test("a wheel zooms in proportion to small steps and caps a mouse's notch", () => {
  // A pinch's step of 2 px: about 2 %, both ways alike.
  expect(wheelZoom(2)).toBeCloseTo(Math.exp(-0.02));
  expect(wheelZoom(-2) * wheelZoom(2)).toBeCloseTo(1);
  // A notch of 100 px or 1 line (16 px) zooms as one capped step.
  expect(wheelZoom(100)).toBeCloseTo(Math.exp(-0.15));
  expect(wheelZoom(wheelPixels(-1, 1, 800))).toBeCloseTo(Math.exp(0.15));
  expect(wheelPixels(1, 2, 800)).toBe(800);
  expect(wheelPixels(7, 0, 800)).toBe(7);
});

test("a box fits in sight, never closer than 1:1", () => {
  const view = { w: 1000, h: 600 };
  const box = around([
    { x: 1000, y: 500, w: 248, h: 140 },
    { x: 3000, y: 900, w: 248, h: 140 },
  ]);
  if (!box) throw new Error("no box");
  const c = fitBox(box, view);
  expect(c.x + 1000 * c.z).toBeGreaterThanOrEqual(32 - 0.01);
  expect(c.x + 3248 * c.z).toBeLessThanOrEqual(1000 - 32 + 0.01);
  expect(fitBox({ x: 50, y: 50, w: 248, h: 140 }, view).z).toBe(1);
});

test("the card the user is on keeps its place on screen when a decision grows or shrinks", () => {
  const cards = ["1", "2", "3"];
  const before = canvasLayout([{ key: "x", decks: [{ id: "a", cards }] }]);
  const after = canvasLayout([{ key: "x", decks: [{ id: "a", cards, wide: ["1"] }] }]);
  const c = { x: 40, y: -300, z: 0.8 };
  const r = (l: typeof before, id: string) => l.cards.find((x) => x.id === id) ?? CARD_AT;
  const screen = (cam: typeof c, rect: { x: number; y: number }) => ({
    x: cam.x + rect.x * cam.z,
    y: cam.y + rect.y * cam.z,
  });
  for (const id of cards) {
    const now = screen(keepPlace(c, r(before, id), r(after, id)), r(after, id));
    const was = screen(c, r(before, id));
    expect(now.x).toBeCloseTo(was.x, 6);
    expect(now.y).toBeCloseTo(was.y, 6);
  }
  // A card that did not move keeps the same camera object.
  expect(keepPlace(c, r(before, "1"), r(after, "1"))).toBe(c);
  // Shrinking back is the same move the other way.
  const back = keepPlace(
    keepPlace(c, r(before, "3"), r(after, "3")),
    r(after, "3"),
    r(before, "3"),
  );
  expect(back.x).toBeCloseTo(c.x, 6);
  expect(back.y).toBeCloseTo(c.y, 6);
});

test("the card nearest the middle of the view is the one kept in place", () => {
  const l = canvasLayout([{ key: "x", decks: [{ id: "a", cards: ["1", "2", "3", "4"] }] }]);
  const four = l.cards.find((x) => x.id === "4") ?? CARD_AT;
  const view = { w: 1000, h: 600 };
  const c = { x: 500 - (four.x + four.w / 2), y: 300 - (four.y + four.h / 2), z: 1 };
  expect(nearestMiddle(l.cards, c, view)?.id).toBe("4");
  expect(nearestMiddle([], c, view)).toBeUndefined();
});

const CARD_AT = { x: 0, y: 0, w: 0, h: 0 };

test("Decks wrap at the row they are given, and fill it", () => {
  const decks = Array.from({ length: 8 }, (_, i) => ({ id: `d${i}`, cards: [`${i}a`, `${i}b`] }));
  const deckW = 2 * 12 + 2 * CARD.w + 12;
  for (const row of [1300, 2400]) {
    const l = canvasLayout([{ key: "x", decks }], row);
    const perLine = Math.floor((row + 28) / (deckW + 28));
    expect(l.w).toBeLessThanOrEqual(row);
    expect(l.frames.filter((f) => f.y === l.frames[0]?.y)).toHaveLength(perLine);
  }
});

test("the Decks left in a band flow around a moved one, never under it", () => {
  const decks = Array.from({ length: 6 }, (_, i) => ({ id: `d${i}`, cards: [`${i}a`, `${i}b`] }));
  const l = canvasLayout(
    [{ key: "x", decks: [...decks, { id: "m", cards: ["m1"], at: { x: 600, y: 60 } }] }],
    1600,
  );
  for (const f of l.frames)
    for (const g of l.frames) if (f !== g) expect(overlaps(f, g)).toBe(false);
  // A moved Deck as wide as the row: the band goes below it.
  const wide = canvasLayout(
    [{ key: "x", decks: [...decks, { id: "m", cards: ["m1"], at: { x: 0, y: 40 } }] }],
    500,
  );
  for (const f of wide.frames)
    for (const g of wide.frames) if (f !== g) expect(overlaps(f, g)).toBe(false);
});

test("twenty terminals with two moved Decks fill at least 45 % of the Canvas", () => {
  // Moved beside the rest: a Deck dropped far away leaves the room the user chose.
  const sizes = [4, 3, 3, 2, 2, 2, 1, 1, 1, 1];
  const decks = sizes.map((n, i) => ({
    id: `d${i}`,
    cards: Array.from({ length: n }, (_, j) => `${i}-${j}`),
    ...(i === 2 && { at: { x: 2000, y: 0 } }),
    ...(i === 5 && { at: { x: 1400, y: 300 } }),
  }));
  const l = canvasLayout(
    [
      { key: "a", decks: decks.slice(0, 6) },
      { key: "b", decks: decks.slice(6) },
    ],
    2496,
  );
  expect(l.cards).toHaveLength(20);
  const area = l.frames.reduce((sum, f) => sum + f.w * f.h, 0);
  expect(area / (l.w * l.h)).toBeGreaterThanOrEqual(0.45);
  for (const f of l.frames)
    for (const g of l.frames) if (f !== g) expect(overlaps(f, g)).toBe(false);
});

test("the Canvas opens at 1:1, centred on each side it fits, else from its top or left", () => {
  expect(fitReadable({ w: 1000, h: 3000 }, { w: 2000, h: 900 })).toEqual({ z: 1, x: 500, y: 32 });
  expect(fitReadable({ w: 3000, h: 300 }, { w: 1200, h: 900 })).toEqual({ z: 1, x: 32, y: 300 });
  expect(rowFor(2560)).toBe(2496);
  expect(rowFor(300)).toBe(DECISION.w + 24);
});

test("several moved Decks, one wider than the row and one at the origin: nothing overlaps", () => {
  const decks = Array.from({ length: 9 }, (_, i) => ({ id: `d${i}`, cards: [`${i}a`, `${i}b`] }));
  const cases = [
    [
      { x: 300, y: 40 },
      { x: 900, y: 60 },
      { x: 600, y: 420 },
    ],
    [
      { x: 0, y: 0 },
      { x: 0, y: 400 },
    ],
  ];
  for (const at of cases) {
    const moved = at.map((p, i) => ({
      id: `m${i}`,
      cards: i === 0 ? ["w1", "w2", "w3"] : [`m${i}`],
      at: p,
    }));
    const l = canvasLayout(
      [
        { key: "x", decks: [...decks.slice(0, 5), ...moved] },
        { key: "y", decks: decks.slice(5) },
      ],
      1200,
    );
    for (const f of l.frames)
      for (const g of l.frames) if (f !== g) expect(overlaps(f, g)).toBe(false);
    // Each band's title, at its left over its first Deck, stays clear of every frame.
    for (const b of l.bands) {
      const title = { ...b, w: CARD.w + 24, h: 40 };
      for (const f of l.frames) expect(overlaps(title, f)).toBe(false);
    }
  }
});

test("a moved Deck reaching into the next band's title room pushes that band down", () => {
  // Its bottom lands 10 units into band "y"'s title, at the left where the title is drawn.
  const l = canvasLayout(
    [
      {
        key: "x",
        decks: [
          { id: "a", cards: ["1"] },
          { id: "m", cards: ["2"], at: { x: 0, y: 98 } },
        ],
      },
      { key: "y", decks: [{ id: "b", cards: ["3", "4"] }] },
    ],
    600,
  );
  const m = l.frames.find((f) => f.id === "m");
  const y = l.bands.find((b) => b.key === "y");
  if (!m || !y) throw new Error("no frame or band");
  expect(overlaps({ ...y, h: 40 }, m)).toBe(false);
  expect(y.y).toBeGreaterThanOrEqual(m.y + m.h + 28);
});
