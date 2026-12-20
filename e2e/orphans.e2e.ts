import { expect, type Page, test } from "@playwright/test";
import type { Orphan, StopOrphansResult } from "../shared/orphans.ts";

// The PC dialog lists the processes left behind and closes them, all at once or one by one, only
// after a confirmation whose focus rests on "Keep". The list and the stops are faked: a real
// orphan cannot be made on demand, and the server's own checks are its unit tests
// (server/features/system).
const ORPHAN: Orphan = {
  pid: 4242,
  startedAt: "2026-12-06T10:00:00Z",
  command: "codex app-server",
  family: "codex",
  ageS: 3 * 3600,
  footprintMb: 465,
  reason: "parentless",
};
const BROKER: Orphan = { ...ORPHAN, pid: 5151, command: "node broker", footprintMb: 60 };

// The bar's warning is the door: it opens the PC dialog at its processes.
async function processesCard(page: Page, n: number) {
  await page.goto("/");
  await page.getByRole("button", { name: `${n} without a terminal` }).click();
  const card = page
    .getByRole("dialog", { name: "System" })
    .getByRole("region", { name: "Processes without a terminal" });
  await expect(card).toBeVisible();
  return card;
}

test("Close all stops every orphan in one request, after its confirmation", async ({ page }) => {
  let orphans: Orphan[] = [ORPHAN, BROKER, { ...BROKER, pid: 5152 }];
  const stops: unknown[] = [];
  await page.route("**/api/system/orphans", (route) => route.fulfill({ json: { orphans } }));
  await page.route("**/api/system/orphans/stop", (route) => {
    stops.push(route.request().postDataJSON());
    const stopped = orphans.map((o) => ({ pid: o.pid, stoppedWith: "term" as const }));
    orphans = [];
    const json: StopOrphansResult = { stopped, refused: [], failed: [] };
    return route.fulfill({ json });
  });

  const card = await processesCard(page, 3);
  const groups = card.getByRole("list", { name: "By command" }).getByRole("listitem");
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(0)).toContainText("node broker");
  await expect(groups.nth(0)).toContainText("2 ·");

  // The confirmation takes the focus on "Keep": Enter there keeps them all.
  await card.getByRole("button", { name: "Close all 3…" }).click();
  const confirm = card.getByRole("group", { name: "Close every process without a terminal" });
  await expect(confirm).toContainText("Close all 3? What they had not saved is lost.");
  await expect(confirm.getByRole("button", { name: "Keep" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(confirm).toHaveCount(0);
  expect(stops).toEqual([]);

  await card.getByRole("button", { name: "Close all 3…" }).click();
  await confirm.getByRole("button", { name: "Close them" }).click();
  await expect(card).toContainText("3 closed");
  await expect(card).toContainText("None: every process the app or its agents started");
  expect(stops).toEqual([
    {
      orphans: [
        { pid: 4242, startedAt: ORPHAN.startedAt },
        { pid: 5151, startedAt: ORPHAN.startedAt },
        { pid: 5152, startedAt: ORPHAN.startedAt },
      ],
    },
  ]);
  // The bar's warning goes with them.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /without a terminal/ })).toHaveCount(0);
});

test("one by one: an orphan is closed only after its confirmation, with its start time", async ({
  page,
}) => {
  let orphans: Orphan[] = [ORPHAN];
  const stops: unknown[] = [];
  await page.route("**/api/system/orphans", (route) => route.fulfill({ json: { orphans } }));
  await page.route("**/api/system/orphans/*/stop", (route) => {
    stops.push(route.request().postDataJSON());
    orphans = [];
    return route.fulfill({ json: { pid: ORPHAN.pid, stoppedWith: "term" } });
  });

  const card = await processesCard(page, 1);
  await card.getByText("One by one").click();
  await expect(card).toContainText("codex app-server");
  await expect(card).toContainText("3 h 0 min · 465 MB");

  await card.getByRole("button", { name: "Close…" }).click();
  const confirm = card.getByRole("group", { name: "Close process 4242" });
  await expect(confirm).toContainText("Close codex (pid 4242)?");
  await expect(confirm.getByRole("button", { name: "Keep" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(confirm).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Close…" })).toBeFocused();
  expect(stops).toEqual([]);

  await card.getByRole("button", { name: "Close…" }).click();
  await confirm.getByRole("button", { name: "Close it", exact: true }).click();
  await expect(card).toContainText("None: every process the app or its agents started");
  expect(stops).toEqual([{ startedAt: ORPHAN.startedAt }]);
  // The focus stays in the dialog, never back at the top of the page.
  expect(await page.evaluate(() => document.activeElement?.closest("dialog") !== null)).toBe(true);
});

test("a refused stop says why and keeps the orphan listed", async ({ page }) => {
  await page.route("**/api/system/orphans", (route) =>
    route.fulfill({ json: { orphans: [ORPHAN] } }),
  );
  await page.route("**/api/system/orphans/*/stop", (route) =>
    route.fulfill({ status: 409, json: { error: "not_orphan" } }),
  );
  const card = await processesCard(page, 1);
  await card.getByText("One by one").click();
  await card.getByRole("button", { name: "Close…" }).click();
  await card.getByRole("button", { name: "Close it", exact: true }).click();
  await expect(card).toContainText(
    "Not closed: it is no longer an orphan, or its pid now belongs to another process",
  );
  await expect(card.getByRole("button", { name: "Close…" })).toBeEnabled();
});
