import { expect, type Page, test } from "@playwright/test";
import {
  getWorkspace,
  origin,
  railNew,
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

test("the rail's head is one row, Decks and a +: its menu makes a Deck, a block or a crew, and a terminal dropped on it opens a new Deck", async ({
  page,
  request,
}) => {
  const [id] = ids as [string];
  const head = page.getByRole("heading", { name: /^Decks/, level: 2 });
  const plus = page.getByRole("button", { name: "New deck, block or crew" });
  const middle = async (l: typeof plus) => {
    const b = await l.boundingBox();
    if (!b) throw new Error("not on screen");
    return b.y + b.height / 2;
  };
  // No filters and no row of buttons over the cards: the + sits in the head's row.
  await expect(page.getByRole("group", { name: "Filter decks" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New deck", exact: true })).toHaveCount(0);
  expect(Math.abs((await middle(head)) - (await middle(plus)))).toBeLessThan(3);
  for (const [width, height] of [
    [1280, 800],
    [2400, 1200],
  ] as const) {
    await page.setViewportSize({ width, height });
    await plus.click();
    await expect(page.getByRole("menuitem")).toHaveText(["Deck", "Block…", "Crew…"]);
    // The capture waits for the menu's fade-in to end.
    await expect(page.getByRole("menu")).toHaveCSS("opacity", "1");
    await page.screenshot({
      path: `data/evidence/ux/2026-12-05/deck-R6-despues/rail-plus-${width}.png`,
    });
    await page.keyboard.press("Escape");
    await expect(plus).toBeFocused();
  }
  // "Block…" opens its editor by the +, and the focus stays in it.
  await railNew(page, "Block…");
  await expect(page.getByRole("textbox", { name: "Block name" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Block name" })).toHaveCount(0);
  await railNew(page, "Crew…");
  // "Crew…" opens its dialog with the focus inside; Esc right away closes it, back to the +.
  const crew = page.getByRole("dialog", { name: "New crew" });
  await expect(crew).toBeVisible();
  await expect.poll(() => crew.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(crew).toHaveCount(0);
  await expect(plus).toBeFocused();
  // A loose terminal dropped on the + opens a new Deck with it.
  await expect(loose(page, id)).toBeVisible();
  // Held over the +, a tile rings it.
  const tile = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.setData("application/x-aos-tile", "held");
    return d;
  });
  await plus.dispatchEvent("dragover", { dataTransfer: tile });
  await expect(plus).toHaveAttribute("data-drop", "true");
  await plus.dispatchEvent("dragleave", { dataTransfer: tile });
  await expect(plus).not.toHaveAttribute("data-drop");
  await loose(page, id).dragTo(plus);
  await expect(tabs(page)).toHaveCount(2);
  await expect
    .poll(async () =>
      (await getWorkspace(request)).decks.some((m) => m.id !== "deck-1" && m.ids.includes(id)),
    )
    .toBe(true);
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
  await railNew(page, "Deck");
  await expect(tabs(page)).toHaveCount(2);
  const second = page.locator('[data-deck]:not([data-deck="deck-1"])');
  // The card fills the list's width and has no "⋯": its menu opens on the right click.
  const list = await page.getByRole("tablist").last().boundingBox();
  const row = await second.boundingBox();
  if (!list || !row) throw new Error("no box");
  expect(row.width).toBeGreaterThan(list.width - 12);
  await expect(page.getByRole("button", { name: "Options for Deck 2", exact: true })).toHaveCount(
    0,
  );
  await second.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Close deck/ }).click();
  await expect(tabs(page)).toHaveCount(1);
  await expect(page.getByRole("alertdialog", { name: "Close deck" })).toHaveCount(0);
  // Delete on one with a terminal asks; the terminal keeps running, outside the Decks.
  await railNew(page, "Deck");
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
  await railNew(page, "Block…");
  await page.getByRole("textbox", { name: "Block name" }).fill("Work");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await railNew(page, "Deck");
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
  await expect(page.locator("section:has([data-deck]) > h3 [data-block]")).toBeVisible();
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit block “Work”…" }).click();
  await page.getByRole("button", { name: "Delete block" }).click();
  await expect(page.locator("section > h3 [data-block]")).toHaveCount(0);
  await expect(tabs(page)).toHaveCount(2);
  expect((await getWorkspace(request)).blocks).toEqual([]);
});
