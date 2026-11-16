import { describe, expect, test } from "bun:test";
import { SETTLE_MS, settledAt, track } from "./canvas-wait.ts";

describe("track", () => {
  test("a new wait starts now, a kept one keeps its time, an ended one goes", () => {
    const a = track(new Map(), new Set(["a"]), 100);
    expect([...a]).toEqual([["a", 100]]);
    const b = track(a, new Set(["a", "b"]), 500);
    expect([...b]).toEqual([
      ["a", 100],
      ["b", 500],
    ]);
    expect([...track(b, new Set(["b"]), 900)]).toEqual([["b", 500]]);
  });

  test("what already waits when the Canvas opens starts past the margin", () => {
    const opened = track(new Map(), new Set(["a"]), 5000 - SETTLE_MS);
    expect([...settledAt(opened, 5000).settled]).toEqual(["a"]);
  });

  test("nothing changed: the same map, so nothing draws again", () => {
    const a = track(new Map(), new Set(["a"]), 100);
    expect(track(a, new Set(["a"]), 9000)).toBe(a);
  });
});

describe("settledAt", () => {
  test("only waits past the margin show, and the next one says when", () => {
    const since = new Map([
      ["old", 0],
      ["new", 2000],
    ]);
    const at1s = settledAt(since, 1000);
    expect([...at1s.settled]).toEqual([]);
    expect(at1s.next).toBe(SETTLE_MS);
    const at4s = settledAt(since, 4000);
    expect([...at4s.settled]).toEqual(["old"]);
    expect(at4s.next).toBe(2000 + SETTLE_MS);
    expect(settledAt(since, 6000)).toEqual({ settled: new Set(["old", "new"]), next: null });
  });
});
