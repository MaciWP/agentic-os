import { expect, type Page, test } from "@playwright/test";
import { origin } from "./helpers.ts";

// The dashboard is not polled: the server pushes which list changed. Terminals are
// started and stopped through the API, not the panel, so only a pushed event can update
// it. A plain shell is the only thing launched, and it is removed again.

async function shell(page: Page) {
  const api = (path: string, method = "POST", data: unknown = {}) =>
    page.request.fetch(path, {
      method,
      headers: { origin, "content-type": "application/json" },
      data,
    });
  const res = await api("/api/terminals", "POST", { harness: "shell", location: "app" });
  expect(res.ok()).toBe(true);
  const { terminal } = (await res.json()) as { terminal: { id: string } };
  return {
    stop: () => api(`/api/terminals/${terminal.id}/stop`),
    remove: () => api(`/api/terminals/${terminal.id}`, "DELETE"),
  };
}

// The status bar's "N/20 terminals": the user's running count every page shows from md.
const load = (page: Page) => page.locator("body footer").getByText(/^\d+\/\d+ terminals$/);
const running = async (page: Page) => Number((await load(page).innerText()).split("/")[0]);

// The reads polled on purpose: the top bar's system figures, each agent's cost and word
// (monitor/queries.ts) and the machine switch. Every list comes through the stream.
const POLLED = /\/api\/(system|agents|machines)$/;

// Requests the page makes after the first load, the held event stream and the polled reads aside.
function countRequests(page: Page) {
  const seen: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path !== "/api/events" && !POLLED.test(path)) seen.push(`${r.method()} ${r.url()}`);
  });
  return seen;
}

// "networkidle" never comes while the stream is held, so wait for the stream itself.
async function settled(page: Page) {
  const stream = page.waitForResponse((r) => r.url().endsWith("/api/events"));
  await page.goto("/");
  await expect(load(page)).toBeVisible();
  await stream;
  await page.waitForTimeout(1000);
}

test("a terminal started and stopped elsewhere shows within a second", async ({ page }) => {
  await settled(page);
  const before = await running(page);
  const t = await shell(page);
  await expect.poll(() => running(page), { timeout: 1000 }).toBe(before + 1);
  await t.stop();
  await expect.poll(() => running(page), { timeout: 3000 }).toBe(before);
  await expect.poll(async () => (await t.remove()).ok(), { timeout: 5000 }).toBe(true);
});

test("an idle dashboard polls no list, and its stream outlives the server's idle timeout", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await settled(page);
  const seen = countRequests(page);
  await page.waitForTimeout(25_000);
  expect(seen).toEqual([]);
  const before = await running(page);
  const t = await shell(page);
  await expect.poll(() => running(page), { timeout: 1000 }).toBe(before + 1);
  await t.stop();
  await expect.poll(async () => (await t.remove()).ok(), { timeout: 5000 }).toBe(true);
});

test("a stream refused once is opened again by the page", async ({ page }) => {
  let refused = 0;
  await page.route("**/api/events", (route) => {
    if (refused++ === 0) return route.fulfill({ status: 503, body: "restarting" });
    return route.continue();
  });
  await settled(page);
  await expect.poll(() => refused).toBeGreaterThan(1);
  const before = await running(page);
  const t = await shell(page);
  await expect.poll(() => running(page), { timeout: 3000 }).toBe(before + 1);
  await t.stop();
  await expect.poll(async () => (await t.remove()).ok(), { timeout: 5000 }).toBe(true);
});
