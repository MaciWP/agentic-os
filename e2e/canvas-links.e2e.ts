import { expect, type Page, test } from "@playwright/test";
import { addDeck, origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// The Canvas's lines: a launch draws a solid arrow from the agent that ran `aos create`, messages
// draw a dashed line, and a new message travels along its line once. Real terminals; their
// parent and the coordination API are fixtures. Runs under e2e:isolated, never the user's server.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
type Msg = { id: string; from: string; to: string; createdAt: string };
let messages: Msg[] = [];

const message = (id: string, from: string, to: string, ago = 0): Msg => ({
  id,
  from,
  to,
  createdAt: new Date(Date.now() - ago).toISOString(),
});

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
// A terminals read can still be in flight when a test ends.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});

async function open(page: Page) {
  const [lead, worker, peer] = ids as [string, string, string];
  messages = [message("old", worker, peer, 10 * 60_000)];
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { terminals: { id: string; parent?: string | null }[] };
    for (const t of body.terminals) if (t.id === worker) t.parent = lead;
    return route.fulfill({ response: res, json: body });
  });
  await page.route("**/api/coordination", (route) =>
    route.fulfill({
      json: {
        revision: messages.length,
        agents: [],
        messages: [...messages].reverse().map((m) => ({
          ...m,
          requestId: `req-${m.id}`,
          threadId: m.id,
          status: "delivered",
          error: null,
          preview: "hi",
        })),
        reservations: [],
        consultations: [],
      },
    }),
  );
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);
  await expect(page.locator("[data-card]")).toHaveCount(3);
}

// Any change to a terminal publishes "coordination" too, so the page reads the fixture again.
const send = async (page: Page, m: Msg) => {
  messages.push(m);
  const res = await page.request.post(`/api/terminals/${ids[0]}/name`, {
    headers,
    data: { name: `Lead ${m.id}` },
  });
  expect(res.ok()).toBe(true);
};

test.beforeEach(async ({ request }) => {
  const [lead, worker, peer] = ids as [string, string, string];
  await resetWorkspace(request);
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: lead });
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: worker });
  await addDeck(request, { id: "deck-2", name: "Review", ids: [peer] });
});

test("a launch and a conversation draw two kinds of line, said in words on the cards", async ({
  page,
}, info) => {
  const [lead, worker, peer] = ids as [string, string, string];
  await open(page);
  const spawn = page.locator(`path[data-edge="spawn"][data-from="${lead}"][data-to="${worker}"]`);
  await expect(spawn).toHaveCount(1);
  await expect(spawn).toHaveAttribute("marker-end", /aos-arrow-shell/);
  const talk = page.locator('path[data-edge="talk"]');
  await expect(talk).toHaveCount(1);
  // One way: an open arrow on whoever was written to, none at the sender.
  await expect(talk).toHaveAttribute("data-to", peer);
  await expect(talk).toHaveAttribute("marker-end", /aos-talk/);
  await expect(talk).not.toHaveAttribute("marker-start", /./);
  await expect(page.locator(`[data-card="${lead}"]`)).toHaveAccessibleName(/Runs 1/);
  await expect(page.locator(`[data-card="${worker}"]`)).toHaveAccessibleName(/from /);
  await expect(page.locator(`[data-card="${peer}"]`)).not.toHaveAccessibleName(/Runs|from /);
  await expect(page.getByText("launched", { exact: true })).toBeVisible();

  // A long launcher name stays inside its worker's card, and the card's time still shows.
  const long = "Orchestrator of the quarterly migrations"; // MAX_NAME: 40
  const named = await page.request.post(`/api/terminals/${lead}/name`, {
    headers,
    data: { name: long },
  });
  expect(named.ok()).toBe(true);
  const card = page.locator(`[data-card="${worker}"]`);
  await expect(card.locator("[data-kin]")).toContainText("from Orchestrator");
  const [box, kin] = await Promise.all([
    card.boundingBox(),
    card.locator("[data-kin]").boundingBox(),
  ]);
  expect(kin && box && kin.x + kin.width <= box.x + box.width).toBe(true);
  await expect(card.getByText("now", { exact: true })).toBeVisible();

  // Hovering a card lights its lines and dims the others.
  await page.locator(`[data-card="${peer}"]`).hover();
  await expect(spawn).toHaveAttribute("opacity", "0.12");
  await page.screenshot({ path: info.outputPath("canvas-links.png") });
});

test("a new message travels once; the old one and the first load never do", async ({ page }) => {
  const [lead, worker] = ids as [string, string];
  await open(page);
  await expect(page.locator("[data-trip]")).toHaveCount(0);
  await send(page, message("new", worker, lead));
  await expect(page.locator("[data-trip]")).toHaveCount(1);
  await expect(page.locator("[data-trip]")).toHaveCount(0, { timeout: 3000 });
});

test("with reduced motion a message lights its line and nothing travels", async ({ page }) => {
  const [lead, worker] = ids as [string, string];
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await send(page, message("calm", worker, lead));
  const spawn = page.locator(`path[data-edge="spawn"][data-from="${lead}"]`);
  await expect(spawn).toHaveAttribute("opacity", "1");
  await expect(page.locator("[data-trip]")).toHaveCount(0);
  // The flash is a moment, not a state: the line settles back.
  await expect(spawn).toHaveAttribute("opacity", "0.7", { timeout: 3000 });
});
