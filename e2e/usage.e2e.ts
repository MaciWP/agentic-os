import { expect, test } from "@playwright/test";
import { noClippedControls } from "./helpers.ts";

const EVIDENCE = "data/evidence/usage";
// The report reads every transcript on disk: a week took 6.9 s at load 30 (2026-10-08), past an
// assertion's 5 s. A step that asks for a new range waits this long for it.
const REPORT_MS = 30_000;

// Usage by quota week: the period on top drives every section under it and rides in the URL,
// as does a ticket picked from the ledger and the open topic tab. Real transcripts, so the test
// reads whatever the week holds.
for (const width of [1280, 1440]) {
  test(`at ${width} the week drives every section, and a ticket rides in the URL`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/usage");
    await expect(page.getByRole("region", { name: "Spend in this period" })).toBeVisible({
      timeout: REPORT_MS,
    });
    // No range of days of its own any more: the period above is the only clock.
    await expect(page.getByRole("button", { name: "30 days" })).toHaveCount(0);
    await expect(page.getByLabel("From", { exact: true })).toHaveCount(0);

    const ledger = page.getByRole("navigation", { name: "Tickets" });
    const all = ledger.getByRole("button").filter({ hasText: "All tickets" });
    await expect(all).toHaveAttribute("aria-current", "true");
    const rows = ledger.getByRole("button");
    if ((await rows.count()) > 1) {
      await rows.nth(1).click();
      await expect(page).toHaveURL(/ticket=/);
      await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
      await all.click();
      await expect(page).not.toHaveURL(/ticket=/);
    }

    // One tab per topic under the chart; each shows its own panel and rides in the URL.
    const tabs = page.getByRole("tablist", { name: "Usage topics" });
    const open = async (name: string) => {
      await tabs.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
      const panel = page.getByRole("tabpanel");
      await expect(panel).toBeVisible();
      return panel;
    };
    await expect(tabs.getByRole("tab")).toHaveText([
      /^Spend and tickets/,
      /^Models/,
      /^Log Pose/,
      /^Router and skills/,
      /^Health/,
      /^Inventory/,
    ]);
    await expect(tabs.getByRole("tab", { selected: true })).toHaveText(/^Spend and tickets/);
    await expect(page.getByRole("region", { name: "Spend in this period" })).toBeVisible();

    const models = await open("Models");
    await expect(page).toHaveURL(/tab=models/);
    await expect(models.getByRole("region", { name: "Who uses each model" })).toBeVisible();
    await expect(
      models.getByRole("region", { name: "Spend by effort level", exact: true }),
    ).toBeVisible();
    // The reason behind a figure is one hover or one Tab away, never a line under it.
    const why = models.getByRole("button", { name: /^What it is for: / }).first();
    await why.focus();
    await expect(page.getByRole("tooltip")).toContainText("What it is for:");
    await page.screenshot({ path: `${EVIDENCE}/tab-models-${width}.png` });

    // With mod runs in the week, Log Pose answers whether its effort, gauge and fixes fit. The
    // judge's button shows its price and is never pressed here: a pass is a real Sonnet spend.
    const pose = await open("Log Pose");
    await expect(pose.getByRole("region", { name: "Log Pose", exact: true })).toBeVisible();
    if ((await pose.getByText(/the router still runs on the hook/).count()) === 0) {
      for (const name of [
        "Does it pick the effort well?",
        "Signals by level",
        "Does it ask for the advisor well?",
        "Dictation",
      ])
        await expect(pose.getByRole("region", { name, exact: true })).toBeVisible();
      await expect(
        pose.getByRole("button", {
          name: /^(Judge this period|Repeat)( · ≈\$.+)?$|^Judging…$/,
        }),
      ).toBeVisible();
      // The page scrolls inside its own box: a tall window fits the whole panel in one shot.
      await page.setViewportSize({ width, height: 4000 });
      await pose.screenshot({ path: `${EVIDENCE}/logpose-${width}.png` });
      await page.setViewportSize({ width, height: 900 });
    }
    const router = await open("Router and skills");
    await expect(router.getByRole("region", { name: "Skill router", exact: true })).toBeVisible();

    const health = await open("Health");
    const vitals = health.getByRole("region", { name: "Health in this period" });
    await expect(vitals).toBeVisible();
    await expect(vitals.getByText(/^Cache breaks/)).toBeVisible();
    await vitals.screenshot({ path: `${EVIDENCE}/health-${width}.png` });
    const hooks = health.getByRole("region", { name: "Hooks", exact: true });
    await expect(
      hooks.getByRole("list", { name: "Hooks" }).or(hooks.getByText("No hooks in this period.")),
    ).toBeVisible();
    await hooks.getByRole("button", { name: "View as table" }).click();
    await expect(
      hooks.getByRole("table", { name: "Hooks" }).or(hooks.getByText("No hooks in this period.")),
    ).toBeVisible();
    // The inventory is a tab with every count panel open.
    const inventory = await open("Inventory");
    for (const name of ["Skills", "Subagents", "Commands", "Tools", "MCP servers"])
      await expect(inventory.getByRole("region", { name, exact: true })).toBeVisible();
    // A reload keeps the tab.
    await page.reload();
    await expect(tabs.getByRole("tab", { selected: true })).toHaveText(/^Inventory/, {
      timeout: REPORT_MS,
    });
    // A long panel unfolds in place, with no scroll of its own.
    const more = page.getByRole("button", { name: /^See all \(\d+\)$/ }).first();
    if ((await more.count()) > 0) {
      await more.click();
      await expect(page.getByRole("button", { name: "See less" }).first()).toBeVisible();
    }
    await noClippedControls(page);
    await page.screenshot({ path: `${EVIDENCE}/week-${width}.png`, fullPage: true });

    // The week before: the URL keeps it, and the sections below read it too. The call count
    // lives with the sources, in Health.
    await open("Health");
    const calls = await page.getByText(/ calls$/).textContent();
    await page.getByRole("button", { name: "Previous week" }).click();
    await expect(page).toHaveURL(/offset=1/);
    // Moving the period keeps the open tab.
    await expect(page).toHaveURL(/tab=health/);
    await expect(page.getByText(/ calls$/)).not.toHaveText(calls ?? "", { timeout: REPORT_MS });
  });
}

// An old link's range is ignored: it opens on the current week with its ticket, and the first
// move writes a clean URL.
test("an old link's dates are dropped; the ticket stays", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/usage?all=true&from=2026-01-01&ticket=none");
  await expect(page.getByRole("region", { name: "Spend in this period" })).toBeVisible({
    timeout: REPORT_MS,
  });
  await expect(
    page.getByRole("region", { name: /Quota week/ }).getByText(/in progress/),
  ).toBeVisible({
    timeout: REPORT_MS,
  });
  await expect(page.getByRole("article", { name: "No ticket" })).toBeVisible();
  await page.getByRole("button", { name: "Previous week" }).click();
  await expect(page).toHaveURL(/offset=1/);
  await expect(page).not.toHaveURL(/all=true|from=/);
  await expect(page).toHaveURL(/ticket=none/);
});

// The quota week on top: it moves a week back and forth, switches to months, filters and
// colours without leaving the page, and reads as a table too.
test("the period panel moves through weeks and months and reads as a table", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/usage");
  const panel = page.getByRole("region", { name: /Quota week/ });
  await expect(panel.getByText(/Spent so far/)).toBeVisible({ timeout: REPORT_MS });
  await expect(panel.getByText(/in progress/)).toBeVisible();
  const next = panel.getByRole("button", { name: "Next week" });
  await expect(next).toBeDisabled();
  await panel.getByRole("button", { name: "Previous week" }).click();
  await expect(panel.getByText(/closed/)).toBeVisible({ timeout: REPORT_MS });
  await expect(next).toBeEnabled();
  await panel.getByRole("button", { name: "Back to current" }).click();
  await expect(panel.getByText(/in progress/)).toBeVisible({ timeout: REPORT_MS });

  await panel.getByRole("button", { name: "No ticket" }).click();
  await expect(panel.getByRole("button", { name: "No ticket" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await panel.getByLabel("Color by").selectOption("model");
  await panel.getByRole("button", { name: "Tokens" }).click();
  await panel.getByRole("button", { name: "View as table" }).click();
  await expect(
    panel
      .getByRole("table", { name: "Spend by series" })
      .or(panel.getByText("Nothing spent in this period with these filters.")),
  ).toBeVisible();

  await panel.getByRole("button", { name: "Month", exact: true }).click();
  await expect(page.getByRole("region", { name: /^Month/ })).toBeVisible({ timeout: REPORT_MS });
  await expect(page.getByRole("button", { name: "Previous month" })).toBeVisible();
  await noClippedControls(page);
  await page.screenshot({ path: `${EVIDENCE}/period-1280.png`, fullPage: true });
});
