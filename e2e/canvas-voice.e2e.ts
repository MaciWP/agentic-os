import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// Dictation on the Canvas: ⌃⌘ held over an agent's card pins it, the text lands in that card's
// draft however the pointer moved, and nothing is sent; Esc during a dictation cancels it and
// reaches nothing else. Chromium's fake microphone plays a synthetic phrase; the voice
// endpoints are fixtures, so no model runs. Runs under e2e:isolated.
test.use({
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${resolve("e2e/fixtures/voz.wav")}`,
    ],
  },
});

const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
let sends: unknown[] = [];
let transcribed = 0;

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

const first = () => ids[0] ?? "";
const second = () => ids[1] ?? "";
const card = (page: Page, id: string) => page.locator(`[data-card="${id}"]`);

async function open(page: Page) {
  sends = [];
  transcribed = 0;
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { terminals: Record<string, unknown>[] };
    for (const t of body.terminals) {
      t.harness = "claude";
      t.agent = { sessionId: `s-${t.id}`, state: "needs_you" };
    }
    return route.fulfill({ response: res, json: body });
  });
  await page.route("**/api/voice", (route) =>
    route.fulfill({ json: { configured: true, browserProcessing: true, warmSeconds: 0 } }),
  );
  await page.route(/\/api\/voice\/(warm|report)$/, (route) => route.fulfill({ json: {} }));
  await page.route("**/api/voice/transcribe", (route) => {
    transcribed += 1;
    return route.fulfill({ json: { text: "Revisa el login." } });
  });
  await page.route(/\/api\/terminals\/[^/]+\/(send|bring)$/, (route) => {
    sends.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator("[data-card]")).toHaveCount(2);
  // A click first, as a hand would: the page may then start audio.
  await page.locator('section[aria-label="Deck canvas"]').click({ position: { x: 5, y: 5 } });
}

const hold = async (page: Page) => {
  await page.keyboard.down("Control");
  await page.keyboard.down("Meta");
  await expect(page.locator('[data-dictation="recording"]')).toBeVisible();
  await page.waitForTimeout(1200);
};
const release = async (page: Page) => {
  await page.keyboard.up("Meta");
  await page.keyboard.up("Control");
};

test("⌃⌘ over a card dictates into its draft, wherever the pointer goes, and sends nothing", async ({
  page,
}) => {
  await open(page);
  await card(page, first()).hover();
  await hold(page);
  await expect(page.getByRole("status").filter({ hasText: "Dictating to" })).toBeVisible();
  // The pointer moves on to the other card before the release.
  await card(page, second()).hover();
  await release(page);
  await expect.poll(() => transcribed).toBe(1);
  await expect(page.locator("[data-dictation]")).toHaveCount(0);

  await card(page, first()).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("textbox", { name: /^Prompt for / })).toHaveValue(
    /^Revisa el login\. ?$/,
  );
  await card(page, second()).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("textbox", { name: /^Prompt for / })).toHaveValue("");
  expect(sends).toEqual([]);
});

test("Esc during a dictation cancels it and leaves an open card open", async ({ page }) => {
  await open(page);
  await card(page, first()).focus();
  await page.keyboard.press("Space");
  await expect(page.locator("[data-expanded]")).toBeVisible();
  // The open card covers its card: the pointer on it is on the card.
  await page.locator("[data-expanded]").hover();
  await hold(page);
  await page.keyboard.press("Escape");
  await release(page);
  await expect(page.locator("[data-dictation]")).toHaveCount(0);
  await expect(page.locator("[data-expanded]")).toBeVisible();
  await page.waitForTimeout(500);
  expect(transcribed).toBe(0);
  expect(sends).toEqual([]);
});
