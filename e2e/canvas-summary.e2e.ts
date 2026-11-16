import { expect, type Page, test } from "@playwright/test";
import { NOTE } from "../web/features/terminals/canvas-layout.ts";
import { origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// «Summarize» from a card's controls: only a Claude agent's, one request however often it is
// clicked, and the summary lands as a note. The model call is answered here, so nothing
// spends. Runs under e2e:isolated.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];

test.beforeAll(async ({ request }) => {
  const res = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  expect(res.ok(), await res.text()).toBe(true);
  ids.push((await res.json()).terminal.id);
  const other = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  expect(other.ok(), await other.text()).toBe(true);
  ids.push((await other.json()).terminal.id);
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});
test.beforeEach(async ({ request }) => {
  await resetWorkspace(request);
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: ids[0] ?? "" });
});

// Shells shown as free Claude agents.
async function asClaude(page: Page, which: readonly string[]) {
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { terminals: Record<string, unknown>[] };
    for (const t of body.terminals)
      if (which.includes(t.id as string)) {
        t.harness = "claude";
        t.agent = { sessionId: `s-${t.id}`, state: "needs_you" };
      }
    return route.fulfill({ response: res, json: body });
  });
}

async function controls(page: Page) {
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await page.locator(`[data-card="${ids[0]}"]`).focus();
  return page.locator(`[data-controls="${ids[0]}"]`).getByRole("button", { name: /^Summariz/ });
}

test("a shell has nothing to summarize, and says why", async ({ page }) => {
  let asked = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/summary")) asked++;
  });
  const button = await controls(page);
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await expect(button).toHaveAccessibleDescription(
    "Only a Claude agent's conversation can be summarized.",
  );
  await button.dispatchEvent("click");
  await page.waitForTimeout(200);
  expect(asked).toBe(0);
});

test("a Claude agent's summary is asked once and lands as a note", async ({ page }) => {
  await asClaude(page, [ids[0] ?? ""]);
  const asked: { id: string; deck: string | null; x: number; y: number }[] = [];
  await page.route(/\/api\/agents\/[^/]+\/summary$/, async (route) => {
    const place = route.request().postDataJSON() as (typeof asked)[number];
    asked.push(place);
    await new Promise((r) => setTimeout(r, 400));
    const note = { ...place, text: "It fixed the login test.", createdAt: "2026-11-15T00:00:00Z" };
    return route.fulfill({ json: { notes: [note] } });
  });
  const button = await controls(page);
  await button.click();
  await expect(button).toHaveText("Summarizing…");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  // A second click while it runs (Playwright would wait for aria-disabled to go).
  await button.dispatchEvent("click");
  const note = page.getByRole("article", { name: "Note: It fixed the login test." });
  await expect(note).toBeVisible();
  // As drawn, no taller than the size the Canvas keeps clear for it (NOTE), whatever the zoom.
  const box = await note.boundingBox();
  expect((box?.height ?? 0) / (box?.width ?? 1)).toBeLessThanOrEqual(NOTE.h / NOTE.w + 0.01);
  await expect(page.getByRole("alert").filter({ hasText: "is a note now" })).toBeVisible();
  expect(asked).toHaveLength(1);
  expect(asked[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
});

test("two agents of one Deck summarized together get two places", async ({ page, request }) => {
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: ids[1] ?? "" });
  await asClaude(page, ids);
  // Both run at once: the answers wait until both were asked.
  const asked: { x: number; y: number; deck: string | null }[] = [];
  let release = () => {};
  const both = new Promise<void>((r) => {
    release = r;
  });
  await page.route(/\/api\/agents\/[^/]+\/summary$/, async (route) => {
    const place = route.request().postDataJSON() as (typeof asked)[number] & { id: string };
    asked.push(place);
    if (asked.length === 2) release();
    await both;
    const note = { ...place, text: "Done.", createdAt: "2026-11-15T00:00:00Z" };
    return route.fulfill({ json: { notes: [note] } });
  });
  await page.goto("/terminals?deck=deck-1&view=canvas");
  for (const id of ids) {
    await page.locator(`[data-card="${id}"]`).focus();
    await page
      .locator(`[data-controls="${id}"]`)
      .getByRole("button", { name: /^Summariz/ })
      .click();
  }
  await expect.poll(() => asked.length).toBe(2);
  const [a, b] = asked;
  // Both on the background (absolute places), and their notes do not overlap.
  expect([a?.deck, b?.deck]).toEqual([null, null]);
  const apart =
    Math.abs((a?.x ?? 0) - (b?.x ?? 0)) >= NOTE.w || Math.abs((a?.y ?? 0) - (b?.y ?? 0)) >= NOTE.h;
  expect(apart).toBe(true);
});
