import { describe, expect, test } from "bun:test";
import { filtersOf, notSplitBy, tabOf, usageSearchOf } from "./queries.ts";

describe("the usage search string", () => {
  test("the bar's filters ride in the URL, each left out at its default", () => {
    expect(
      usageSearchOf({ scope: "none", hide: "grok,codex", unit: "tokens", color: "model" }),
    ).toEqual({ scope: "none", hide: "codex,grok", unit: "tokens", color: "model" });
    expect(usageSearchOf({ scope: "all", hide: "", unit: "money", color: "origin" })).toEqual({});
    expect(
      filtersOf({ scope: "ticket", hide: "codex,grok", unit: "tokens", color: "harness" }),
    ).toEqual({
      scope: "ticket",
      hidden: new Set(["codex", "grok"]),
      unit: "tokens",
      colorBy: "harness",
    });
    expect(filtersOf({})).toEqual({
      scope: "all",
      hidden: new Set(),
      unit: "money",
      colorBy: "origin",
    });
  });

  test("an unknown or hand-made value is dropped, never passed on", () => {
    expect(
      usageSearchOf({
        scope: "mine",
        hide: "Claude,../x,codex,codex",
        unit: "eur",
        color: "ticket",
        tab: "nope",
        offset: "-2",
        kind: "year",
      }),
    ).toEqual({ hide: "codex" });
    expect(usageSearchOf({ offset: "121" })).toEqual({});
    expect(usageSearchOf({ offset: 3, kind: "month" })).toEqual({ kind: "month", offset: 3 });
  });

  test("General is the default tab; a link to a ticket opens on spend", () => {
    expect(tabOf({})).toBe("general");
    expect(tabOf({ ticket: "ABC-1" })).toBe("spend");
    // Each default is left out; the other one is written, so a move keeps the open tab.
    expect(usageSearchOf({ tab: "general" })).toEqual({});
    expect(usageSearchOf({ tab: "spend" })).toEqual({ tab: "spend" });
    expect(usageSearchOf({ tab: "spend", ticket: "ABC-1" })).toEqual({ ticket: "ABC-1" });
    expect(usageSearchOf({ tab: "general", ticket: "goal:7" })).toEqual({
      ticket: "goal:7",
      tab: "general",
    });
    expect(usageSearchOf({ ticket: "../etc" })).toEqual({});
  });
});

describe("what a part of the page cannot cut", () => {
  const f = filtersOf({});
  test("no filter on, no line", () => {
    expect(notSplitBy(f, "money")).toBeNull();
    expect(notSplitBy(f, null)).toBeNull();
  });
  test("a ticket or harness filter is named; the unit only where amounts show", () => {
    expect(notSplitBy({ ...f, scope: "none" }, null)).toBe("Not split by ticket.");
    expect(notSplitBy({ ...f, scope: "ticket", hidden: new Set(["codex"]) }, null)).toBe(
      "Not split by ticket or harness.",
    );
    expect(notSplitBy({ ...f, unit: "tokens" }, "money")).toBe("Amounts in US$ only.");
    expect(notSplitBy({ ...f, unit: "tokens" }, null)).toBeNull();
    expect(notSplitBy({ ...f, unit: "tokens" }, "tokens")).toBeNull();
    expect(notSplitBy({ ...f, hidden: new Set(["grok"]) }, "tokens")).toBe(
      "Not split by harness; amounts in tokens.",
    );
  });
});
