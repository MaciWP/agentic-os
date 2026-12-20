import { describe, expect, test } from "bun:test";
import { paceRest, profileRest, slotOf, WEEK_HOURS, weeksBySlot } from "./projection.ts";

const H = 3_600_000;
// A Monday 00:00 in the zone the test runs in, so slots line up with hours from the start.
const MONDAY = new Date(2026, 10, 2).getTime();
const flat = (v: number | null) => Array(WEEK_HOURS).fill(v) as (number | null)[];

describe("profileRest", () => {
  test("needs two weeks with spend", () => {
    const one = { start: MONDAY, hours: 168, elapsed: 24, spent: 24, window: 24 };
    expect(profileRest({ ...one, weeks: [flat(1)] })).toBeNull();
    expect(profileRest({ ...one, weeks: [flat(1), flat(0)] })).toBeNull();
  });

  test("an unknown slot is averaged over the weeks that know it", () => {
    const gap = flat(2);
    gap.fill(null, 24, 48);
    const rest = profileRest({
      start: MONDAY,
      hours: 168,
      elapsed: 24,
      spent: 24,
      window: 24,
      weeks: [flat(1), gap],
    });
    // Day one's slots average 1.5, so this week (24 for 36 expected) is scaled by 2/3; day two
    // knows only the first week (1 an hour).
    expect(rest?.path.mid[23]).toBeCloseTo(24 + 24 * (2 / 3), 6);
    expect(rest?.projected).toBeCloseTo(24 + (24 + 120 * 1.5) * (2 / 3), 6);
  });
});

test("weeksBySlot drops the weeks that added nothing", () => {
  const weeks = weeksBySlot(MONDAY, 2, [{ h: 3, value: 5 }]);
  expect(weeks).toHaveLength(1);
  expect(weeks[0]?.[slotOf(MONDAY + 3 * H)]).toBe(5);
});

test("paceRest carries a steady pace to the end", () => {
  expect(paceRest(10, 2, 5, 2)).toEqual([12, 14, 16]);
});
