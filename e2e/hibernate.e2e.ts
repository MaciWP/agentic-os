import { expect, type Page, test } from "@playwright/test";
import { origin, removeTerminals } from "./helpers.ts";

// A hibernated agent has no process: its tile says so and offers the way back. No real agent runs
// here, so the list is answered as the host would for one it put to sleep, and the wake call is
// counted instead of made.
async function hibernatedTile(page: Page) {
  const res = await page.request.post("/api/terminals", {
    headers: { origin, "content-type": "application/json" },
    data: { harness: "shell", location: "app" },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const id = ((await res.json()) as { terminal: { id: string } }).terminal.id;
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      response,
      json: {
        ...data,
        terminals: data.terminals.map((t: { id: string }) =>
          t.id === id ? { ...t, harness: "claude", state: "hibernated", pid: null } : t,
        ),
      },
    });
  });
  const wakes: string[] = [];
  await page.route(`**/api/terminals/${id}/resume`, (route) => {
    wakes.push(route.request().method());
    return route.fulfill({ status: 503, json: { error: "no agent in this test" } });
  });
  return { id, wakes };
}

const BANNER = "Hibernated to free memory. It wakes with its conversation when you type.";

test("a hibernated terminal says so and its button wakes it", async ({ page }) => {
  const { id, wakes } = await hibernatedTile(page);
  try {
    await page.goto(`/terminal/${id}`);
    await expect(page.getByText(BANNER)).toBeVisible();
    await page.getByRole("button", { name: "Wake", exact: true }).click();
    await expect.poll(() => wakes).toEqual(["POST"]);
    // The wake that failed is said, and the tile still offers it.
    await expect(page.getByText("Could not wake")).toBeVisible();
    await expect(page.getByRole("button", { name: "Wake", exact: true })).toBeVisible();
  } finally {
    await removeTerminals(page.request, [id]);
  }
});

test("typing in a hibernated terminal wakes it; a shortcut does not", async ({ page }) => {
  const { id, wakes } = await hibernatedTile(page);
  try {
    await page.goto(`/terminal/${id}`);
    await expect(page.getByText(BANNER)).toBeVisible();
    // A tile opens on its screen; its conversation, once read, covers it.
    await page.getByRole("button", { name: "Read the conversation" }).click();
    await page.locator("[data-conversation]").click();
    await page.keyboard.press("Control+l");
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(300);
    expect(wakes).toEqual([]);
    await page.keyboard.press("a");
    await expect.poll(() => wakes).toEqual(["POST"]);
  } finally {
    await removeTerminals(page.request, [id]);
  }
});

test("a hibernated terminal's ■ closes it in two clicks and stops nothing", async ({ page }) => {
  const { id } = await hibernatedTile(page);
  // The tile is a running shell dressed as asleep, so the calls are counted, not made.
  const calls: string[] = [];
  await page.route(`**/api/terminals/${id}/stop`, (route) => {
    calls.push("stop");
    return route.fulfill({ json: { ok: true } });
  });
  await page.route(`**/api/terminals/${id}`, (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    calls.push("delete");
    return route.fulfill({ json: { removed: true } });
  });
  try {
    await page.goto(`/terminal/${id}`);
    await expect(page.getByText(BANNER)).toBeVisible();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    const close = page.getByRole("button", { name: "Close terminal", exact: true });
    await expect(close).toBeFocused();
    await expect(page.getByRole("button", { name: "Stop only" })).toHaveCount(0);
    await close.click();
    await expect.poll(() => calls).toEqual(["delete"]);
  } finally {
    await removeTerminals(page.request, [id]);
  }
});
