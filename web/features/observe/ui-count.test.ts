import { describe, expect, test } from "bun:test";
import { MAX_UI_BATCH, UI_CONTROLS } from "../../../shared/observe/controls.ts";
import { PAGES } from "../palette/items.ts";
import { counter, pageControl } from "./ui-count.ts";

describe("counter", () => {
  test("a burst leaves as one batch after the delay", async () => {
    const sent: string[][] = [];
    const c = counter(async (ids) => sent.push(ids), 10);
    c.count("page.deck");
    c.count("palette.open");
    c.count("page.deck");
    expect(sent).toEqual([]);
    await Bun.sleep(30);
    expect(sent).toEqual([["page.deck", "palette.open", "page.deck"]]);
  });

  test("a full batch leaves at once, and flush sends what is left", () => {
    const sent: string[][] = [];
    const c = counter(async (ids) => sent.push(ids), 60_000);
    for (let i = 0; i < MAX_UI_BATCH + 1; i++) c.count("page.home");
    expect(sent.map((b) => b.length)).toEqual([MAX_UI_BATCH]);
    c.flush();
    expect(sent.map((b) => b.length)).toEqual([MAX_UI_BATCH, 1]);
    c.flush();
    expect(sent).toHaveLength(2);
  });

  test("a failed send drops its batch and the next one still leaves", async () => {
    const sent: string[][] = [];
    let fail = true;
    const c = counter(async (ids) => {
      if (fail) throw new Error("offline");
      sent.push(ids);
    }, 60_000);
    const warn = console.warn;
    console.warn = () => {};
    try {
      c.count("page.usage");
      c.flush();
      await Bun.sleep(0);
      fail = false;
      c.count("page.health");
      c.flush();
      await Bun.sleep(0);
    } finally {
      console.warn = warn;
    }
    expect(sent).toEqual([["page.health"]]);
  });
});

describe("pageControl", () => {
  test("each main-menu page by its first path segment; other paths count nothing", () => {
    expect(pageControl("/")).toBe("page.home");
    expect(pageControl("/terminals")).toBe("page.deck");
    expect(pageControl("/docs")).toBe("page.notes");
    expect(pageControl("/observe")).toBe("page.observe");
    expect(pageControl("/usage/anything")).toBe("page.usage");
    expect(pageControl("/phone")).toBeUndefined();
  });
});

test("every main-menu page has a counted control, so a new page cannot go uncounted", () => {
  for (const p of PAGES) expect(UI_CONTROLS).toContain(pageControl(p.to) as never);
});
