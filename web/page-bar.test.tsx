import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { PageBar, PageTitle } from "./page-bar.tsx";

describe("PageBar", () => {
  test("outside the Shell there is no slot, so the bar shows in place as its own row", () => {
    const html = renderToString(
      <PageBar>
        <h1>Deck</h1>
      </PageBar>,
    );
    expect(html).toContain("<h1>Deck</h1>");
    expect(html).toContain("border-b");
  });
});

describe("PageTitle", () => {
  test("is the page's h1 at the same 15px semibold on every page", () => {
    expect(renderToString(<PageTitle>Usage</PageTitle>)).toBe(
      '<h1 class="shrink-0 text-[0.9375rem] font-semibold md:sr-only">Usage</h1>',
    );
  });
});
