import { expect, type Page, test } from "@playwright/test";
import { noClippedControls } from "./helpers.ts";

const EVIDENCE = "data/evidence/health";
// The figures are read in a worker over the telemetry file: a few seconds on a busy machine.
const READ_MS = 15_000;
// Each window and the step its charts are drawn in (HEALTH_WINDOWS).
const WINDOWS = [
  { name: "1 hour", stepMin: 5 },
  { name: "7 days", stepMin: 180 },
  { name: "24 hours", stepMin: 30 },
];

// Each window is its own read. The strip keeps the last figures while the next one loads, so
// only the step under "Traffic" tells that the new window's answer is the one on screen.
async function pickWindows(page: Page) {
  const traffic = page.getByRole("region", { name: "Traffic" });
  for (const { name, stepMin } of WINDOWS) {
    const choice = page.getByRole("button", { name });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await expect(traffic.getByText(new RegExp(`^${stepMin} min per step`))).toBeVisible({
      timeout: READ_MS,
    });
  }
}

// The Health page against the real server: its verdict for each window, the traffic of the
// window's steps and the providers it reads from. Whatever the telemetry holds is what shows.
for (const width of [1280, 1440]) {
  test(`at ${width} the window drives the server's figures and the providers are listed`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/health");
    await expect(
      page.locator("body header").getByRole("heading", { level: 1, name: "Health" }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Health" }),
    ).toHaveAttribute("aria-current", "page");

    await expect(page.getByRole("region", { name: "Health at a glance" })).toBeVisible({
      timeout: READ_MS,
    });
    await expect(page.getByRole("region", { name: "Traffic" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Providers" })).toBeVisible();
    await pickWindows(page);
    await noClippedControls(page);
    await page.screenshot({ path: `${EVIDENCE}/health-${width}.png`, fullPage: true });
  });
}

test("on a phone the windows still switch and no control is cut off", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/health");
  await expect(page.getByRole("region", { name: "Health at a glance" })).toBeVisible({
    timeout: READ_MS,
  });
  await expect(page.getByRole("region", { name: "Providers" })).toBeVisible();
  await pickWindows(page);
  await noClippedControls(page);
  await page.screenshot({ path: `${EVIDENCE}/health-390.png`, fullPage: true });
});

// A slow telemetry read names its source after about 3 s; when it then fails, the page shows the
// error, never an empty strip. The route is held, then answered with a 500, so both branches run.
test("a slow read names the telemetry, and a failed one stays an error", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/telemetry/health**", async (route) => {
    await held;
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "telemetry_down" }),
    });
  });
  await page.goto("/health");
  const slow = page.getByText("Still reading the telemetry for this window…");
  await expect(slow).toHaveCount(0);
  await expect(slow).toBeVisible({ timeout: 6000 });
  release();
  const failed = page
    .getByRole("alert")
    .filter({ has: page.getByRole("button", { name: "Retry" }) });
  await expect(failed).toBeVisible({ timeout: 10_000 });
  await expect(slow).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Health at a glance" })).toHaveCount(0);
});
