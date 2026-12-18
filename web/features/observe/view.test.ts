import { describe, expect, test } from "bun:test";
import type { PainReading } from "../../../shared/observe/pain.ts";
import { CONFIRMED, changeOf, groupsOf, seriesText, spanText, timesIn, valueText } from "./view.ts";

const reading = (over: Partial<PainReading>): PainReading => ({
  id: "C1",
  title: "Event-loop stalls",
  kind: "historical",
  at: "2026-12-06T12:46:00.000Z",
  since: "2026-11-29T12:46:00.000Z",
  value: 14.8,
  unit: "%",
  previous: 6.3,
  better: "lower",
  series: [],
  verdict: "bad",
  action: "Move the ingest off the main thread.",
  coverage: "Awake minutes only.",
  harnesses: ["claude"],
  byProject: null,
  ...over,
});

describe("groupsOf", () => {
  test("shows confirmed figures, lists the rest by name, and keeps A1 for the quota section", () => {
    const groups = groupsOf([
      reading({ id: "A1" }),
      reading({ id: "A2c" }),
      reading({ id: "C1" }),
      reading({ id: "C5b", value: null, notComparable: "counting since …" }),
    ]);
    expect(groups.map((g) => g.letter)).toEqual(["A", "C"]);
    const [a, c] = groups;
    expect(a?.shown).toEqual([]);
    expect(a?.waiting.map((r) => r.id)).toEqual(["A2c"]);
    expect(c?.shown.map((r) => r.id)).toEqual(["C1"]);
    expect(c?.counting.map((r) => r.id)).toEqual(["C5b"]);
  });

  test("a live bad reading comes before a historical watch, as the CLI prints them", () => {
    const [c] = groupsOf([
      reading({ id: "C5", verdict: "watch" }),
      reading({ id: "C3", kind: "live", verdict: "bad" }),
    ]);
    expect(c?.shown.map((r) => r.id)).toEqual(["C3", "C5"]);
  });

  test("a group with nothing to show is left out", () => {
    expect(groupsOf([reading({ id: "A1" })])).toEqual([]);
  });

  test("every confirmed id names the post that confirmed it", () => {
    for (const post of Object.values(CONFIRMED)) expect(post).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("valueText", () => {
  test("a count has no unit word; other units follow the figure", () => {
    expect(valueText(1460, "count")).toBe("1,460");
    expect(valueText(14.83, "%")).toBe("14.8 %");
    expect(valueText(33.9, "h")).toBe("33.9 h");
  });
});

describe("changeOf", () => {
  test("worse and better follow which way is good, in points for a percent", () => {
    expect(changeOf(reading({}))).toEqual({
      kind: "change",
      text: "+8.5 points against the window before",
      worse: true,
    });
    expect(changeOf(reading({ value: 40, previous: 50, unit: "count", better: "higher" }))).toEqual(
      { kind: "change", text: "−10 against the window before", worse: true },
    );
  });

  test("the reason the windows cannot be compared wins over a change", () => {
    expect(changeOf(reading({ notComparable: "the window before judged 197 of 203" }))).toEqual({
      kind: "none",
      text: "the window before judged 197 of 203",
    });
  });

  test("a live figure compared with its snapshot says a week before", () => {
    const r = reading({ kind: "live", previousAt: "2026-11-29T12:00:00.000Z", previous: 10 });
    expect(changeOf(r)).toMatchObject({ text: "+4.8 points against a week before" });
  });

  test("no previous figure is said, never a zero change", () => {
    expect(changeOf(reading({ previous: null }))).toEqual({
      kind: "none",
      text: "nothing before to compare",
    });
    expect(changeOf(reading({ previous: 14.8 }))).toMatchObject({ worse: null });
  });
});

describe("spanText and seriesText", () => {
  test("a window names both ends in UTC; a live figure names when it was read", () => {
    expect(spanText(reading({}))).toBe("Nov 29 – Dec 6 at 12:46 UTC");
    expect(spanText(reading({ since: null }))).toBe("read Dec 6 at 12:46 UTC");
  });

  test("a week with no data reads no data, never zero", () => {
    expect(
      seriesText(
        reading({
          series: [
            { weekStart: "2026-11-23T00:00:00.000Z", value: null },
            { weekStart: "2026-11-30T00:00:00.000Z", value: 6.5 },
          ],
        }),
      ),
    ).toBe("Nov 23: no data, Nov 30: 6.5 %");
    expect(seriesText(reading({ series: [] }))).toBe("no weekly history yet");
  });
});

describe("timesIn", () => {
  test("rewrites the ISO times of a server sentence and keeps the rest", () => {
    expect(
      timesIn("counting since 2026-12-06T12:31:00.000Z; first figure due 2026-12-20T12:34Z"),
    ).toBe("counting since Dec 6 at 12:31 UTC; first figure due Dec 20 at 12:34 UTC");
  });
});
