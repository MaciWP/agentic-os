import { describe, expect, test } from "bun:test";
import { BRING_MIME, encodeBring, PROMPT_MIME } from "./bring.ts";
import {
  encodePlace,
  LOCATION_MIME,
  landingAt,
  landingPlan,
  launches,
  seedOf,
} from "./canvas-launch.ts";

const data = (entries: Record<string, string>) => ({ getData: (t: string) => entries[t] ?? "" });

describe("seedOf", () => {
  test("a ticket, a PR and a place from the tree launch; anything else does not", () => {
    expect(seedOf(data({ [BRING_MIME]: encodeBring({ ticket: "PROJ-1" }) }))).toEqual({
      ticket: "PROJ-1",
    });
    expect(
      seedOf(
        data({ [BRING_MIME]: encodeBring({ pr: { repo: "app", number: 7 }, task: "review" }) }),
      ),
    ).toEqual({ pr: { repo: "app", number: 7 } });
    expect(
      seedOf(data({ [LOCATION_MIME]: encodePlace({ location: "repo:app", label: "app" }) })),
    ).toEqual({ location: "repo:app", label: "app" });
    expect(seedOf(data({ [BRING_MIME]: encodeBring({ images: ["a"] }) }))).toBeNull();
    expect(seedOf(data({ [BRING_MIME]: encodeBring({ prompt: "rm -rf /" }) }))).toBeNull();
    expect(seedOf(data({ [LOCATION_MIME]: "{not json" }))).toBeNull();
    expect(seedOf(data({ [LOCATION_MIME]: JSON.stringify({ location: "" }) }))).toBeNull();
    expect(seedOf(data({ "text/plain": "PROJ-1" }))).toBeNull();
  });

  test("only a drag that may launch is taken over the Canvas", () => {
    expect(launches([LOCATION_MIME])).toBe(true);
    expect(launches([BRING_MIME, "text/plain"])).toBe(true);
    expect(launches(["Files"])).toBe(false);
    // A prompt from the work bar is brought to a card, never launched.
    expect(launches([BRING_MIME, PROMPT_MIME])).toBe(false);
  });
});

describe("landingAt", () => {
  const frames = [{ id: "d1", x: 100, y: 100, w: 600, h: 400 }];
  const sizes: Record<string, number> = { d1: 2 };
  const sizeOf = (id: string) => sizes[id] ?? 0;

  test("in a frame: that Deck, the card centred on the point inside the frame", () => {
    expect(landingAt(frames, { x: 400, y: 300 }, sizeOf)).toEqual({
      deck: "d1",
      at: { x: 400 - 100 - 124, y: 300 - 100 - 70 },
      abs: { x: 400, y: 300 },
    });
    // Near the frame's corner the card stays inside it, below its title.
    expect(landingAt(frames, { x: 110, y: 110 }, sizeOf)).toMatchObject({
      deck: "d1",
      at: { x: 12, y: 36 },
    });
  });

  test("overlapping frames: the one on top, drawn last, takes it", () => {
    const both = [...frames, { id: "d2", x: 300, y: 200, w: 600, h: 400 }];
    expect(landingAt(both, { x: 400, y: 300 }, sizeOf)).toMatchObject({ deck: "d2" });
  });

  test("on the background: a new Deck at the point, never off the Canvas", () => {
    expect(landingAt(frames, { x: 900.4, y: 50.6 }, sizeOf)).toEqual({ at: { x: 900, y: 51 } });
    // Left of and above the fitted Decks the Canvas has negative units: the edge instead.
    expect(landingAt(frames, { x: -50, y: -20 }, sizeOf)).toEqual({ at: { x: 0, y: 0 } });
  });

  test("a full Deck is refused, saying where to drop instead", () => {
    const r = landingAt(frames, { x: 400, y: 300 }, () => 6);
    expect(r).toEqual({
      refused: "That Deck already has 6 panels: drop it on the background to start a new Deck.",
    });
  });
});

describe("landingPlan", () => {
  const landing = { deck: "d1", at: { x: 24, y: 40 }, abs: { x: 500, y: 300 } };
  const deck = (ids: string[]) => ({ id: "d1", name: "One", ids });

  test("the Deck still there with room takes it where it was dropped", () => {
    expect(landingPlan({ decks: [deck(["a"])] }, landing)).toEqual({
      deck: "d1",
      at: { x: 24, y: 40 },
    });
  });

  test("closed or filled meanwhile: a new Deck at the drop, never another Deck", () => {
    const full = deck(["a", "b", "c", "d", "e", "f"]);
    expect(landingPlan({ decks: [full] }, landing)).toEqual({ newDeckAt: { x: 500, y: 300 } });
    expect(landingPlan({ decks: [{ ...full, id: "other", ids: [] }] }, landing)).toEqual({
      newDeckAt: { x: 500, y: 300 },
    });
    expect(landingPlan({ decks: [] }, { at: { x: 7, y: 8 } })).toEqual({
      newDeckAt: { x: 7, y: 8 },
    });
  });
});
