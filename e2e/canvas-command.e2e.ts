import { expect, type Page, test } from "@playwright/test";
import { origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// The Canvas as a command post: a card answers a permission and takes a prompt from the
// keyboard, a wait shorter than the margin marks nothing, ⌘⇧. and the edge marker move the
// camera without leaving the Canvas. Real shells; their agents, their screens and the sends
// are fixtures, so nothing reaches a program. Runs under e2e:isolated.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
type Agent = { state: "working" | "needs_you"; asks?: "permission" | "question" } | null;
let agents: Record<string, Agent> = {};
let sends: { id: string; path: string; body: unknown }[] = [];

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
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});
test.beforeEach(async ({ request }) => {
  await resetWorkspace(request);
  for (const tile of ids) await workspaceIntent(request, { kind: "add", deck: "deck-1", tile });
});

const perm = () => ids[0] ?? "";
const free = () => ids[1] ?? "";
const shell = () => ids[2] ?? "";
const card = (page: Page, id: string) => page.locator(`[data-card="${id}"]`);

async function open(page: Page, start: Record<string, Agent>) {
  agents = start;
  sends = [];
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { terminals: Record<string, unknown>[] };
    for (const t of body.terminals) {
      const agent = agents[t.id as string];
      if (agent === undefined) continue;
      t.harness = "claude";
      t.agent = agent && { sessionId: `s-${t.id}`, ...agent };
    }
    return route.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/terminals\/[^/]+\/text$/, (route) =>
    route.fulfill({
      json: { text: "Allow Bash(ls)?\n❯ 1. Yes\n  2. No", seq: 1, state: "running" },
    }),
  );
  await page.route(/\/api\/terminals\/[^/]+\/(send|bring)$/, (route) => {
    const [, id, path] = /terminals\/([^/]+)\/(\w+)$/.exec(route.request().url()) ?? [];
    sends.push({ id: id ?? "", path: path ?? "", body: route.request().postDataJSON() });
    return route.fulfill({ json: path === "bring" ? { sent: true } : {} });
  });
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator("[data-card]")).toHaveCount(3);
}

// A change to any terminal makes the page read the list again, fixtures included.
async function change(page: Page, next: Record<string, Agent>) {
  agents = { ...agents, ...next };
  const res = await page.request.post(`/api/terminals/${shell()}/name`, {
    headers,
    data: { name: `Shell ${Date.now()}` },
  });
  expect(res.ok()).toBe(true);
}

// Tab from where the focus is to the control named `name`, as a keyboard user would.
async function tabTo(page: Page, name: string) {
  for (let n = 0; n < 6 && (await page.locator(":focus").textContent()) !== name; n++)
    await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveText(name);
}

test("a card answers a permission and a question and takes a prompt, from the keyboard alone", async ({
  page,
}) => {
  await open(page, {
    [perm()]: { state: "needs_you", asks: "permission" },
    [free()]: { state: "needs_you" },
  });

  // The asking card has grown into a decision card: it shows what it asks, and Enter goes as a key.
  await card(page, perm()).focus();
  const asks = page.getByRole("group", { name: /^Decision for you: / });
  await expect(asks).toHaveAttribute("data-controls", perm());
  await expect(asks).toContainText("Allow Bash(ls)?");
  // Tab through what it shows (its screen scrolls, so it may take a stop) to Enter.
  await tabTo(page, "Enter");
  await page.keyboard.press("Enter");
  await expect.poll(() => sends).toEqual([{ id: perm(), path: "send", body: { keys: ["enter"] } }]);
  // Esc goes back to the card.
  await page.keyboard.press("Escape");
  await expect(card(page, perm())).toBeFocused();

  // The free agent: an empty line sends nothing; a prompt goes through /bring with its text.
  sends = [];
  await card(page, free()).focus();
  await page.keyboard.press("Tab");
  const line = page.getByRole("textbox", { name: /^Prompt for / });
  await expect(line).toBeFocused();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  expect(sends).toEqual([]);
  await page.keyboard.type("Fix the test.");
  await page.keyboard.press("Enter");
  await expect
    .poll(() => sends)
    .toEqual([{ id: free(), path: "bring", body: { text: "Fix the test." } }]);
  await expect(line).toHaveValue("");

  // A question: ↓ to the second choice, then Enter, in that order.
  sends = [];
  await change(page, { [free()]: { state: "needs_you", asks: "question" } });
  await card(page, free()).focus();
  await expect(page.getByRole("group", { name: /^Answer / })).toBeVisible();
  await tabTo(page, "↓");
  await page.keyboard.press("Enter");
  await tabTo(page, "Enter");
  await page.keyboard.press("Enter");
  await expect
    .poll(() => sends.map((x) => x.body))
    .toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);

  // A shell takes no prompt: the line is off, still reached with Tab, and says why.
  await card(page, shell()).focus();
  await page.keyboard.press("Tab");
  const off = page.getByRole("textbox", { name: /^Prompt for / });
  await expect(off).toBeFocused();
  await expect(off).toHaveAttribute("aria-disabled", "true");
  await expect(off).toHaveAccessibleDescription("Only a Claude or Codex agent takes a prompt.");
  // Shift+Tab out of the panel's first control (the rituals' "⋯" over the line) goes back to
  // its card, not to the canvas's end.
  for (
    let n = 0;
    n < 3 && !(await card(page, shell()).evaluate((el) => el === document.activeElement));
    n++
  )
    await page.keyboard.press("Shift+Tab");
  await expect(card(page, shell())).toBeFocused();
});

test("far out, a rest of the pointer opens one panel beside its card, in sight, and leaving closes it", async ({
  page,
}) => {
  await open(page, {
    [perm()]: { state: "needs_you", asks: "permission" },
    [free()]: { state: "needs_you" },
  });
  const canvas = page.getByRole("region", { name: "Deck canvas" });
  for (let n = 0; n < 8 && (await canvas.getAttribute("data-detail")) !== "far"; n++)
    await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(canvas).toHaveAttribute("data-detail", "far");
  const panels = page.locator("[data-controls]");
  // No card opens a panel on its own, the asking one included.
  await expect(panels).toHaveCount(0);

  // A rest on the card in the bottom row opens its panel, whole inside the Canvas.
  const at = async (id: string) => {
    const box = await card(page, id).boundingBox();
    if (!box) throw new Error(`no card ${id}`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  };
  await at(shell());
  await expect(page.locator(`[data-controls="${shell()}"]`)).toBeVisible();
  const frame = await canvas.boundingBox();
  const box = await page.locator(`[data-controls="${shell()}"]`).boundingBox();
  if (!frame || !box) throw new Error("no boxes");
  expect(box.x).toBeGreaterThanOrEqual(frame.x);
  expect(box.y).toBeGreaterThanOrEqual(frame.y);
  expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
  expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height);

  // The asking card has grown and opens no panel: far out it shows what it asks, large, and
  // «Answer here» brings it close.
  await at(perm());
  await expect(panels).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Answer here\s*: / })).toBeVisible();

  // Off card and panel, it closes.
  await page.mouse.move(frame.x + frame.width - 8, frame.y + 8);
  await expect(panels).toHaveCount(0);

  // The focus opens it too. Space opens the card in place, and the panel gives way.
  await card(page, free()).focus();
  await expect(page.locator(`[data-controls="${free()}"]`)).toBeVisible();
  await page.keyboard.press("Space");
  await expect(panels).toHaveCount(0);
  // Esc closes the open card and the focus is back on it, with its panel; Esc again closes it.
  await page.keyboard.press("Escape");
  await expect(card(page, free())).toBeFocused();
  await expect(panels).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(panels).toHaveCount(0);
  await expect(card(page, free())).toBeFocused();
});

test("a wait shorter than the margin marks nothing on the Canvas, the tab's title still counts it", async ({
  page,
}) => {
  await open(page, { [free()]: { state: "working" } });
  const wrap = card(page, free()).locator("..");
  // Its Deck's frame keeps the same margin.
  const frame = page.locator('[data-frame="deck-1"]').locator("..");
  await expect(wrap).not.toHaveAttribute("data-wait", /.+/);

  // A turn ends: the title counts it at once, the card stays quiet for the margin.
  await change(page, { [free()]: { state: "needs_you" } });
  await expect(page).toHaveTitle(/^\(1\)/);
  await page.waitForTimeout(1000);
  await expect(wrap).not.toHaveAttribute("data-wait", /.+/);
  await expect(frame).not.toHaveAttribute("data-wait", /.+/);
  // Past the margin both are marked.
  await expect(wrap).toHaveAttribute("data-wait", "turn", { timeout: 4000 });
  await expect(frame).toHaveAttribute("data-wait", "turn");

  // A new turn that ends and starts again within the margin never marks it.
  await change(page, { [free()]: { state: "working" } });
  await expect(wrap).not.toHaveAttribute("data-wait", /.+/);
  await change(page, { [free()]: { state: "needs_you" } });
  await page.waitForTimeout(1000);
  await change(page, { [free()]: { state: "working" } });
  await page.waitForTimeout(3000);
  await expect(wrap).not.toHaveAttribute("data-wait", /.+/);
});

test("⌘⇧. and the edge marker bring the waiting decision into sight, the focus in its answer, without leaving the Canvas", async ({
  page,
}) => {
  // The focus is somewhere in the decision card's answer.
  const inAnswer = () =>
    page.evaluate((id) => !!document.activeElement?.closest(`[data-controls="${id}"]`), perm());
  await open(page, { [perm()]: { state: "needs_you", asks: "permission" } });
  const canvas = page.getByRole("region", { name: "Deck canvas" });
  const box = await canvas.boundingBox();
  if (!box) throw new Error("no canvas");

  // Every card pushed off the top: a marker says what waits there.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 4000);
  const marker = page.getByRole("button", { name: "1 waiting above" });
  await expect(marker).toBeVisible();
  await marker.click();
  await expect.poll(inAnswer).toBe(true);
  await expect(card(page, perm())).toBeInViewport();
  await expect(marker).toHaveCount(0);

  // Away again; ⌘⇧. comes back to it and the page stays on the Canvas.
  await page.mouse.wheel(0, 4000);
  await expect(card(page, perm())).not.toBeInViewport();
  await page.keyboard.press("ControlOrMeta+Shift+Period");
  await expect(card(page, perm())).toBeInViewport();
  await expect.poll(inAnswer).toBe(true);
  expect(page.url()).toContain("view=canvas");

  // The same from ⌘K: the palette closes and the focus goes to its answer.
  await page.mouse.wheel(0, 4000);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("newest waiting card");
  await page.keyboard.press("Enter");
  await expect(card(page, perm())).toBeInViewport();
  await expect.poll(inAnswer).toBe(true);
});

test("⌘⇧. on the Canvas steps through the waiting cards, as Next does elsewhere", async ({
  page,
}) => {
  await open(page, { [perm()]: { state: "working" }, [free()]: { state: "working" } });
  await change(page, { [perm()]: { state: "needs_you" }, [free()]: { state: "needs_you" } });
  await expect(page).toHaveTitle(/^\(2\)/);
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-card"));
  await page.keyboard.press("ControlOrMeta+Shift+Period");
  await expect.poll(focused).toMatch(/.+/);
  const first = await focused();
  await page.keyboard.press("ControlOrMeta+Shift+Period");
  await expect.poll(focused).not.toBe(first);
  expect([first, await focused()].sort()).toEqual([perm(), free()].sort());
  expect(page.url()).toContain("view=canvas");
});
