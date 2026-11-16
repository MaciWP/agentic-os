import { afterEach, describe, expect, test } from "bun:test";
import { NOTE } from "./canvas-layout.ts";
import {
  awaitFirst,
  firstMessages,
  firstMessagesDue,
  forgetFirst,
  noteLanding,
  notePoint,
  sendFirstMessages,
  summaryLanding,
} from "./canvas-notes.ts";
import { terminal } from "./test-fixtures.ts";

const frames = [{ id: "d1", x: 100, y: 100, w: 600, h: 400 }];

describe("where a note stays", () => {
  test("in a frame, from its corner; elsewhere on the background; never negative", () => {
    expect(noteLanding(frames, { x: 150.4, y: 120.6 })).toEqual({ deck: "d1", x: 50, y: 21 });
    expect(noteLanding(frames, { x: 900, y: 40 })).toEqual({ deck: null, x: 900, y: 40 });
    expect(noteLanding(frames, { x: -3, y: 40 })).toEqual({ deck: null, x: 0, y: 40 });
  });

  test("moves with its Deck; a Deck without a frame shows nothing", () => {
    const n = { id: "n", deck: "d1", x: 50, y: 20, text: "t" };
    expect(notePoint(n, frames)).toEqual({ x: 150, y: 120 });
    expect(notePoint({ ...n, deck: null }, frames)).toEqual({ x: 50, y: 20 });
    expect(notePoint({ ...n, deck: "gone" }, frames)).toBeNull();
  });
});

describe("where an agent's summary lands", () => {
  const card = (id: string, deck: string, x: number, y: number) => ({
    id,
    deck,
    x,
    y,
    w: 248,
    h: 140,
  });
  const overlaps = (
    n: { x: number; y: number },
    k: { x: number; y: number; w: number; h: number },
  ) => n.x < k.x + k.w && n.x + NOTE.w > k.x && n.y < k.y + k.h && n.y + NOTE.h > k.y;

  test("beside the Deck, never over a card: its own, the one next to it, another Deck's", () => {
    // A Deck of two cards side by side (12 apart), and another Deck 20 to its right.
    const frames = [
      { id: "d1", x: 0, y: 0, w: 532, h: 200 },
      { id: "d2", x: 552, y: 0, w: 272, h: 200 },
    ];
    const cards = [card("a", "d1", 12, 36), card("b", "d1", 272, 36), card("c", "d2", 564, 36)];
    const at = summaryLanding({ frames, cards }, "a", []);
    expect(at).not.toBeNull();
    // The right is taken by Deck 2's card: below the Deck, on the background.
    expect(at).toEqual({ deck: null, x: 12, y: 216 });
    for (const k of cards) expect(overlaps(at as { x: number; y: number }, k)).toBe(false);
    // Room on the right: it goes there, on the background, level with the card.
    const alone = summaryLanding(
      { frames: [frames[0] as never], cards: cards.slice(0, 2) },
      "a",
      [],
    );
    expect(alone).toEqual({ deck: null, x: 548, y: 36 });
    expect(summaryLanding({ frames, cards }, "gone", [])).toBeNull();
  });

  test("with no free side it goes right of everything; a second one skips the first", () => {
    // Default layout: block 1 holds two one-card Decks, block 2 one Deck below them.
    const frames = [
      { id: "d1", x: 0, y: 40, w: 272, h: 188 },
      { id: "d2", x: 300, y: 40, w: 272, h: 188 },
      { id: "d3", x: 0, y: 316, w: 272, h: 188 },
    ];
    const cards = [card("a", "d1", 12, 76), card("b", "d2", 312, 76), card("c", "d3", 12, 352)];
    const first = summaryLanding({ frames, cards }, "a", []);
    expect(first).toEqual({ deck: null, x: 588, y: 76 });
    for (const k of [...frames, ...cards])
      expect(overlaps(first as { x: number; y: number }, k)).toBe(false);
    const again = summaryLanding({ frames, cards }, "a", [
      { id: "s1", text: "x", ...(first as { deck: null; x: number; y: number }) },
    ]);
    expect(again).toEqual({ deck: null, x: 804, y: 76 });
  });

  test("two cards of one row asked together: the second skips the first's place", () => {
    const frames = [{ id: "d1", x: 0, y: 0, w: 532, h: 200 }];
    const cards = [card("a", "d1", 12, 36), card("b", "d1", 272, 36)];
    const first = summaryLanding({ frames, cards }, "a", []);
    const running = [{ id: "a", text: "", ...(first as { deck: null; x: number; y: number }) }];
    const second = summaryLanding({ frames, cards }, "b", running);
    expect(first).toEqual({ deck: null, x: 548, y: 36 });
    expect(second).toEqual({ deck: null, x: 272, y: 216 });
  });
});

const agent = (state: "working" | "needs_you", asks?: "question") => ({
  sessionId: "s",
  state,
  ...(asks && { asks }),
});

describe("a note as an agent's first message", () => {
  test("goes once the agent is free; waits while busy; fails when it never could", () => {
    const pending = {
      a: { terminal: "free", state: "waiting" },
      b: { terminal: "busy", state: "waiting" },
      c: { terminal: "sh", state: "waiting" },
      d: { terminal: "gone", state: "waiting" },
      e: { terminal: "free", state: "sending" },
    } as const;
    const ts = [
      terminal({ id: "free", agent: agent("needs_you") }),
      terminal({ id: "busy", agent: agent("working") }),
      terminal({ id: "sh", harness: "shell" }),
    ];
    const { go, failed, seen } = firstMessagesDue(pending, ts);
    expect(go).toEqual([{ note: "a", terminal: "free" }]);
    expect(failed).toEqual([{ note: "c", reason: "only a Claude or Codex agent takes a prompt" }]);
    // "gone" was never listed: it waits; listed once and gone, it fails.
    expect(seen).toEqual(["a", "b", "c"]);
    const later = firstMessagesDue({ d: { terminal: "gone", state: "waiting", seen: true } }, ts);
    expect(later.failed).toEqual([{ note: "d", reason: "the terminal no longer exists" }]);
  });

  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    firstMessages.set({});
  });

  test("cancelled while it waits, the note is not sent and stays", async () => {
    const brought: string[] = [];
    globalThis.fetch = (async (url: string) => {
      brought.push(String(url));
      return Response.json({ sent: true });
    }) as unknown as typeof fetch;
    const removed: string[] = [];
    const notes = [{ id: "n", deck: null, x: 0, y: 0, text: "Start with the tests" }];
    awaitFirst("n", "free");
    forgetFirst("n");
    await sendFirstMessages(
      [terminal({ id: "free", agent: agent("needs_you") })],
      notes,
      async (id) => void removed.push(id),
    );
    expect(brought).toEqual([]);
    expect(removed).toEqual([]);
  });

  test("a launched agent not listed yet keeps waiting, then gets the note once free", async () => {
    const brought: string[] = [];
    globalThis.fetch = (async (url: string) => {
      brought.push(String(url));
      return Response.json({ sent: true });
    }) as unknown as typeof fetch;
    const removed: string[] = [];
    const notes = [{ id: "n", deck: null, x: 0, y: 0, text: "Start with the tests" }];
    const remove = async (id: string) => void removed.push(id);
    awaitFirst("n", "new");
    await sendFirstMessages([], notes, remove);
    expect(firstMessages.get().n).toEqual({ terminal: "new", state: "waiting" });
    await sendFirstMessages([terminal({ id: "new", agent: agent("working") })], notes, remove);
    expect(firstMessages.get().n).toEqual({ terminal: "new", state: "waiting", seen: true });
    await sendFirstMessages([terminal({ id: "new", agent: agent("needs_you") })], notes, remove);
    expect(removed).toEqual(["n"]);
    expect(brought).toHaveLength(1);
    expect(firstMessages.get().n).toBeUndefined();
  });

  test("sent once: the note goes only after the send worked; a refusal keeps it", async () => {
    const asked: string[] = [];
    let ok = true;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked.push(new URL(String(input), "http://x").pathname);
      return ok
        ? Response.json({ sent: true })
        : Response.json({ error: "agent_busy", detail: "the agent is working" }, { status: 409 });
    }) as typeof fetch;
    const removed: string[] = [];
    const remove = async (id: string) => void removed.push(id);
    const ts = [terminal({ id: "free", agent: agent("needs_you") })];
    const notes = [{ id: "n1", deck: null, x: 0, y: 0, text: "Fix the build" }];

    awaitFirst("n1", "free");
    await Promise.all([sendFirstMessages(ts, notes, remove), sendFirstMessages(ts, notes, remove)]);
    expect(asked).toEqual(["/api/terminals/free/bring"]);
    expect(removed).toEqual(["n1"]);
    expect(firstMessages.get()).toEqual({});

    ok = false;
    awaitFirst("n1", "free");
    await sendFirstMessages(ts, notes, remove);
    expect(removed).toEqual(["n1"]);
    expect(firstMessages.get().n1).toMatchObject({ state: "failed" });
  });
});
