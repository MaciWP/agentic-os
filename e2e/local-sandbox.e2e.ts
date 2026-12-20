import { expect, test } from "@playwright/test";
import { appNode, openTree, rowPlus } from "./helpers.ts";

// The tree's Local Claude button: its click launches inside the sandbox, its right click offers
// the same launch without it. The launch request is caught before the server, so nothing starts.
test("Local Claude launches sandboxed on click and unsandboxed only from its right-click menu", async ({
  page,
}) => {
  const sent: Record<string, unknown>[] = [];
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error: "launch_rejected", detail: "caught by the test" }),
    });
  });
  await page.goto("/terminals");
  await openTree(page);
  const app = await appNode(page);
  const local = await rowPlus(page, app.location, app.name, "Local Claude");
  await expect(local).toBeEnabled();

  await local.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ harness: "claude", model: "local" });
  expect(sent[0]).not.toHaveProperty("unsandboxed");

  await local.click({ button: "right" });
  const free = page.getByRole("menuitem", { name: "Without the sandbox: it can change any file" });
  await expect(free).toBeVisible();
  await free.click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toMatchObject({ harness: "claude", model: "local", unsandboxed: true });
  // The menu gives the focus back to the button it hangs from.
  await expect(free).toBeHidden();
  await expect(local).toBeFocused();

  // Escape closes it with nothing launched.
  await local.click({ button: "right" });
  await expect(free).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(free).toBeHidden();
  expect(sent).toHaveLength(2);
});
