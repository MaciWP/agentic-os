import { expect, test } from "@playwright/test";
import { origin, removeTerminals } from "./helpers.ts";

const headers = { origin, "content-type": "application/json" };

test("Stop and close removes the terminal for good", async ({ page, request }) => {
  const res = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "repo:contract" },
  });
  expect(res.ok()).toBe(true);
  const id = ((await res.json()) as { terminal: { id: string } }).terminal.id;

  try {
    await page.goto("/agents");
    const row = page.locator("li, tr", { has: page.locator(`a[href*="${id}&node="]`) });
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.getByRole("button", { name: /^More actions for / }).click();
    await page.getByRole("menuitem", { name: /^Stop / }).click();
    await page.getByRole("button", { name: "Stop and close" }).click();
    // The terminal must leave the server's list for good.
    await expect
      .poll(
        async () => {
          const { terminals } = (await (await request.get("/api/terminals")).json()) as {
            terminals: { id: string }[];
          };
          return !terminals.some((t) => t.id === id);
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    await expect(row).toHaveCount(0, { timeout: 8_000 });
  } finally {
    await removeTerminals(request, [id]);
  }
});
