import { expect, type Page, test } from "@playwright/test";
import {
  addDeck,
  getWorkspace,
  origin,
  removeTerminals,
  resetWorkspace,
  workspaceIntent,
} from "./helpers.ts";

// The free Canvas: a card or a frame moved by hand stays where it was put, after a reload and
// in another tab; a card dropped on another Deck moves there unless it is full; ⌘Z takes back
// this tab's last move unless something moved it since; Shift+arrows move by keys; a drag
// never opens what it moves. Real shells, nothing reaches a program. Runs under e2e:isolated.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];

test.beforeAll(async ({ request }) => {
  for (let n = 0; n < 2; n++) {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: "app" },
    });
    expect(res.ok(), await res.text()).toBe(true);
    ids.push((await res.json()).terminal.id);
  }
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});
test.beforeEach(async ({ request }) => {
  await resetWorkspace(request);
  for (const tile of ids) await workspaceIntent(request, { kind: "add", deck: "deck-1", tile });
});

const one = () => ids[0] ?? "";
const two = () => ids[1] ?? "";
const card = (page: Page, id: string) => page.locator(`[data-card="${id}"]`);
const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);
const deckOf = async (page: Page, id: string) =>
  (await getWorkspace(page.request)).decks.find((m) => m.id === id);

async function open(page: Page, cards = 2) {
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator("[data-card]")).toHaveCount(cards);
}
// A press, a move in steps and a release, as a hand drags.
async function dragBy(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
  await page.mouse.up();
}
const center = async (page: Page, id: string) => {
  const b = await card(page, id).boundingBox();
  if (!b) throw new Error(`no card ${id}`);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test("a card moved by hand stays there after a reload and in another tab, and opens nothing", async ({
  page,
  context,
}) => {
  await open(page);
  const before = await card(page, one()).boundingBox();
  const start = await center(page, one());
  // Space halfway through the drag opens nothing; the release is not a click.
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 90, start.y + 200, { steps: 6 });
  await page.keyboard.press("Space");
  await page.mouse.up();
  await expect(page.locator("[data-expanded]")).toHaveCount(0);
  expect(page.url()).toContain("view=canvas");
  // Esc during a drag cancels it: nothing goes.
  const posted: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/workspace/commands")) posted.push(r.url());
  });
  const at = await center(page, two());
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 120, at.y + 40, { steps: 5 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(posted).toEqual([]);
  expect((await center(page, two())).x).toBeCloseTo(at.x, 0);
  await expect.poll(async () => (await deckOf(page, "deck-1"))?.pos?.[one()]).toBeTruthy();
  const moved = await card(page, one()).boundingBox();
  expect(moved && before && moved.y - before.y).toBeGreaterThan(150);

  // The same place after a reload, and in a second tab: the card where it was in its frame,
  // whatever zoom the camera fits.
  const inFrame = async (p: Page) => {
    const c = await card(p, one()).boundingBox();
    const f = await p.locator('[data-frame="deck-1"]').locator("..").boundingBox();
    if (!c || !f) throw new Error("no card or frame");
    return { x: (c.x - f.x) / f.height, y: (c.y - f.y) / f.height };
  };
  const shown = await inFrame(page);
  // A fresh page paints the card first a few pixels off and settles within a second: the place
  // is the one it settles on.
  const settles = async (p: Page) => {
    await expect.poll(async () => (await inFrame(p)).y).toBeCloseTo(shown.y, 2);
    expect((await inFrame(p)).x).toBeCloseTo(shown.x, 2);
  };
  await page.reload();
  await expect(page.locator("[data-card]")).toHaveCount(2);
  await settles(page);
  const other = await context.newPage();
  await open(other);
  await settles(other);
  await other.close();
});

test("a frame moved takes its cards along and keeps its place after a reload", async ({ page }) => {
  await open(page);
  const head = await frame(page, "deck-1").boundingBox();
  const was = await card(page, two()).boundingBox();
  if (!head || !was) throw new Error("no frame");
  await dragBy(page, { x: head.x + 40, y: head.y + head.height / 2 }, 160, 120);
  expect(page.url()).toContain("view=canvas");
  await expect.poll(async () => (await deckOf(page, "deck-1"))?.at).toBeTruthy();
  const now = await card(page, two()).boundingBox();
  // The camera may refit after the drop: the card moved with its frame by the same amount.
  const after = await frame(page, "deck-1").boundingBox();
  expect((now?.x ?? 0) - (after?.x ?? 0)).toBeCloseTo(was.x - head.x, 0);
  await page.reload();
  await expect(page.locator("[data-card]")).toHaveCount(2);
  expect((await deckOf(page, "deck-1"))?.at).toBeTruthy();
});

test("a card dropped on a full Deck is refused, says why and stays in its own", async ({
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
  const start = await center(page, one());
  await dragBy(page, start, full.x + 60 - start.x, full.y + 60 - start.y);
  await expect(page.getByRole("alert").filter({ hasText: "already has 6 panels" })).toBeVisible();
  expect((await deckOf(page, "deck-1"))?.ids).toContain(one());
  await expect(card(page, one())).toBeVisible();
  // A refused move leaves nothing to undo: ⌘Z neither moves it nor says it moved.
  const posted: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/workspace/commands")) posted.push(r.url());
  });
  await page.keyboard.press("ControlOrMeta+z");
  await page.waitForTimeout(300);
  await expect(page.getByRole("alert").filter({ hasText: "moved since" })).toHaveCount(0);
  expect(posted).toEqual([]);
});

test("⌘Z takes back the last move, unless it was moved since; Shift+arrows move by keys", async ({
  page,
}) => {
  await open(page);
  const start = await center(page, one());
  await dragBy(page, start, 0, 220);
  await expect.poll(async () => (await deckOf(page, "deck-1"))?.pos?.[one()]).toBeTruthy();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await deckOf(page, "deck-1"))?.pos).toBeUndefined();

  // Moved again here, then on another device: the undo leaves it there and says so.
  await dragBy(page, await center(page, one()), 0, 220);
  await expect.poll(async () => (await deckOf(page, "deck-1"))?.pos?.[one()]).toBeTruthy();
  await workspaceIntent(page.request, {
    kind: "place",
    deck: "deck-1",
    tile: one(),
    x: 600,
    y: 600,
  });
  await expect
    .poll(async () => (await card(page, one()).boundingBox())?.x ?? 0)
    .toBeGreaterThan(start.x + 100);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByRole("alert").filter({ hasText: "moved since" })).toBeVisible();
  expect((await deckOf(page, "deck-1"))?.pos?.[one()]).toEqual({ x: 600, y: 600 });

  // By keys: three steps right while Shift is held, one place on release.
  await workspaceIntent(page.request, { kind: "unplace", deck: "deck-1" });
  await expect.poll(async () => (await deckOf(page, "deck-1"))?.pos).toBeUndefined();
  const sent: unknown[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/workspace/commands")) sent.push(r.postDataJSON());
  });
  await card(page, two()).focus();
  await page.keyboard.down("Shift");
  for (let n = 0; n < 3; n++) await page.keyboard.down("ArrowRight");
  await page.keyboard.up("ArrowRight");
  await page.keyboard.up("Shift");
  await expect.poll(async () => (await deckOf(page, "deck-1"))?.pos?.[two()]).toBeTruthy();
  const pos = (await deckOf(page, "deck-1"))?.pos?.[two()];
  // Its slot is the second column: 12 + 248 + 12, and three steps of 12 more.
  expect(pos).toEqual({ x: 272 + 36, y: 36 });
  expect(sent).toHaveLength(1);
});

test("Arrange gives every place back and ⌘Z puts it back; Alt during a drag opens nothing", async ({
  page,
}) => {
  await open(page);
  const arrangeButton = page.getByRole("button", { name: "Arrange" });
  await expect(arrangeButton).toHaveAttribute("aria-disabled", "true");
  // Alt held from the press to the release: the card moves, nothing opens.
  await page.keyboard.down("Alt");
  await dragBy(page, await center(page, one()), 30, 220);
  await page.keyboard.up("Alt");
  await expect(page.locator("[data-expanded]")).toHaveCount(0);
  expect(page.url()).toContain("view=canvas");
  await expect.poll(async () => (await deckOf(page, "deck-1"))?.pos?.[one()]).toBeTruthy();
  const put = (await deckOf(page, "deck-1"))?.pos?.[one()];

  await expect(arrangeButton).toHaveAttribute("aria-disabled", "false");
  await arrangeButton.click();
  await expect.poll(async () => (await deckOf(page, "deck-1"))?.pos).toBeUndefined();
  await expect(arrangeButton).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await deckOf(page, "deck-1"))?.pos?.[one()]).toEqual(put);
});
