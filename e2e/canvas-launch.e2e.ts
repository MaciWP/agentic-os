import { expect, type Page, test } from "@playwright/test";
import {
  addDeck,
  getWorkspace,
  mainName,
  origin,
  projectsOf,
  railShows,
  removeTerminals,
  resetWorkspace,
  workspaceIntent,
} from "./helpers.ts";

// Dropping to launch on the Canvas: a place dragged from the projects tree launches in the
// Deck it is dropped on, where it was dropped, or in a new Deck on the background; a ticket
// opens the same dialog; a full Deck says so before anything launches; a drag taken out of
// the Canvas launches nothing. Only shells start. Runs under e2e:isolated.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];

test.beforeAll(async ({ request }) => {
  const res = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  expect(res.ok(), await res.text()).toBe(true);
  ids.push((await res.json()).terminal.id);
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});
test.beforeEach(async ({ request, page }) => {
  await resetWorkspace(request);
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: ids[0] ?? "" });
  await railShows(page, "projects");
});

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`).locator("..");
const canvas = (page: Page) => page.getByRole("region", { name: "Deck canvas" });
const posted = (page: Page) => {
  const out: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/terminals") out.push(r.url());
  });
  return out;
};
async function open(page: Page) {
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator("[data-card]")).toHaveCount(1);
}
// A drag as the browser fires it, with `data` in its DataTransfer, over `at` (page pixels):
// the drop, or (out) a leave to outside the page.
async function dragOver(
  page: Page,
  at: { x: number; y: number },
  data: Record<string, string>,
  end: "drop" | "out",
) {
  await canvas(page).evaluate(
    (el, { at, data, end }) => {
      const dt = new DataTransfer();
      for (const [t, v] of Object.entries(data)) dt.setData(t, v);
      const fire = (type: string, extra: object = {}) =>
        el.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX: at.x,
            clientY: at.y,
            dataTransfer: dt,
            ...extra,
          }),
        );
      fire("dragover");
      if (end === "drop") fire("drop");
      else fire("dragleave", { relatedTarget: null });
    },
    { at, data, end },
  );
}
const BRING = "application/x-aos-bring";

// The terminal launched into Deck 1 once it has its place there; "" until then.
async function placedNew(page: Page) {
  const deck = (await getWorkspace(page.request)).decks[0];
  const made = deck?.ids.find((id) => id !== ids[0]) ?? "";
  return made && deck?.pos?.[made] ? made : "";
}

test("a place dragged from the tree onto a Deck launches there, where it was dropped", async ({
  page,
}) => {
  await open(page);
  // The sources beside the Canvas: the projects tree, its rows dragged out to launch.
  await page.getByRole("button", { name: "Sources" }).click();
  const sources = page.getByRole("complementary", { name: "Sources" });
  await expect(sources.getByRole("status", { name: "Loading" })).toHaveCount(0, {
    timeout: 30_000,
  });
  const p = await projectsOf(page);
  const own = p.repos.find((r) => r.location === p.app.location);
  if (own) {
    const unfold = sources.getByRole("button", { name: `Expand ${own.id}`, exact: true });
    if (await unfold.count()) await unfold.click();
  }
  const app = {
    name: own ? mainName(own) : p.app.label,
    row: sources.locator(`[data-node="${p.app.location}"]`),
  };
  const f = await frame(page, "deck-1").boundingBox();
  if (!f) throw new Error("no frame");
  // The data path, not the gesture: the row's own dragstart fills the DataTransfer the Canvas's
  // drop reads. Playwright's native drag from this aside starts no session (with dragTo or the
  // mouse), so the hand drag is checked by hand.
  const dt = await page.evaluateHandle(() => new DataTransfer());
  await app.row.dispatchEvent("dragstart", { dataTransfer: dt });
  const drop = { x: f.x + f.width - 60, y: f.y + f.height - 40 };
  const at = { clientX: drop.x, clientY: drop.y, dataTransfer: dt };
  await canvas(page).dispatchEvent("dragover", at);
  await canvas(page).dispatchEvent("drop", at);
  const dialog = page.getByRole("dialog", { name: `Launch in ${app.name}` });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Shell", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  // Added, then placed: two intents, so wait for the place.
  await expect.poll(() => placedNew(page)).toBeTruthy();
  const made = await placedNew(page);
  ids.push(made);
  const deck = (await getWorkspace(page.request)).decks[0];
  await expect(page.locator("[data-card]")).toHaveCount(2);
  // Where it was dropped: centred on the drop, from the frame's corner (at zoom 1, as the view
  // fits a single small Deck). The view fits again once the frame grows, so screen pixels move.
  const z = (await page.locator(`[data-card="${made}"]`).boundingBox())?.width ?? 0;
  expect(Math.abs(z - 248)).toBeLessThan(4);
  expect(deck?.pos?.[made]).toEqual({
    x: Math.round(drop.x - f.x - 124),
    y: Math.round(drop.y - f.y - 70),
  });
});

test("on the background it launches in a new Deck there; a ticket opens the same dialog", async ({
  page,
}) => {
  await open(page);
  const c = await canvas(page).boundingBox();
  const f = await frame(page, "deck-1").boundingBox();
  if (!c || !f) throw new Error("no canvas");
  const background = { x: c.x + c.width - 30, y: c.y + c.height - 30 };
  expect(background.x > f.x + f.width || background.y > f.y + f.height).toBe(true);

  // A ticket: the dialog for it; Esc closes it and nothing starts.
  const sent = posted(page);
  await dragOver(page, background, { [BRING]: JSON.stringify({ ticket: "PROJ-1" }) }, "drop");
  const ticket = page.getByRole("dialog", { name: "Launch an agent for PROJ-1" });
  await expect(ticket).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ticket).toHaveCount(0);
  expect(sent).toEqual([]);

  // A place: a new Deck at the drop, with the new shell in it.
  await dragOver(
    page,
    background,
    { "application/x-aos-location": JSON.stringify({ location: "app", label: "app" }) },
    "drop",
  );
  await page
    .getByRole("dialog", { name: "Launch in app" })
    .getByRole("button", { name: "Shell", exact: true })
    .click();
  // Made, then placed: two intents, so wait for the place.
  await expect.poll(async () => (await getWorkspace(page.request)).decks[1]?.at).toBeTruthy();
  const made = (await getWorkspace(page.request)).decks[1];
  ids.push(...(made?.ids ?? []));
  expect(made?.ids).toHaveLength(1);
  await expect(page.locator("[data-card]")).toHaveCount(2);
  expect(page.url()).toContain("view=canvas");

  // Left of the fitted Decks the Canvas's units are negative: the new Deck takes the edge, and
  // its place is kept (a negative one would be refused).
  const left = { x: c.x + 20, y: c.y + c.height / 2 };
  expect(left.x < f.x).toBe(true);
  await dragOver(
    page,
    left,
    { "application/x-aos-location": JSON.stringify({ location: "app", label: "app" }) },
    "drop",
  );
  await page
    .getByRole("dialog", { name: "Launch in app" })
    .getByRole("button", { name: "Shell", exact: true })
    .click();
  await expect.poll(async () => (await getWorkspace(page.request)).decks[2]?.at).toBeTruthy();
  const edge = (await getWorkspace(page.request)).decks[2];
  ids.push(...(edge?.ids ?? []));
  expect(edge?.at?.x).toBe(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a full Deck refuses before launching; a drag taken out launches nothing", async ({
  page,
  request,
}) => {
  await addDeck(request, {
    id: "deck-2",
    name: "Full",
    ids: ["code:a", "code:b", "code:c", "code:d", "code:e", "code:f"],
  });
  await open(page);
  const full = await frame(page, "deck-2").boundingBox();
  if (!full) throw new Error("no frame");
  const sent = posted(page);
  const place = { "application/x-aos-location": JSON.stringify({ location: "app", label: "app" }) };
  await dragOver(page, { x: full.x + 40, y: full.y + 60 }, place, "drop");
  await expect(page.getByRole("alert").filter({ hasText: "already has 6 panels" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const c = await canvas(page).boundingBox();
  if (!c) throw new Error("no canvas");
  // Only the overlay tells a drag taken out from one never shown; nothing launches either way.
  await dragOver(page, { x: c.x + 20, y: c.y + c.height - 20 }, place, "out");
  await expect(page.getByText("Drop on a Deck or on the background")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Images are not a launch: the Canvas does not take them.
  await dragOver(page, { x: c.x + 20, y: c.y + 20 }, { [BRING]: '{"images":["x"]}' }, "drop");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(sent).toEqual([]);
});

test("⌘K launches from the Canvas into the Deck in the middle of the view", async ({ page }) => {
  await open(page);
  // With a card picked, Esc in the dialog closes the dialog, not the selection.
  await page.locator(`[data-card="${ids[0]}"]`).focus();
  await page.keyboard.press("s");
  await expect(page.getByText("1 selected")).toBeAttached();
  await page.getByRole("button", { name: "Add note", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "New note" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("1 selected")).toBeAttached();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Launch an agent here");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Launch an agent" });
  await expect(dialog).toBeVisible();
  // No place is taken for the user: nothing launches until one is picked.
  const shell = dialog.getByRole("button", { name: "Shell", exact: true });
  await expect(shell).toBeDisabled();
  await dialog.getByRole("combobox", { name: "Where" }).selectOption({ index: 1 });
  await shell.click();
  await expect(dialog).toHaveCount(0);
  // Added, then placed: two intents, so wait for the place.
  await expect.poll(() => placedNew(page)).toBeTruthy();
  ids.push(await placedNew(page));
});
