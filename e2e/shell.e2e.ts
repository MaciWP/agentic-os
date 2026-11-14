import { expect, test } from "@playwright/test";
import { noClippedControls } from "./helpers.ts";

const EVIDENCE = "data/evidence/shell";
// The pages with a bar of their own, which the app's top bar holds right of the main menu.
const BARS = [
  { to: "/", title: "Home" },
  { to: "/terminals", title: "Deck" },
  { to: "/agents", title: "Agents" },
  { to: "/usage", title: "Usage" },
  { to: "/health", title: "Health" },
  { to: "/tickets", title: "Tickets" },
];

for (const width of [390, 1024, 1280, 1440]) {
  test(`at ${width} each page's bar sits in the app's top bar and clips nothing`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const header = page.locator("body header").first();
    for (const bar of BARS) {
      await page.goto(bar.to);
      await expect(header.getByRole("heading", { level: 1, name: bar.title })).toBeVisible();
      // Measure Usage once General is in, so the bar holds everything it will hold.
      if (bar.to === "/usage")
        await expect(
          page.getByRole("region", { name: "How you use AI, week by week" }),
        ).toBeVisible({
          timeout: 30_000,
        });
      // The main menu names each page even where it shows only icons.
      await expect(
        page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }),
      ).toBeVisible();
      await noClippedControls(page);
      // One row from md: the page keeps the height of the second bar it used to draw.
      if (width >= 1280) expect((await header.boundingBox())?.height).toBeLessThanOrEqual(45);
      await page.screenshot({ path: `${EVIDENCE}/${bar.title}-${width}.png` });
    }
  });
}

test("Home fits at 1024", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto("/");
  await expect(
    page.locator("body header").first().getByRole("heading", { level: 1, name: "Home" }),
  ).toBeVisible();
  await noClippedControls(page);
  await page.screenshot({ path: `${EVIDENCE}/home-1024.png` });
});

test("a lost event stream is said under the top bar, and the notice goes once it is back", async ({
  page,
}) => {
  // The lists are not polled: without the stream nothing on screen updates, so it must say so.
  await page.route("**/api/events", (route) => route.abort());
  await page.goto("/");
  const notice = page.getByRole("alert").filter({ hasText: "No connection to the server" });
  await expect(notice).toBeVisible({ timeout: 10_000 });
  await page.unroute("**/api/events");
  await expect(notice).toBeHidden({ timeout: 15_000 });
});

// A remote device with Jira disconnected reads where to reconnect in the status bar, not a link
// to a page the ingress refuses. The note must fit inside the bar.
for (const width of [1024, 1280]) {
  test(`at ${width} a remote device's Jira note fits the status bar`, async ({ page }) => {
    await page.route("**/api/access", (route) =>
      route.fulfill({ json: { remote: true, desktop: false } }),
    );
    await page.route("**/api/connections", (route) =>
      route.fulfill({
        json: {
          connections: [
            { provider: "atlassian", status: "not_connected", account: null, detail: null },
            { provider: "github", status: "connected", account: "me", detail: null },
          ],
        },
      }),
    );
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const footer = page.locator("body footer").last();
    const note = footer
      .getByRole("list", { name: "Connections" })
      .getByText("Reconnect it from the Mac");
    await expect(note).toBeVisible();
    await expect(page.locator('a[href="/auth/atlassian/start"]')).toHaveCount(0);
    const box = await note.boundingBox();
    const bar = await footer.boundingBox();
    expect(box && bar && box.x + box.width <= bar.x + bar.width + 0.5).toBe(true);
    await noClippedControls(page);
    await page.screenshot({ path: `${EVIDENCE}/remote-jira-${width}.png` });
  });
}
