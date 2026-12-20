import { expect, test } from "@playwright/test";
import { terminal } from "../web/features/terminals/test-fixtures.ts";
import {
  addDeck,
  currentDeck,
  origin,
  railOf,
  removeTerminals,
  resetWorkspace,
  workspaceIntent,
} from "./helpers.ts";

// The Deck stack (deck-switcher.tsx): every Deck as a card, picked by keys or a click, opened with
// Enter, closed with Esc; flat with reduced motion. Runs under e2e:isolated, never against 4317.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];

test.beforeAll(async ({ request }) => {
  for (let n = 0; n < 3; n++) {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: "app" },
    });
    expect(res.ok()).toBe(true);
    ids.push((await res.json()).terminal.id);
  }
});
test.beforeEach(async ({ request, page }) => {
  const [first, second, third] = ids as [string, string, string];
  await resetWorkspace(request);
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: first });
  await addDeck(request, { id: "deck-2", name: "Review", ids: [second] });
  await addDeck(request, { id: "deck-3", name: "Lab", ids: [third] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/terminals?deck=deck-1");
  await expect(page.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});

const stack = (page: import("@playwright/test").Page) =>
  page.getByRole("dialog", { name: "Deck stack" });

// A click on the list's bottom left corner, where no card sits in either layout.
async function offCards(page: import("@playwright/test").Page) {
  const list = stack(page).getByRole("list", { name: "Decks" });
  const box = await list.boundingBox();
  if (!box) throw new Error("no Deck list");
  await list.click({ position: { x: 10, y: box.height - 10 } });
}

test("the stack opens on the current Deck, moves by keys and opens the one in hand", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Deck stack" }).click();
  const dialog = stack(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading")).toHaveText("Your 3 Decks");
  const cards = dialog.getByRole("list", { name: "Decks" }).getByRole("button");
  await expect(cards).toHaveCount(3);
  // The current Deck is in hand and holds the focus.
  await expect(cards.nth(0)).toBeFocused();
  await expect(cards.nth(0)).toHaveAttribute("aria-current", "page");
  // The cards fan in 3D: the next one sits back.
  const transform = await cards.nth(1).evaluate((el) => getComputedStyle(el).transform);
  expect(transform).not.toBe("none");

  await page.keyboard.press("ArrowRight");
  await expect(cards.nth(1)).toBeFocused();
  await expect(cards.nth(1)).toHaveAccessibleName(/^2 of 3: /);
  await page.keyboard.press("3");
  await expect(cards.nth(2)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(cards.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await currentDeck(page))?.id).toBe("deck-2");
  await expect(page).toHaveURL(/deck=deck-2/);
});

test("Esc and a click around the cards close it without changing Deck; ⌘K opens it too", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Deck stack" }).click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await expect(stack(page)).toHaveCount(0);
  await expect(page).toHaveURL(/deck=deck-1/);
  // Back to the button that opened it, as a dialog does.
  await expect(page.getByRole("button", { name: "Deck stack" })).toBeFocused();

  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Deck stack");
  await page.keyboard.press("Enter");
  await expect(stack(page)).toBeVisible();
  // Off the cards, inside the list's area: the list covers most of the dim.
  await offCards(page);
  await expect(stack(page)).toHaveCount(0);
  await expect(page).toHaveURL(/deck=deck-1/);
});

test("with reduced motion the cards lie flat and a click on one picks it, a second opens it", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Deck stack" }).click();
  await offCards(page);
  await expect(stack(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Deck stack" }).click();
  const cards = stack(page).getByRole("list", { name: "Decks" }).getByRole("button");
  await expect(cards).toHaveCount(3);
  for (let n = 0; n < 3; n++)
    expect(await cards.nth(n).evaluate((el) => getComputedStyle(el).transform)).toBe("none");
  // Side by side, none over another.
  const [a, b] = [await cards.nth(0).boundingBox(), await cards.nth(1).boundingBox()];
  expect(a && b && (b.x >= a.x + a.width || b.y >= a.y + a.height)).toBe(true);
  await cards.nth(2).click();
  await expect(cards.nth(2)).toBeFocused();
  await expect(stack(page)).toBeVisible();
  await cards.nth(2).click();
  await expect(stack(page)).toHaveCount(0);
  await expect.poll(async () => (await currentDeck(page))?.id).toBe("deck-3");
});

test("the stack keeps the rail's order, names what waits and puts its question first", async ({
  page,
  request,
}) => {
  const [first, second, third] = ids as [string, string, string];
  // No page may watch the stub replace the real states (deck-tabs.e2e.ts says why).
  await page.goto("about:blank");
  const agent = (id: string, state: "working" | "needs_you", extra = {}) =>
    terminal({ id, agent: { sessionId: `s-${id}`, state, ...extra } });
  await page.route(
    (url) => url.pathname === "/api/terminals",
    (route) =>
      route.request().method() !== "GET"
        ? route.continue()
        : route.fulfill({
            json: {
              terminals: [
                terminal({ id: first, harness: "shell" }),
                terminal({ id: second, harness: "shell" }),
                terminal({ id: third, harness: "shell" }),
                agent("sw-work", "working"),
                terminal({ id: "sw-shell", harness: "shell" }),
                agent("sw-ask", "needs_you", { asks: "question", question: "Which branch?" }),
              ],
            },
          }),
  );
  await workspaceIntent(request, { kind: "create", deck: "d-work", name: "Work", tile: "sw-work" });
  // The asking terminal comes second in its Deck: its card lists it first all the same.
  await workspaceIntent(request, { kind: "create", deck: "d-ask", name: "Ask", tile: "sw-shell" });
  await workspaceIntent(request, { kind: "add", deck: "d-ask", tile: "sw-ask" });
  await workspaceIntent(request, {
    kind: "block-create",
    block: "b-now",
    name: "Now",
    color: "green",
    decks: ["deck-2", "deck-3", "d-work"],
  });
  await workspaceIntent(request, {
    kind: "block-create",
    block: "b-later",
    name: "Later",
    color: "blue",
    decks: ["d-ask"],
  });
  await page.goto("/terminals?deck=deck-2");
  await expect(page.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);
  const rail = railOf(page).locator("[role=tab][data-deck]");
  await expect(railOf(page).locator('[role=tab][data-deck="d-ask"]')).toHaveAttribute(
    "data-wait",
    "asks",
  );
  const railOrder = await rail.evaluateAll((els) => els.map((el) => el.getAttribute("data-deck")));

  await page.getByRole("button", { name: "Deck stack" }).click();
  const cards = stack(page).getByRole("list", { name: "Decks" }).getByRole("button");
  const order = await cards.evaluateAll((els) => els.map((el) => el.getAttribute("data-deck")));
  expect(order.filter((id) => railOrder.includes(id))).toEqual(railOrder);
  // The asking Deck: its wait's colour, its question, its asking terminal on the first row.
  const ask = stack(page).locator('[data-deck="d-ask"]');
  await expect(ask).toHaveAttribute("data-wait", "asks");
  await expect(ask).toContainText("❯ Which branch?");
  await expect(ask.locator("[data-row]").first()).toHaveAttribute("data-row", "sw-ask");
  await expect(ask).toHaveAccessibleDescription(/Block Later\./);
  // The header names it, wherever its card is, and takes the pick there.
  const jump = stack(page).locator('[data-part="first-wait"]');
  await expect(jump).toHaveText("Ask waits for you");
  await jump.click();
  await expect(ask).toBeFocused();
  await expect(jump).toHaveCount(0);
  // Faces are opaque: no card shows the text of the one behind it.
  // Read once the 350 ms move has settled.
  for (const card of await cards.all())
    await expect.poll(() => card.evaluate((el) => getComputedStyle(el).opacity)).toMatch(/^[01]$/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/deck=d-ask/);
});

test("eight Decks fan out whole: the card in hand faces you, every neighbour fits the screen", async ({
  page,
  request,
}) => {
  const [first, second, third] = ids as [string, string, string];
  const fans = ["fan-1", "fan-2", "fan-3", "fan-4", "fan-5"];
  await page.goto("about:blank");
  await page.route(
    (url) => url.pathname === "/api/terminals",
    (route) =>
      route.request().method() !== "GET"
        ? route.continue()
        : route.fulfill({
            json: {
              terminals: [first, second, third, ...fans].map((id) =>
                terminal({ id, harness: "shell" }),
              ),
            },
          }),
  );
  for (const id of fans)
    await workspaceIntent(request, { kind: "create", deck: `d-${id}`, name: id, tile: id });
  await page.goto("/terminals?deck=deck-1");
  await expect(page.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Deck stack" }).click();
  const dialog = stack(page);
  const cards = dialog.getByRole("list", { name: "Decks" }).getByRole("button");
  await expect(cards).toHaveCount(8);
  await page.keyboard.press("4");
  await expect(cards.nth(3)).toBeFocused();
  await expect(dialog.locator('[data-part="position"]')).toHaveText("4 of 8");
  // Read once the 350 ms move has settled: three a side are shown, the eighth is not.
  const turn = (i: number) =>
    cards.nth(i).evaluate((el) => Math.abs(new DOMMatrix(getComputedStyle(el).transform).m13));
  await expect.poll(() => turn(3)).toBeLessThan(0.01);
  await expect.poll(() => turn(0)).toBeGreaterThan(0.3);
  await expect.poll(() => cards.nth(7).evaluate((el) => getComputedStyle(el).opacity)).toBe("0");
  // A neighbour on either side shows where its title starts: nothing in front of it there.
  const titleSeen = (i: number) =>
    cards.nth(i).evaluate((card) => {
      const r = card.querySelector('[data-part="title"]')?.getBoundingClientRect();
      if (!r) return false;
      const hit = document.elementFromPoint(r.left + 12, r.top + r.height / 2);
      return !!hit && card.contains(hit);
    });
  await expect.poll(() => titleSeen(2), { message: "the card before" }).toBe(true);
  await expect.poll(() => titleSeen(4), { message: "the card after" }).toBe(true);
  const width = page.viewportSize()?.width ?? 0;
  for (let i = 0; i < 7; i++) {
    const box = await cards.nth(i).boundingBox();
    if (!box) throw new Error(`card ${i + 1} has no box`);
    expect(box.x, `card ${i + 1} starts on screen`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `card ${i + 1} ends on screen`).toBeLessThanOrEqual(width);
  }
});

test("⌥Tab switches Deck like Alt+Tab: held, each Tab one on, Shift one back, let go opens", async ({
  page,
}) => {
  // From inside a terminal: the keys are the page's, the shell never sees them.
  const xterm = page.locator(".xterm-helper-textarea").first();
  await xterm.focus();
  await expect(xterm).toBeFocused();
  const cards = stack(page).getByRole("list", { name: "Decks" }).getByRole("button");
  await page.keyboard.down("Alt");
  await page.keyboard.press("Tab");
  await expect(stack(page)).toBeVisible();
  await expect(cards.nth(1)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cards.nth(2)).toBeFocused();
  // Round the end, then back.
  await page.keyboard.press("Tab");
  await expect(cards.nth(0)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(cards.nth(2)).toBeFocused();
  await page.keyboard.up("Alt");
  await expect(stack(page)).toHaveCount(0);
  await expect.poll(async () => (await currentDeck(page))?.id).toBe("deck-3");

  // Esc while held leaves the Deck as it was, and letting go after it opens nothing.
  await page.keyboard.down("Alt");
  await page.keyboard.press("Tab");
  await expect(stack(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(stack(page)).toHaveCount(0);
  await page.keyboard.up("Alt");
  await expect.poll(async () => (await currentDeck(page))?.id).toBe("deck-3");
});
