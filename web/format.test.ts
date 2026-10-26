import { describe, expect, test } from "bun:test";
import { clockTime, minSec, plural, relativeTime } from "./format.ts";

describe("plural", () => {
  test("picks the word by count and writes the number the English way", () => {
    expect(plural(1, "note", "notes")).toBe("1 note");
    expect(plural(0, "note", "notes")).toBe("0 notes");
    expect(plural(12_345, "call", "calls")).toBe("12,345 calls");
  });
});

describe("relativeTime", () => {
  const now = Date.parse("2026-09-30T12:00:00Z");
  test("formats past times in English", () => {
    expect(relativeTime("2026-09-28T12:00:00Z", now)).toBe("2 days ago");
    expect(relativeTime("2026-09-30T11:59:30Z", now)).toBe("now");
  });
  test("returns empty text for an invalid date", () => {
    expect(relativeTime("not a date", now)).toBe("");
  });
});

describe("clockTime", () => {
  test("writes hours and minutes the English way, from a timestamp or an ISO string", () => {
    const at = new Date(2026, 9, 8, 7, 5).getTime();
    expect(clockTime(at)).toBe("07:05 AM");
    expect(clockTime(new Date(at).toISOString())).toBe("07:05 AM");
  });
});

describe("minSec", () => {
  test("writes minutes and two-digit seconds", () => {
    expect(minSec(0)).toBe("0:00");
    expect(minSec(65)).toBe("1:05");
    expect(minSec(3600)).toBe("60:00");
  });
});
