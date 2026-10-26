import { expect, type Page, test } from "@playwright/test";
import { addDeck, origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// The Deck page's three views: Terminals, Mosaic and Canvas. Opening a Deck from an overview
// and coming back. Runs under e2e:isolated, never against the user's server.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
const views = (page: Page) => page.getByRole("group", { name: "Deck view" });
const view = (page: Page, name: string) => views(page).getByRole("button", { name, exact: true });
const canvas = (page: Page) => page.getByRole("region", { name: "Deck canvas" });
const zoom = (page: Page) => page.getByRole("group", { name: "Canvas zoom" }).locator("output");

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

test("Mosaic shows every Deck; a cell opens it, Back returns, and a plain visit keeps the view", async ({
  page,
}) => {
  await expect(view(page, "Terminals")).toHaveAttribute("aria-pressed", "true");
  await view(page, "Mosaic").click();
  await expect(page).toHaveURL(/view=mosaic/);
  await expect(view(page, "Mosaic")).toHaveAttribute("aria-pressed", "true");
  const cells = page.locator("[data-deck-cell]");
  await expect(cells).toHaveCount(2);
  // The overview has no rail: it already shows every Deck.
  await expect(page.getByRole("region", { name: "Decks and projects" })).toHaveCount(0);
  await page.locator('[data-deck-cell="deck-2"]').click();
  await expect(page).toHaveURL(/deck=deck-2/);
  await expect(page).not.toHaveURL(/view=/);
  await expect(view(page, "Terminals")).toHaveAttribute("aria-pressed", "true");
  const back = page.getByRole("button", { name: "Back to Mosaic" });
  await back.click();
  await expect(page).toHaveURL(/view=mosaic/);
  await expect(page.locator('[data-deck-cell="deck-2"]')).toHaveAttribute("aria-current", "true");
  // The browser's Back leads there too; a plain visit returns to the view seen last.
  await page.goto("/terminals");
  await expect(page).toHaveURL(/view=mosaic/);
  await view(page, "Terminals").click();
  await expect(page).not.toHaveURL(/view=/);
  await expect(page.getByRole("button", { name: /^Back to/ })).toHaveCount(0);
  await page.goto("/terminals");
  await expect(page).not.toHaveURL(/view=/);
});

test("Canvas puts every terminal on one canvas: zoom, ⇧1, arrows, and a card opens its Deck", async ({
  page,
}) => {
  const [, second] = ids as [string, string];
  await view(page, "Canvas").click();
  await expect(page).toHaveURL(/view=canvas/);
  await expect(canvas(page)).toBeVisible();
  await expect(page.locator("[data-card]")).toHaveCount(2);
  await expect(page.locator("[data-frame]")).toHaveCount(2);
  const fitted = await zoom(page).textContent();
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect(zoom(page)).not.toHaveText(fitted ?? "");
  // ⇧1 fits everything again.
  await page.locator(`[data-card="${second}"]`).focus();
  await page.keyboard.press("Shift+Digit1");
  await expect(zoom(page)).toHaveText(fitted ?? "");
  // Arrows move the focus by position, and the canvas never scrolls under the camera.
  await page.keyboard.press("ArrowLeft");
  const moved = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el?.dataset.card ?? el?.dataset.frame ?? null;
  });
  expect(moved).not.toBeNull();
  expect(moved).not.toBe(second);
  expect(await canvas(page).evaluate((el) => el.scrollLeft + el.scrollTop)).toBe(0);
  await page.locator(`[data-card="${second}"]`).click();
  await expect(page).toHaveURL(/deck=deck-2/);
  await page.getByRole("button", { name: "Back to Canvas" }).click();
  await expect(page).toHaveURL(/view=canvas/);
  await expect(canvas(page)).toBeVisible();
});
