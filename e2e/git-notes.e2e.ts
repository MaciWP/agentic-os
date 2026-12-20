import { expect, test } from "@playwright/test";
import { currentDeck, noClippedControls, repoNode, resetWorkspace, rowPlus } from "./helpers.ts";
import { REPO_GIT } from "./repos.ts";

// Notes on the seeded throwaway repo's diff: they live in the page's storage, so the checkout
// itself is never touched. Evidence holds company data.
const EVIDENCE = "data/evidence/notes";

test.beforeEach(async ({ request }) => resetWorkspace(request));

test("a note on a line or a range stays after a reload, counts on its file and waits to be sent", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/projects?node=${REPO_GIT}&tab=git`);
  await expect.poll(async () => (await currentDeck(page))?.node).toBe(REPO_GIT);
  const { name: appName, location } = await repoNode(page, REPO_GIT);
  await (await rowPlus(page, location, appName, "Git")).click();
  await expect
    .poll(async () => (await currentDeck(page))?.ids)
    .toContain(`git:${encodeURIComponent(REPO_GIT)}`);
  const tile = page.getByRole("region", { name: `Git of ${appName}` });
  const rows = tile.locator("[data-pick]");
  await expect(rows.first()).toBeVisible();

  // The first changed file whose diff has at least three line numbers.
  const gutter = tile.getByRole("button", { name: /^Note on line / });
  let path = "";
  for (let i = 0; i < Math.min(await rows.count(), 8) && !path; i++) {
    const label = (await rows.nth(i).getAttribute("aria-label")) ?? "";
    const loaded = page.waitForResponse((r) => r.url().includes("/api/git/diff?") && r.ok());
    await rows.nth(i).click();
    await loaded;
    await expect(tile.getByRole("region", { name: /^Diff of / })).toBeVisible();
    if ((await gutter.count()) >= 3) path = label.slice(0, label.lastIndexOf(", "));
  }
  test.skip(!path, "no changed file with a text diff in this checkout");
  const row = tile.locator(`[data-pick][aria-label^="${path}, "]`);

  // A click opens the editor on that line; Shift+click on another line of its hunk makes a range.
  await gutter.nth(0).click();
  const editor = tile.getByRole("textbox", { name: "Note text" });
  await expect(editor).toBeFocused();
  await expect(tile.getByText(/^New note · line \d+/)).toBeVisible();
  // A context line has two numbers, an added or removed one one: the third button is on another
  // line of the first hunk, which holds at least three context lines.
  await gutter.nth(2).click({ modifiers: ["Shift"] });
  await expect(tile.getByText(/^New note · lines \d+–\d+/)).toBeVisible();
  await tile
    .getByRole("group", { name: "Note type" })
    .getByRole("button", { name: "question" })
    .click();
  await tile
    .getByRole("group", { name: "Quick phrases" })
    .getByRole("button", { name: /^Add a test/ })
    .click();
  await expect(editor).toHaveValue("Add a test that covers it.");
  await editor.press("ControlOrMeta+Enter");
  await expect(editor).toHaveCount(0);

  const card = tile.locator("[data-note]");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("question");
  await expect(card).toContainText(/lines \d+–\d+/);
  await expect(card).toContainText("Add a test that covers it.");
  const bar = tile.getByRole("region", { name: "Diff notes" });
  await expect(bar).toContainText("1 note");
  await expect(bar).toContainText("in 1 file");
  await expect(row).toHaveAttribute("aria-label", /, 1 note not sent$/);
  // The throwaway server runs no agent in this checkout: the bar says why and cannot send.
  await expect(bar.getByText("no agent is running in this checkout")).toBeVisible();
  await expect(bar.getByRole("button", { name: "Send 1" })).toBeDisabled();
  await noClippedControls(page);
  await page.screenshot({ path: `${EVIDENCE}/note-saved-1280-dark.png` });

  // A reload keeps it: the badge on the file and the card in its diff.
  await page.reload();
  await expect(row).toHaveAttribute("aria-label", /, 1 note not sent$/);
  await row.click();
  await expect(tile.locator("[data-note]")).toHaveCount(1);
  await expect(tile.locator("[data-note]")).toContainText("Add a test that covers it.");

  // Side by side, a context line sits on both halves of its row: the note shows once.
  await tile
    .getByRole("group", { name: "Diff view" })
    .getByRole("button", { name: "Side by side" })
    .click();
  await expect(tile.locator("[data-note]")).toHaveCount(1);
  await noClippedControls(page);

  // Deleting it clears the badge and the bar.
  await tile.getByRole("button", { name: /^Delete the note of / }).click();
  await expect(tile.locator("[data-note]")).toHaveCount(0);
  await expect(tile.getByRole("region", { name: "Diff notes" })).toHaveCount(0);
  await expect(row).not.toHaveAttribute("aria-label", /note/);
});
