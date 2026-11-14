import { describe, expect, test } from "bun:test";
import type { DocSummary } from "./queries.ts";
import { dayAt, inRange, rangeOf, riverBuckets, windowDays } from "./river.ts";

// bun test runs in UTC; these pin a zone with a DST change to catch day maths done in UTC.
// The saved zone comes back as it was, never unset.
const inZone = <T>(tz: string, fn: () => T): T => {
  const saved = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    process.env.TZ = saved;
  }
};

const doc = (id: string, source: DocSummary["source"], iso: string): DocSummary => ({
  id,
  source,
  rel: `${id}.md`,
  title: id,
  description: null,
  mtime: new Date(iso).getTime(),
});

describe("the river's window", () => {
  test("thirteen Monday-first weeks that end on this week's Sunday", () => {
    // Wednesday 21 October 2026.
    const days = windowDays(new Date("2026-10-21T10:00:00").getTime());
    expect(days).toHaveLength(91);
    expect(days[0]).toBe("2026-07-27");
    expect(days.at(-1)).toBe("2026-10-25");
    expect(new Date(`${days[0]}T12:00:00`).getDay()).toBe(1);
    expect(days).toContain("2026-10-21");
  });

  test("a Monday starts the last week, so six days after it are still to come", () => {
    const days = windowDays(new Date("2026-10-26T09:00:00").getTime());
    expect(days.indexOf("2026-10-26")).toBe(84);
    expect(days.at(-1)).toBe("2026-11-01");
  });

  test("keeps one key per local day across the end of summer time", () => {
    inZone("Europe/Madrid", () => {
      const days = windowDays(new Date("2026-10-27T10:00:00+01:00").getTime());
      expect(new Set(days).size).toBe(91);
      expect(days.slice(83, 86)).toEqual(["2026-10-25", "2026-10-26", "2026-10-27"]);
    });
  });
});

describe("the river's buckets", () => {
  test("each source's notes by day, the lit ones counted apart, older ones left out", () => {
    const days = windowDays(new Date("2026-10-21T10:00:00").getTime());
    const docs = [
      doc("a", "notes", "2026-10-20T09:00:00"),
      doc("b", "notes", "2026-10-20T18:00:00"),
      doc("c", "notes", "2026-10-02T09:00:00"),
      doc("d", "codex", "2026-10-20T09:00:00"),
      doc("old", "notes", "2026-03-01T09:00:00"),
    ];
    const rows = riverBuckets(docs, days, (d) => d.id !== "b");
    expect(rows.get("notes")).toEqual([
      { i: days.indexOf("2026-10-02"), n: 1, lit: 1 },
      { i: days.indexOf("2026-10-20"), n: 2, lit: 1 },
    ]);
    expect(rows.get("codex")).toEqual([{ i: days.indexOf("2026-10-20"), n: 1, lit: 1 }]);
    expect(rows.has("grok")).toBe(false);
  });

  test("a note late on the night of the DST change falls on its local day", () => {
    inZone("Europe/Madrid", () => {
      const days = windowDays(new Date("2026-10-27T10:00:00+01:00").getTime());
      // 23:30 on Sunday 25 October in Madrid, a day of 25 hours, is 22:30 UTC.
      const rows = riverBuckets([doc("late", "notes", "2026-10-25T23:30:00+01:00")], days);
      expect(rows.get("notes")).toEqual([{ i: days.indexOf("2026-10-25"), n: 1, lit: 1 }]);
    });
  });
});

describe("the range", () => {
  const days = windowDays(new Date("2026-10-21T10:00:00").getTime());
  const today = "2026-10-21";

  test("a drag in either direction gives the same range, never past today", () => {
    const i = days.indexOf("2026-10-12");
    expect(rangeOf(days, i, i + 3, today)).toEqual({ from: "2026-10-12", to: "2026-10-15" });
    expect(rangeOf(days, i + 3, i, today)).toEqual({ from: "2026-10-12", to: "2026-10-15" });
    expect(rangeOf(days, i, 90, today)).toEqual({ from: "2026-10-12", to: today });
    expect(rangeOf(days, -4, 0, today)).toEqual({ from: "2026-07-27", to: "2026-07-27" });
  });

  test("both ends are included, by local day", () => {
    const r = { from: "2026-10-12", to: "2026-10-15" };
    expect(inRange({ mtime: new Date("2026-10-12T00:00:00").getTime() }, r)).toBe(true);
    expect(inRange({ mtime: new Date("2026-10-15T23:59:00").getTime() }, r)).toBe(true);
    expect(inRange({ mtime: new Date("2026-10-11T23:59:00").getTime() }, r)).toBe(false);
    expect(inRange({ mtime: new Date("2026-10-16T00:00:00").getTime() }, r)).toBe(false);
    expect(inRange({ mtime: 0 }, null)).toBe(true);
  });

  test("a point on the axis maps to its day, the edges kept inside", () => {
    expect(dayAt(0, 91)).toBe(0);
    expect(dayAt(0.5, 91)).toBe(45);
    expect(dayAt(1, 91)).toBe(90);
    expect(dayAt(-0.2, 91)).toBe(0);
  });
});
