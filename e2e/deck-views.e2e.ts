import { expect, type Page, test } from "@playwright/test";
import { addDeck, origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// The Deck page's two views: Terminals and Canvas. Opening a Deck from the Canvas and coming
// back. Runs under e2e:isolated, never against the user's server.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
const views = (page: Page) => page.getByRole("group", { name: "Deck view" });
const view = (page: Page, name: string) => views(page).getByRole("button", { name, exact: true });
const canvas = (page: Page) => page.getByRole("region", { name: "Deck canvas" });
const zoom = (page: Page) => page.getByRole("group", { name: "Canvas zoom" }).locator("output");
// The view kept for a plain visit. The router writes the URL before React renders the view
// that stores it, so a test waits for this, not the URL, before it leaves the page.
const kept = (page: Page) => page.evaluate(() => localStorage.getItem("aos.mesa.view"));

test.beforeAll(async ({ request }) => {
  for (let n = 0; n < 2; n++) {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: "app" },
    });
    expect(res.ok()).toBe(true);
    ids.push((await res.json()).terminal.id);
  }
});
test.beforeEach(async ({ request, page }) => {
  const [first, second] = ids as [string, string];
  await resetWorkspace(request);
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: first });
  await addDeck(request, { id: "deck-2", name: "Review", ids: [second] });
  await page.goto("/terminals?deck=deck-1");
  await expect(page.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});

// The view seen last comes back on a plain visit (Back to Canvas is in the test below), and an old
// Mosaic link (the view was retired on 2026-12-07) opens Terminals, whatever view was seen last.
test("a plain visit keeps the view seen last; an old ?view=mosaic link opens Terminals", async ({
  page,
}) => {
  await expect(view(page, "Terminals")).toHaveAttribute("aria-pressed", "true");
  await view(page, "Canvas").click();
  await expect(page).toHaveURL(/view=canvas/);
  await expect.poll(() => kept(page)).toContain("canvas");
  await page.goto("/terminals");
  await expect(page).toHaveURL(/view=canvas/);
  await expect(canvas(page)).toBeVisible();
  // The overview has no rail: it already shows every Deck.
  await expect(page.getByRole("region", { name: "Decks and projects" })).toHaveCount(0);
  await view(page, "Terminals").click();
  await expect(page).not.toHaveURL(/view=/);
  await expect(page.getByRole("button", { name: /^Back to/ })).toHaveCount(0);
  await page.goto("/terminals");
  await expect(page).not.toHaveURL(/view=/);
  await page.goto("/terminals?view=mosaic");
  await expect(view(page, "Terminals")).toHaveAttribute("aria-pressed", "true");
  await expect(page).not.toHaveURL(/view=/);
  await expect(views(page).getByRole("button")).toHaveCount(2);
  // Even with the Canvas seen last, an old Mosaic link opens Terminals.
  await view(page, "Canvas").click();
  await expect(page).toHaveURL(/view=canvas/);
  await expect.poll(() => kept(page)).toContain("canvas");
  await page.goto("/terminals?view=mosaic");
  await expect(view(page, "Terminals")).toHaveAttribute("aria-pressed", "true");
  await expect(page).not.toHaveURL(/view=/);
});

test("Canvas puts every terminal on one canvas: zoom, ⇧1, arrows, and Enter on a card opens its Deck", async ({
  page,
}) => {
  const [, second] = ids as [string, string];
  await view(page, "Canvas").click();
  await expect(page).toHaveURL(/view=canvas/);
  await expect(canvas(page)).toBeVisible();
  await expect(page.locator("[data-card]")).toHaveCount(2);
  await expect(page.locator("[data-frame]")).toHaveCount(2);
  // It opens at 1:1, so a card's smallest text reads at 12 px or more (D13).
  await expect(zoom(page)).toHaveText("100 %");
  // Every element that holds text of its own, seen (not for screen readers only).
  const smallest = await page
    .locator("[data-card]")
    .first()
    .evaluate((card) =>
      Math.min(
        ...[card, ...card.querySelectorAll<HTMLElement>("*")]
          .filter(
            (el) =>
              [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()) &&
              el.getClientRects().length &&
              !el.closest(".sr-only"),
          )
          .map((el) => Number.parseFloat(getComputedStyle(el).fontSize)),
      ),
    );
  expect(smallest).toBeGreaterThanOrEqual(12);
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect(zoom(page)).not.toHaveText("100 %");
  // ⇧1 fits everything again: every card in sight.
  await page.locator(`[data-card="${second}"]`).focus();
  await page.keyboard.press("Shift+Digit1");
  const box = await canvas(page).boundingBox();
  for (const card of await page.locator("[data-card]").all()) {
    const r = await card.boundingBox();
    expect(r && box && r.x >= box.x && r.y >= box.y).toBe(true);
    expect(
      r && box && r.x + r.width <= box.x + box.width && r.y + r.height <= box.y + box.height,
    ).toBe(true);
  }
  // Arrows move the focus by position, and the canvas never scrolls under the camera.
  await page.keyboard.press("ArrowLeft");
  const moved = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el?.dataset.card ?? el?.dataset.frame ?? null;
  });
  expect(moved).not.toBeNull();
  expect(moved).not.toBe(second);
  expect(await canvas(page).evaluate((el) => el.scrollLeft + el.scrollTop)).toBe(0);
  await page.locator(`[data-card="${second}"]`).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/deck=deck-2/);
  await expect(page).not.toHaveURL(/view=/);
  await expect(view(page, "Terminals")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Back to Canvas" }).click();
  await expect(page).toHaveURL(/view=canvas/);
  await expect(canvas(page)).toBeVisible();
});

test("the bands wrap at the width the Canvas opened with, and again on Arrange", async ({
  page,
  request,
}) => {
  // Three Decks a card wide: two lines at 800 px, one at 1400.
  await addDeck(request, { id: "deck-3", name: "Empty", ids: [] });
  await page.setViewportSize({ width: 800, height: 700 });
  await view(page, "Canvas").click();
  const top = (id: string) =>
    page.locator(`[data-frame="${id}"]`).evaluate((el) => el.getBoundingClientRect().top);
  await expect(page.locator("[data-frame]")).toHaveCount(3);
  expect(await top("deck-3")).toBeGreaterThan(await top("deck-1"));
  // A wider window keeps the lines: nothing moves under the pointer.
  await page.setViewportSize({ width: 1400, height: 700 });
  await page.waitForTimeout(300);
  expect(await top("deck-3")).toBeGreaterThan(await top("deck-1"));
  // Arrange wraps them at the new width, though nothing was moved by hand.
  await page.getByRole("button", { name: "Arrange", exact: true }).click();
  await expect.poll(async () => (await top("deck-3")) - (await top("deck-1"))).toBe(0);
});

test("a click never leaves the Canvas: it focuses; a double click opens in place, Enter the Deck", async ({
  page,
}) => {
  const [first, second] = ids as [string, string];
  await view(page, "Canvas").click();
  const card = (id: string) => page.locator(`[data-card="${id}"]`);
  // Nothing opens, even a moment later: a navigation would land after the click.
  const stays = async () => {
    await page.waitForTimeout(300);
    // Opening a Deck drops `view=`.
    expect(page.url()).toMatch(/view=canvas/);
    await expect(page.locator("[data-expanded]")).toHaveCount(0);
  };
  await card(first).click();
  await expect(card(first)).toBeFocused();
  await stays();
  await card(second).click();
  await expect(card(second)).toBeFocused();
  // The Deck's frame: a click focuses its title, nothing opens; nor does Space.
  const frame = page.locator('[data-frame="deck-2"]');
  await frame.click();
  await expect(frame).toBeFocused();
  await page.keyboard.press(" ");
  await stays();
  // A double click opens the card in its place; Esc closes it, back on the card.
  await card(first).dblclick();
  await expect(page.locator(`[data-expanded="${first}"]`)).toBeVisible();
  expect(page.url()).toMatch(/view=canvas/);
  await page.keyboard.press("Escape");
  await expect(page.locator(`[data-expanded="${first}"]`)).toHaveCount(0);
  // A double click on the frame opens its Deck. The open card moved the camera to show it
  // whole: the frame is brought back into sight first, as the keys do.
  await frame.focus();
  await expect(frame).toBeInViewport();
  await frame.dblclick();
  await expect(page).toHaveURL(/deck=deck-2/);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });
  test("a tap opens the card in its place, the one way in with no keyboard", async ({ page }) => {
    const [first] = ids as [string];
    await view(page, "Canvas").tap();
    await page.locator(`[data-card="${first}"]`).tap();
    await expect(page.locator(`[data-expanded="${first}"]`)).toBeVisible();
    expect(page.url()).toMatch(/view=canvas/);
  });
});
