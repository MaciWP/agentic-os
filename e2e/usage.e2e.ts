import { expect, test } from "@playwright/test";
import { noClippedControls } from "./helpers.ts";

const EVIDENCE = "data/evidence/usage";
// The report reads every transcript on disk: a week took 6.9 s at load 30 (2026-10-08), past an
// assertion's 5 s. A step that asks for a new range waits this long for it.
const REPORT_MS = 30_000;

// Usage by quota week: the period in the page bar drives every tab and rides in the URL, as
// do a ticket picked from the ledger and the open tab. Real transcripts, so the test reads
// whatever the week holds.
for (const width of [1280, 1440]) {
  test(`at ${width} the week drives every section, and a ticket rides in the URL`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/usage");
    // General opens first: the period's figures, then at its foot the last weeks of how the AI
    // is used, in four lanes.
    const weekly = page.getByRole("region", { name: "How you use AI, week by week" });
    await expect(weekly).toBeVisible({ timeout: REPORT_MS });
    for (const lane of [
      "Your decisions",
      "Log Pose calibration",
      "Advisor spend",
      "Skill routing: Log Pose against the hook",
    ])
      await expect(weekly.getByRole("region", { name: lane })).toBeVisible({ timeout: REPORT_MS });
    // No range of days of its own any more: the period above is the only clock.
    await expect(page.getByRole("button", { name: "30 days" })).toHaveCount(0);
    await expect(page.getByLabel("From", { exact: true })).toHaveCount(0);

    // One tab per topic under the bar; each shows its own panel and rides in the URL.
    const tabs = page.getByRole("tablist", { name: "Usage topics" });
    const open = async (name: string) => {
      await tabs.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
      const panel = page.getByRole("tabpanel");
      await expect(panel).toBeVisible();
      // The switch shows at once: the underline and the ink sit on the selected tab only.
      const lit = await tabs.getByRole("tab").evaluateAll((els) =>
        els.map((el) => ({
          selected: el.getAttribute("aria-selected") === "true",
          underline: getComputedStyle(el, "::after").opacity === "1",
          color: getComputedStyle(el).color,
        })),
      );
      expect(lit.map((t) => t.underline)).toEqual(lit.map((t) => t.selected));
      const ink = lit.find((t) => t.selected)?.color;
      expect(lit.filter((t) => t.color === ink)).toHaveLength(1);
      return panel;
    };
    await expect(tabs.getByRole("tab")).toHaveText([
      /^General/,
      /^Spend and tickets/,
      /^Models/,
      /^Log Pose/,
      /^Router and skills/,
      /^Poneglyph/,
      /^Tooling/,
      /^Inventory/,
    ]);
    await expect(tabs.getByRole("tab", { selected: true })).toHaveText(/^General/);
    await page.screenshot({ path: `${EVIDENCE}/general-${width}.png` });

    await open("Spend and tickets");
    await expect(page).toHaveURL(/tab=spend/);
    await expect(page.getByRole("region", { name: "Spend in this period" })).toBeVisible({
      timeout: REPORT_MS,
    });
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
      // Dropping the ticket keeps the open tab.
      await expect(tabs.getByRole("tab", { selected: true })).toHaveText(/^Spend and tickets/);
    }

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
      for (const name of ["Effort fit", "Signals by level", "Advisor gauge fit", "Dictation"])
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

    // Poneglyph: the same five lanes for each harness, Claude first; where a harness records
    // nothing, the figure says so instead of drawing a zero.
    const poneglyph = await open("Poneglyph");
    await expect(page).toHaveURL(/tab=poneglyph/);
    const effect = poneglyph.getByRole("region", { name: "Cost and effect, week by week" });
    for (const lane of [
      "What you do",
      "What it adds to the context",
      "What it spends",
      "How it runs",
      "What comes out",
    ])
      await expect(effect.getByRole("region", { name: lane })).toBeVisible({ timeout: REPORT_MS });
    const harness = effect.getByRole("group", { name: "Harness" });
    await expect(harness.getByRole("button", { name: "Claude" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(effect.getByText("Sessions you work in", { exact: true })).toBeVisible();
    await expect(effect.getByText("Output style rule checks kept", { exact: true })).toBeVisible();
    await page.setViewportSize({ width, height: 4000 });
    await effect.screenshot({ path: `${EVIDENCE}/poneglyph-claude-${width}.png` });
    await harness.getByRole("button", { name: "Codex" }).click();
    await expect(
      effect.getByText("a hook Codex kills writes no line to the run log"),
    ).toBeVisible();
    await expect(effect.getByRole("list", { name: "Not measurable" })).toHaveCount(5);
    await effect.screenshot({ path: `${EVIDENCE}/poneglyph-codex-${width}.png` });
    await page.setViewportSize({ width, height: 900 });

    const health = await open("Tooling");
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
    // lives with the sources, in Tooling.
    await open("Tooling");
    const calls = await page.getByText(/ calls$/).textContent();
    await page.getByRole("button", { name: "Previous week" }).click();
    await expect(page).toHaveURL(/offset=1/);
    // Moving the period keeps the open tab.
    await expect(page).toHaveURL(/tab=health/);
    await expect(page.getByText(/ calls$/)).not.toHaveText(calls ?? "", { timeout: REPORT_MS });
  });
}

// An old link's range is ignored: it opens on the current week with its ticket, on the tab that
// shows it, and the first move writes a clean URL.
test("an old link's dates are dropped; the ticket stays", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/usage?all=true&from=2026-01-01&ticket=none");
  await expect(page.getByRole("region", { name: "Spend in this period" })).toBeVisible({
    timeout: REPORT_MS,
  });
  await expect(page.getByRole("article", { name: "No ticket" })).toBeVisible();
  await page.getByRole("button", { name: "Previous week" }).click();
  await expect(page).toHaveURL(/offset=1/);
  await expect(page).not.toHaveURL(/all=true|from=/);
  await expect(page).toHaveURL(/ticket=none/);
});

// The bar moves the quota week back and forth, switches to months, filters and colours; the
// filters ride in the URL and every tab reads them, saying what it cannot cut. General reads
// as a table too, and a new tab always opens at its top.
test("the bar's period and filters drive every tab and ride in the URL", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/usage");
  const panel = page.getByRole("region", { name: /Quota week/ });
  await expect(panel.getByText(/Spent so far/)).toBeVisible({ timeout: REPORT_MS });
  await expect(panel.getByText(/in progress/)).toBeVisible();
  const next = page.getByRole("button", { name: "Next week" });
  await expect(next).toBeDisabled();
  await page.getByRole("button", { name: "Previous week" }).click();
  await expect(panel.getByText(/closed/)).toBeVisible({ timeout: REPORT_MS });
  await expect(next).toBeEnabled();
  await page.getByRole("button", { name: "Back to current" }).click();
  await expect(panel.getByText(/in progress/)).toBeVisible({ timeout: REPORT_MS });

  // Scope and harness wait in the bar's "Filters" popover, which counts the ones on.
  const filters = page.getByRole("button", { name: /^Filters/ });
  await filters.click();
  const scope = page.getByRole("group", { name: "Scope" });
  await scope.getByRole("button", { name: "No ticket" }).click();
  await expect(scope.getByRole("button", { name: "No ticket" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page).toHaveURL(/scope=none/);
  await page.keyboard.press("Escape");
  await expect(filters).toHaveAccessibleName(/^Filters\s*1/);
  // Unit and colour share one menu, whose button names both.
  const view = page.getByRole("button", { name: /^View: / });
  await view.click();
  await page.getByRole("menuitemradio", { name: "Model" }).click();
  await expect(page).toHaveURL(/color=model/);
  await view.click();
  await page.getByRole("menuitemradio", { name: "Tokens" }).click();
  await expect(page).toHaveURL(/unit=tokens/);
  await expect(view).toHaveAccessibleName("View: Tokens · Model");
  await panel.getByRole("button", { name: "View as table" }).click();
  await expect(
    panel
      .getByRole("table", { name: "Spend by series" })
      .or(panel.getByText("Nothing spent in this period with these filters.")),
  ).toBeVisible();
  // The weekly chart is not cut by ticket, and says so.
  await expect(page.getByRole("region", { name: "How you use AI, week by week" })).toContainText(
    "Not split by ticket.",
    { timeout: REPORT_MS },
  );

  // A tab switch from deep in General opens the new tab at its top, filters kept.
  const scroller = page.getByRole("tabpanel").locator("xpath=../..");
  await scroller.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const tabs = page.getByRole("tablist", { name: "Usage topics" });
  await tabs.getByRole("tab", { name: /^Spend and tickets/ }).click();
  await expect(page).toHaveURL(/tab=spend/);
  await expect(page).toHaveURL(/scope=none/);
  await expect(page.getByRole("tabpanel")).toContainText("Not split by ticket; amounts in US$.", {
    timeout: REPORT_MS,
  });
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(0);
  // A reload keeps every filter.
  await page.reload();
  await filters.click();
  await expect(scope.getByRole("button", { name: "No ticket" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(tabs.getByRole("tab", { selected: true })).toHaveText(/^Spend and tickets/);

  await tabs.getByRole("tab", { name: /^General/ }).click();
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await expect(page.getByRole("region", { name: /^Month/ })).toBeVisible({ timeout: REPORT_MS });
  await expect(page.getByRole("button", { name: "Previous month" })).toBeVisible();
  await noClippedControls(page);
  await page.screenshot({ path: `${EVIDENCE}/period-1280.png`, fullPage: true });
});
