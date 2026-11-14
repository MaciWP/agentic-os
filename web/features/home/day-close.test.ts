import { afterEach, describe, expect, test } from "bun:test";
import { dayKey, entryLine } from "../memory/journal.ts";
import { closedAt, DAY_CLOSED, journalsOf, lastClosed } from "./day-close.ts";

// bun test runs in UTC; each zone test sets its own and puts back the one it found.
const zone = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
afterEach(() => {
  process.env.TZ = zone;
});

describe("the last “Day closed” line", () => {
  test("is the last one in the note, among other entries", () => {
    const body =
      "# Diario\n\n- 09:12 standup notes\n- 18:05 Day closed\n- 18:30 one more thing\n- 19:40 Day closed\n";
    expect(lastClosed(body)).toEqual({ h: 19, m: 40 });
  });

  test("reads a 12-hour time, with a narrow space before PM or none", () => {
    expect(lastClosed("- 07:40 PM Day closed")).toEqual({ h: 19, m: 40 });
    expect(lastClosed("- 12:05 AM Day closed")).toEqual({ h: 0, m: 5 });
    expect(lastClosed("- 12:30pm Day closed")).toEqual({ h: 12, m: 30 });
  });

  test("ignores a line that only mentions it, and a note with none", () => {
    expect(lastClosed("- 10:00 Day closed early yesterday?\n- 10:05 the day closed")).toBeNull();
    expect(lastClosed("Day closed\n- Day closed")).toBeNull();
    expect(lastClosed("")).toBeNull();
  });

  test("reads back what “Close the day” writes, in this locale", () => {
    const now = new Date(2026, 9, 26, 19, 40, 30).getTime();
    const hm = lastClosed(entryLine(now, DAY_CLOSED));
    expect(hm).not.toBeNull();
    if (hm) expect(closedAt(dayKey(now), hm)).toBe(new Date(2026, 9, 26, 19, 40).getTime());
  });
});

describe("the close's instant", () => {
  test("is the local time of that day, on both sides of the October clock change", () => {
    process.env.TZ = "Europe/Madrid";
    // Summer time (UTC+2) the day before; winter time (UTC+1) from 25 October 03:00.
    expect(new Date(closedAt("2026-10-24", { h: 19, m: 40 })).toISOString()).toBe(
      "2026-10-24T17:40:00.000Z",
    );
    expect(new Date(closedAt("2026-10-25", { h: 19, m: 40 })).toISOString()).toBe(
      "2026-10-25T18:40:00.000Z",
    );
  });

  test("follows the zone the browser is in", () => {
    process.env.TZ = "America/New_York";
    expect(new Date(closedAt("2026-10-25", { h: 19, m: 40 })).toISOString()).toBe(
      "2026-10-25T23:40:00.000Z",
    );
    process.env.TZ = "UTC";
    expect(new Date(closedAt("2026-10-25", { h: 0, m: 0 })).toISOString()).toBe(
      "2026-10-25T00:00:00.000Z",
    );
  });
});

describe("the journals", () => {
  test("are the notes named by a day, in either language, newest first", () => {
    const docs = [
      { id: "notes:Journal 2026-10-24.md" },
      { id: "notes:ABC-12.md" },
      { id: "notes:Diario 2026-10-26.md" },
      { id: "claude-memory:Diario 2026-10-27.md" },
      { id: "notes:Diario 2026-10-25 copy.md" },
    ];
    expect(journalsOf(docs).map((d) => d.day)).toEqual(["2026-10-26", "2026-10-24"]);
  });
});
