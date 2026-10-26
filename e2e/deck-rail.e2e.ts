import { expect, type Page, test } from "@playwright/test";
import {
  getWorkspace,
  origin,
  removeTerminals,
  resetWorkspace,
  workspaceIntent,
} from "./helpers.ts";

// The Deck list's own actions: close a Deck from its card, drop loose terminals on a card, and
// remove a block. Runs under e2e:isolated, never against the user's server.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
const loose = (page: Page, id: string) => page.locator(`[data-loose="${id}"]`);
const tabs = (page: Page) => page.getByRole("tab");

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
  await resetWorkspace(request);
  await page.goto("/terminals");
  await expect(page.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);
  // Late bars above the rail move it; drags measure once.
  await page.waitForLoadState("networkidle");
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});

test("a Deck closes from its card's menu; Delete asks first when it has terminals, and they wait outside the Decks", async ({
  page,
  request,
}) => {
  const [id] = ids as [string];
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: id });
  await page.reload();
  await expect(tabs(page)).toHaveCount(1);
  // An empty Deck closes at once.
  await page.getByRole("button", { name: "New deck", exact: true }).click();
  await expect(tabs(page)).toHaveCount(2);
  const second = page.locator('[data-deck]:not([data-deck="deck-1"])');
  await second.hover();
  // The card fills the list's width, its "⋯" at the right edge.
  const list = await page.getByRole("tablist").last().boundingBox();
  const row = await second.boundingBox();
  const more = page.getByRole("button", { name: "Options for Deck 2", exact: true });
  const x = await more.boundingBox();
  if (!list || !row || !x) throw new Error("no box");
  expect(row.width).toBeGreaterThan(list.width - 12);
  expect(list.x + list.width - (x.x + x.width)).toBeLessThan(12);
  await more.click();
  await page.getByRole("menuitem", { name: /^Close deck/ }).click();
  await expect(tabs(page)).toHaveCount(1);
  await expect(page.getByRole("alertdialog", { name: "Close deck" })).toHaveCount(0);
  // Delete on one with a terminal asks; the terminal keeps running, outside the Decks.
  await page.getByRole("button", { name: "New deck", exact: true }).click();
  const first = page.locator('[data-deck="deck-1"]');
  await first.focus();
  await page.keyboard.press("Delete");
  const ask = page.getByRole("alertdialog", { name: "Close deck" });
  await expect(ask).toContainText("1 terminals stay open");
  await ask.getByRole("button", { name: "Close deck" }).click();
  await expect(first).toHaveCount(0);
  await expect(loose(page, id)).toBeVisible();
  // Dragged from "Outside the decks" onto the open Deck, it goes into it.
  await loose(page, id).dragTo(tabs(page).first());
  await expect(loose(page, id)).toHaveCount(0);
  await expect(page.locator(`[data-terminal-id="${id}"]`)).toBeVisible();
});

test("a loose terminal dropped on a card joins that Deck, and a block removed from its editor keeps its Decks", async ({
  page,
  request,
}) => {
  const [, id] = ids as [string, string];
  await page.getByRole("button", { name: "New deck block" }).click();
  await page.getByRole("textbox", { name: "Block name" }).fill("Work");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("button", { name: "New deck", exact: true }).click();
  await expect(tabs(page)).toHaveCount(2);
  // Onto the Deck that is not open: it goes there, and that Deck opens.
  await expect(loose(page, id)).toBeVisible();
  await loose(page, id).dragTo(page.locator('[data-deck="deck-1"]'));
  await expect(loose(page, id)).toHaveCount(0);
  await expect
    .poll(async () => (await getWorkspace(request)).decks.find((m) => m.id === "deck-1")?.ids)
    .toContain(id);
  // In the block through its card's menu, then the block goes from its editor.
  const card = page.locator('[data-deck="deck-1"]');
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to block" }).click();
  await page.getByRole("menuitem", { name: "Work" }).click();
  await expect(card.locator("[data-block]")).toBeVisible();
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit block “Work”…" }).click();
  await page.getByRole("button", { name: "Delete block" }).click();
  await expect(card.locator("[data-block]")).toHaveCount(0);
  await expect(tabs(page)).toHaveCount(2);
  expect((await getWorkspace(request)).blocks).toEqual([]);
});
