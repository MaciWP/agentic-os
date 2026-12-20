import { describe, expect, test } from "bun:test";
import { memoryLevel } from "./level.ts";

const STALE = 90_000;
const feedAll = (pressures: number[]) => {
  const level = memoryLevel(STALE);
  for (const [i, pressure] of pressures.entries()) level.feed({ at: i * 30_000, pressure });
  return level.get((pressures.length - 1) * 30_000);
};

describe("memoryLevel", () => {
  test("one pressed tick raises the level at once", () => {
    expect(feedAll([1])).toBe("ok");
    expect(feedAll([1, 2])).toBe("warn");
    expect(feedAll([1, 4])).toBe("critical");
    expect(feedAll([2, 4])).toBe("critical");
  });

  test("it comes down only after two lower ticks in a row, to the worst of them", () => {
    expect(feedAll([4, 1])).toBe("critical");
    expect(feedAll([4, 1, 4, 1])).toBe("critical");
    expect(feedAll([4, 1, 1])).toBe("ok");
    expect(feedAll([4, 2, 1])).toBe("warn");
    expect(feedAll([4, 2, 1, 1, 1])).toBe("ok");
  });

  test("no tick, or only an old one, is no reading: ok", () => {
    expect(memoryLevel(STALE).get(0)).toBe("ok");
    const level = memoryLevel(STALE);
    level.feed({ at: 0, pressure: 4 });
    expect(level.get(STALE)).toBe("critical");
    expect(level.get(STALE + 1)).toBe("ok");
    // The first tick after the gap stands alone: the old critical does not hold it up.
    level.feed({ at: STALE + 1, pressure: 1 });
    expect(level.get(STALE + 1)).toBe("ok");
  });
});
