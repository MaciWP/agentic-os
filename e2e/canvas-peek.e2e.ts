import { expect, type Page, test } from "@playwright/test";
import { origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// The peek: the pointer resting on a card shows its screen in colour, read only, beside it,
// asked for again only while it shows. A real shell; one test fakes a 200-column screen.
// Runs under e2e:isolated.
const headers = { origin, "content-type": "application/json" };
let id = "";

test.beforeAll(async ({ request }) => {
  const res = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  expect(res.ok()).toBe(true);
  id = (await res.json()).terminal.id;
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, [id]);
});
test.beforeEach(async ({ request }) => {
  await resetWorkspace(request);
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: id });
});
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

const peeks = (page: Page) => {
  const asked: number[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/text?format=ansi")) asked.push(Date.now());
  });
  return asked;
};
async function open(page: Page) {
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator(`[data-card="${id}"]`)).toHaveCount(1);
}

test("the pointer on a card shows its live screen soon, and nothing is asked once it leaves", async ({
  page,
  request,
}) => {
  const asked = peeks(page);
  await open(page);
  // Nothing hovered: no screen is asked for.
  await page.waitForTimeout(1500);
  expect(asked).toHaveLength(0);
  const card = page.locator(`[data-card="${id}"]`);
  const box = await card.boundingBox();
  if (!box) throw new Error("no card");
  const at = Date.now();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const rows = page.locator(`[data-peek="${id}"] .xterm-rows`);
  await expect(rows).not.toBeEmpty({ timeout: 2000 });
  // Shown within 700 ms of the pointer's arrival (300 of them the rest that opens the panel).
  expect(Date.now() - at).toBeLessThan(700);
  await expect(
    page.locator(`[data-controls="${id}"]`).getByText("Screen · read only"),
  ).toBeVisible();
  // What the shell prints shows in the peek on a later look.
  const sent = await request.post(`/api/terminals/${id}/send`, {
    headers,
    data: { text: "echo peek-$((6*7))", enter: true },
  });
  expect(sent.ok()).toBe(true);
  await expect(rows).toContainText("peek-42", { timeout: 4000 });
  // Away from card and panel, the panel closes and the asking stops.
  await page.mouse.move(2, 2);
  await expect(page.locator(`[data-peek="${id}"]`)).toHaveCount(0);
  const n = asked.length;
  await page.waitForTimeout(2500);
  expect(asked.length).toBe(n);
});

test("a screen wider than the panel is shrunk to fit it", async ({ page }) => {
  await page.route(/\/text\?format=ansi$/, (route) =>
    route.fulfill({
      json: {
        data: `${"x".repeat(199)}y\r\n${"z".repeat(80)}`,
        cols: 200,
        rows: 10,
        seq: 1,
        state: "running",
      },
    }),
  );
  await open(page);
  await page.locator(`[data-card="${id}"]`).focus();
  const peek = page.locator(`[data-peek="${id}"]`);
  await expect(peek.locator(".xterm-rows")).toContainText("xy");
  const outer = await peek.boundingBox();
  const screen = await peek.locator(".xterm-screen").boundingBox();
  if (!outer || !screen) throw new Error("no peek");
  expect(screen.width).toBeLessThanOrEqual(outer.width + 1);
  expect(screen.width).toBeGreaterThan(outer.width * 0.9);
  expect(Math.abs(screen.height - outer.height)).toBeLessThanOrEqual(1);
});

test("a terminal gone from the server is asked for once, and the peek says why", async ({
  page,
}) => {
  await page.route(/\/text\?format=ansi$/, (route) =>
    route.fulfill({ status: 404, json: { error: "not_found" } }),
  );
  const asked = peeks(page);
  await open(page);
  await page.locator(`[data-card="${id}"]`).focus();
  await expect(page.locator(`[data-controls="${id}"]`).getByText(/Screen not shown/)).toBeVisible();
  await page.waitForTimeout(2500);
  expect(asked).toHaveLength(1);
});
