import { expect, type Page, test } from "@playwright/test";
import { addDeck, origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// A card opened in its place on the Canvas (Space): its live terminal, never taken from another
// window, an interrupt where it is safe, its changes and its conversation; ⌘Esc closes it;
// Enter still opens the Deck. Real shells; the agents, the screens, the
// sends and the conversation are fixtures. Runs under e2e:isolated.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
type Agent = { harness: "claude" | "codex"; state: "working" | "needs_you" } | null;
let agents: Record<string, Agent> = {};
let sends: { id: string; body: unknown }[] = [];
let reads: string[] = [];
let parents: Record<string, string> = {};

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

const lead = () => ids[0] ?? "";
const other = () => ids[1] ?? "";
const codex = () => ids[2] ?? "";
const card = (page: Page, id: string) => page.locator(`[data-card="${id}"]`);
const opened = (page: Page) => page.locator("[data-expanded]");

async function open(page: Page, start: Record<string, Agent>) {
  agents = start;
  parents = {};
  sends = [];
  reads = [];
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { terminals: Record<string, unknown>[] };
    for (const t of body.terminals) {
      if (parents[t.id as string]) t.parent = parents[t.id as string];
      const a = agents[t.id as string];
      if (!a) continue;
      t.harness = a.harness;
      t.agent = { sessionId: `s-${t.id}`, state: a.state };
    }
    return route.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/terminals\/[^/]+\/text$/, (route) => {
    reads.push(/terminals\/([^/]+)\/text/.exec(route.request().url())?.[1] ?? "");
    return route.fulfill({ json: { text: "$ npm test\n12 passing", seq: 1, state: "running" } });
  });
  await page.route(/\/api\/terminals\/[^/]+\/(send|bring)$/, (route) => {
    const id = /terminals\/([^/]+)\//.exec(route.request().url())?.[1] ?? "";
    sends.push({ id, body: route.request().postDataJSON() });
    return route.fulfill({ json: {} });
  });
  // One changed file and its diff, whatever the checkout holds today.
  await page.route(/\/api\/git\/status\?/, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { files?: Record<string, unknown>[] };
    const file = { ...body.files?.[0], path: "src/login.ts", x: ".", y: "M", kind: "modified" };
    return route.fulfill({ response: res, json: { ...body, files: [file] } });
  });
  await page.route(/\/api\/git\/diff\?/, (route) =>
    route.fulfill({
      json: {
        diff: "diff --git a/src/login.ts b/src/login.ts\n@@ -1 +1 @@\n-const ok = false;\n+const ok = checkLogin();\n",
        truncated: false,
        note: null,
        header: [],
        hunks: [],
        hunkable: false,
      },
    }),
  );
  await page.route(/\/api\/agents\/[^/]+\/conversation(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        messages: [
          { role: "user", text: "Run the tests.", at: "2026-11-15T09:00:00.000Z" },
          { role: "assistant", text: "All 12 pass.", at: "2026-11-15T09:00:05.000Z" },
        ],
      },
    }),
  );
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator("[data-card]")).toHaveCount(3);
}

test("Space opens a card's live terminal in its place: typed into, Esc for it, ⌘Esc closes", async ({
  page,
}) => {
  const sockets: { url: string; closed: boolean }[] = [];
  page.on("websocket", (ws) => {
    const s = { url: ws.url(), closed: false };
    sockets.push(s);
    ws.on("close", () => {
      s.closed = true;
    });
  });
  await open(page, { [lead()]: { harness: "claude", state: "working" } });
  await card(page, lead()).focus();
  await page.keyboard.press("Space");
  await expect(opened(page)).toHaveAttribute("data-expanded", lead());
  expect(page.url()).toContain("view=canvas");
  // The terminal itself, even for an agent that opens on its conversation in the Deck.
  const screen = opened(page).locator("[data-terminal-screen]");
  await expect(screen.locator(".xterm-rows")).not.toBeEmpty();
  const live = () => sockets.filter((s) => /\/ws(\?|$)/.test(s.url) && !s.closed).length;
  await expect.poll(live).toBe(1);
  // The keys are the terminal's as it shows: typed into as in the Deck.
  await expect(screen.locator("textarea")).toBeFocused();
  await page.keyboard.type("echo hola-$((1+1))");
  await page.keyboard.press("Enter");
  await expect(screen.locator(".xterm-rows")).toContainText("hola-2");
  // Esc is the terminal's: the card stays open.
  await page.keyboard.press("Escape");
  await expect(opened(page)).toHaveCount(1);

  // A working Claude stops with Esc, sent by its button.
  await opened(page).getByRole("button", { name: "Interrupt" }).click();
  await expect.poll(() => sends).toEqual([{ id: lead(), body: { keys: ["esc"] } }]);

  // ⌘Esc closes it from the terminal and goes back to the card; its socket goes too.
  sends = [];
  await screen.locator("textarea").focus();
  await page.keyboard.press("ControlOrMeta+Escape");
  await expect(opened(page)).toHaveCount(0);
  await expect(card(page, lead())).toBeFocused();
  await expect.poll(live).toBe(0);
  expect(sends).toEqual([]);

  // Enter still opens the Deck.
  await page.keyboard.press("Enter");
  await expect(page).not.toHaveURL(/view=canvas/);
});

test("a terminal another window holds is not taken: the open card offers Bring here", async ({
  page,
  context,
}) => {
  const deck = await context.newPage();
  await deck.goto("/terminals?deck=deck-1");
  await expect(deck.locator(`[data-terminal-screen]`).first()).toBeVisible();
  await open(page, {});
  await card(page, other()).focus();
  await page.keyboard.press("Space");
  const banner = opened(page).getByRole("button", { name: "Bring here" });
  await expect(banner).toBeVisible();
  // The other window keeps it until asked.
  await page.waitForTimeout(500);
  await expect(deck.getByRole("button", { name: "Bring here" })).toHaveCount(0);
  await banner.click();
  await expect(opened(page).locator("[data-terminal-screen] .xterm-rows")).not.toBeEmpty();
  await deck.close();
});

test("an open card shows its changes and its conversation", async ({ page }) => {
  await open(page, {
    [lead()]: { harness: "claude", state: "needs_you" },
    [codex()]: { harness: "codex", state: "working" },
  });
  await card(page, lead()).focus();
  await page.keyboard.press("Space");
  const panel = opened(page);
  // The tabs move with the arrows.
  await panel.getByRole("tab", { name: "Screen" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(panel.getByRole("tab", { name: "Changes" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // A changed file shows its diff.
  await panel.getByRole("tabpanel").locator("[data-pick]").first().click();
  await expect(panel.getByRole("region", { name: "Diff of src/login.ts" })).toContainText(
    "checkLogin()",
  );
  await panel.getByRole("tab", { name: "Changes" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(panel.getByRole("tabpanel")).toContainText("All 12 pass.");

  // Codex at work has no interrupt here (its permission reads as working).
  await page.keyboard.press("Escape");
  await card(page, codex()).focus();
  await page.keyboard.press("Space");
  await expect(opened(page)).toHaveAttribute("data-expanded", codex());
  await expect(opened(page).getByRole("button", { name: "Interrupt" })).toHaveCount(0);
  // A shell has no conversation tab.
  await page.keyboard.press("ControlOrMeta+Escape");
  await card(page, other()).focus();
  await page.keyboard.press("Space");
  await expect(opened(page).getByRole("tab")).toHaveText(["Screen", "Changes"]);
});

test("following a card keeps the agents it launches in sight, until the camera is moved", async ({
  page,
  request,
}) => {
  // The one it will launch sits in another Deck, moved out of sight of a narrow window to the
  // right; a third Deck far below stays out of sight while the camera follows.
  await resetWorkspace(request);
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: lead() });
  await addDeck(request, { id: "deck-2", name: "Deck 2", ids: [codex()] });
  await workspaceIntent(request, { kind: "place-deck", deck: "deck-2", x: 1600, y: 0 });
  await addDeck(request, { id: "deck-3", name: "Deck 3", ids: [other()] });
  await workspaceIntent(request, { kind: "place-deck", deck: "deck-3", x: 0, y: 2400 });
  await page.setViewportSize({ width: 800, height: 600 });
  await open(page, { [lead()]: { harness: "claude", state: "working" } });
  // Close in on the lead, so the others are out of sight.
  await card(page, lead()).focus();
  for (let n = 0; n < 6; n++) await page.keyboard.press("+");
  await card(page, lead()).focus();
  await page.keyboard.press("Space");
  await opened(page).getByRole("button", { name: "Follow" }).click();
  await expect(opened(page).getByRole("button", { name: "Follow" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(opened(page)).toHaveCount(0);
  const status = page.getByRole("status").filter({ hasText: "Following" });
  await expect(status).toBeVisible();
  await expect(card(page, codex())).not.toBeInViewport();

  // The lead launches an agent: the camera takes it in.
  parents = { [codex()]: lead() };
  const res = await page.request.post(`/api/terminals/${other()}/name`, {
    headers,
    data: { name: `Shell ${Date.now()}` },
  });
  expect(res.ok()).toBe(true);
  await expect(card(page, codex())).toBeInViewport();
  await expect(card(page, lead())).toBeInViewport();

  // Taking the keyboard to a card out of sight moves the camera by hand: the follow ends, and a
  // later change to the list does not pull the camera back.
  await card(page, lead()).focus();
  for (let n = 0; n < 4 && (await status.count()) > 0; n++) await page.keyboard.press("ArrowDown");
  await expect(status).toHaveCount(0);
  // The keys stop on a Deck's title as on a card: either is where the keyboard went.
  const away = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el?.dataset.card
      ? `[data-card="${el.dataset.card}"]`
      : el?.dataset.frame
        ? `[data-frame="${el.dataset.frame}"]`
        : null;
  });
  const res2 = await page.request.post(`/api/terminals/${other()}/name`, {
    headers,
    data: { name: `Shell ${Date.now()}` },
  });
  expect(res2.ok()).toBe(true);
  await page.waitForTimeout(500);
  expect(away).toBeTruthy();
  await expect(page.locator(away ?? "none")).toBeInViewport();
  await expect(status).toHaveCount(0);
  // Following again for what comes next.
  await card(page, lead()).focus();
  await page.keyboard.press("Space");
  await opened(page).getByRole("button", { name: "Follow" }).click();
  await page.keyboard.press("Escape");
  await expect(status).toBeVisible();

  // With the card open and the focus back on the card, Esc closes the card before the follow.
  await card(page, lead()).focus();
  await page.keyboard.press("Space");
  await card(page, lead()).focus();
  await page.keyboard.press("Escape");
  await expect(opened(page)).toHaveCount(0);
  await expect(status).toBeVisible();
  // Esc ends it; so do the wheel and a drag of the background.
  await page.keyboard.press("Escape");
  await expect(status).toHaveCount(0);
  const again = async () => {
    await card(page, lead()).focus();
    await page.keyboard.press("Space");
    await opened(page).getByRole("button", { name: "Follow" }).click();
    await page.keyboard.press("Escape");
    await expect(status).toBeVisible();
  };
  // A point of bare background: nothing there takes the pointer or the wheel for itself.
  const bareSpot = async () => {
    const at = await page.evaluate(() => {
      for (let y = 590; y > 40; y -= 20)
        for (let x = 10; x < 790; x += 20) {
          const el = document.elementFromPoint(x, y);
          if (
            el?.closest('section[aria-label="Deck canvas"]') &&
            !el.closest("button,[data-no-pan]")
          )
            return { x, y };
        }
      return null;
    });
    if (!at) throw new Error("no bare background");
    return at;
  };
  await again();
  let bare = await bareSpot();
  await page.mouse.move(bare.x, bare.y);
  await page.mouse.wheel(0, 40);
  await expect(status).toHaveCount(0);
  await again();
  bare = await bareSpot();
  await page.mouse.move(bare.x, bare.y);
  await page.mouse.down();
  await page.mouse.move(bare.x + 80, bare.y - 20, { steps: 4 });
  await page.mouse.up();
  await expect(status).toHaveCount(0);
});
