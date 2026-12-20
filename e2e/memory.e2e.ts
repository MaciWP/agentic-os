import { expect, type Page, test } from "@playwright/test";
import { noClippedControls } from "./helpers.ts";

const EVIDENCE = "data/evidence/notes";
const HARNESS = ["claude-memory", "claude-md", "codex", "grok"];

// Every harness document with its mtime, from the server's own index.
async function harnessState(page: Page) {
  const out: string[] = [];
  for (const source of HARNESS) {
    const res = await page.request.get(`/api/memory/docs?source=${source}`);
    expect(res.ok()).toBe(true);
    const { docs } = (await res.json()) as { docs: { id: string; mtime: number }[] };
    for (const d of docs) out.push(`${d.id}@${d.mtime}`);
  }
  return out.sort();
}

const note = (page: Page) => page.getByRole("article", { name: "Note" });

// Deletes the open note through the UI.
async function deleteOpen(page: Page) {
  const n = note(page);
  if ((await n.getByRole("textbox", { name: "Content" }).count()) === 0)
    await n.getByRole("button", { name: "Edit" }).click();
  await n.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete permanently" }).click();
}

test("a harness note reads as Markdown, read-only, and survives a reload", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/docs");
  await expect(page.getByRole("heading", { level: 1, name: "Notes", exact: true })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Filters" })
    .getByRole("button", { name: /^Claude Code · memory/ })
    .click();
  await page.locator('[data-doc^="claude-memory:"]').first().click();
  await expect(page).toHaveURL(/\/docs\?.*id=claude-memory/);
  const readOnly = note(page).getByText("Read only", { exact: true });
  await expect(readOnly).toBeVisible();
  await expect(note(page).getByRole("textbox", { name: "Content" })).toHaveCount(0);
  await expect(note(page).getByRole("button", { name: /^(Edit|Save|Delete)/ })).toHaveCount(0);

  await page.reload();
  await expect(readOnly).toBeVisible();
  await expect(note(page).getByRole("heading", { level: 1 })).not.toBeEmpty();
  await noClippedControls(page);
  await page.screenshot({ path: `${EVIDENCE}/harness-1440.png` });

  // An id outside the index is a plain "not found", never a file read.
  await page.goto("/docs?id=claude-memory:../../settings.json");
  await expect(page.getByText("That note no longer exists or cannot be opened.")).toBeVisible();
});

test("search finds harness memory with the match highlighted", async ({ page }) => {
  await page.goto("/docs");
  const box = page.getByRole("searchbox", { name: "Search notes and memory" });
  await box.fill("memory");
  const results = page.getByRole("list", { name: "Results" });
  await expect(results.getByRole("button").first()).toBeVisible();
  await expect(results.locator("mark").first()).toBeVisible();
  await box.fill("zzqxjv");
  await expect(page.getByText("Nothing matches “zzqxjv”.")).toBeVisible();
});

test("the river picks days by keyboard, and Clear brings the whole list back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // By day, so each group is a day the test can read.
  await page.goto("/docs?v=day");
  const river = page.getByRole("region", { name: "River" });
  await expect(
    river.getByRole("img", { name: /^Notes by last change over 13 weeks/ }),
  ).toBeVisible();
  const rows = page.getByRole("region", { name: "Note list" }).locator("[data-doc]");
  await expect(rows.first()).toBeVisible();
  const before = await rows.count();

  // The start moved to today leaves only today's group.
  const start = river.getByRole("slider", { name: "Range start" });
  await start.focus();
  await start.press("End");
  await expect(river.getByRole("heading", { name: /^Last change · Today/ })).toBeVisible();
  const clear = river.getByRole("button", { name: "Clear" });
  await expect(clear).toBeVisible();
  const today = await page.evaluate(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  const days = () =>
    page
      .getByRole("region", { name: "Note list" })
      .locator('section[aria-label^="20"]')
      .evaluateAll((list) => list.map((x) => x.getAttribute("aria-label")));
  await expect.poll(async () => (await days()).filter((x) => x !== today)).toEqual([]);

  await clear.click();
  await expect(river.getByRole("heading", { name: "Last change · 13 weeks" })).toBeVisible();
  await expect(rows).toHaveCount(before);
});

test("the grouping switch lives in the URL and survives a reload", async ({ page }) => {
  await page.goto("/docs");
  const group = page.getByRole("group", { name: "Group" });
  await expect(group.getByRole("button", { name: "By ticket" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await group.getByRole("button", { name: "By day" }).click();
  await expect(page).toHaveURL(/[?&]v=day/);
  await page.reload();
  await expect(group.getByRole("button", { name: "By day" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // Day groups are headed by dates, never by ticket keys.
  const sections = page
    .getByRole("region", { name: "Note list" })
    .locator("section[aria-label]:not([aria-label='River'])");
  await expect(sections.first()).toHaveAttribute("aria-label", /^\d{4}-\d{2}-\d{2}$/);
});

test("a note is created, edited, found, and deleted; harness files stay untouched", async ({
  page,
}) => {
  const name = `e2e note ${Date.now()}`;
  const marker = `marker${Date.now()}`;
  const before = await harnessState(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/docs");
  await page.getByRole("button", { name: "New note" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/\/docs\?.*id=notes(:|%3A)/);
  // A new note is only its heading, so it opens in the editor.
  const editor = note(page).getByRole("textbox", { name: "Content" });
  await expect(editor).toHaveValue(`# ${name}\n\n`);
  const docUrl = page.url();

  try {
    await editor.fill(`# ${name}\n\nText with ${marker}.\n`);
    await expect(page.getByText("Unsaved changes")).toBeVisible();
    await note(page).getByRole("button", { name: "Save" }).click();
    await expect(note(page).getByRole("status")).toHaveText("Saved.");
    await page.reload();
    // With text it opens to read, as Markdown.
    await expect(note(page).getByText(`Text with ${marker}.`)).toBeVisible();
    await noClippedControls(page);
    await page.screenshot({ path: `${EVIDENCE}/note-1440.png` });

    await page.getByRole("searchbox", { name: "Search notes and memory" }).fill(marker);
    const hit = page
      .getByRole("list", { name: "Results" })
      .getByRole("button", { name: new RegExp(name) });
    await expect(hit).toBeVisible();
    await hit.click();
    await expect(note(page).getByText(`Text with ${marker}.`)).toBeVisible();
  } finally {
    // Clean up through the UI even when an assertion above failed.
    await page.goto(docUrl);
    await deleteOpen(page);
    await expect(page).not.toHaveURL(docUrl);
  }
  await expect(page.locator('[data-doc^="notes:"]').filter({ hasText: name })).toHaveCount(0);
  expect(await harnessState(page)).toEqual(before);
});

test("unsaved text survives reading view and another note, and a reload asks first", async ({
  page,
}) => {
  const name = `e2e draft ${Date.now()}`;
  const draft = `# ${name}\n\nUnsaved ${Date.now()}.\n`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/docs");
  await page.getByRole("button", { name: "New note" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  // The wide page opens the newest note by itself: wait for this one, or the cleanup deletes
  // whichever note was open first.
  await expect.poll(() => new URL(page.url()).searchParams.get("id")).toBe(`notes:${name}.md`);
  const docUrl = page.url();
  const editor = note(page).getByRole("textbox", { name: "Content" });
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.type());
    void d.dismiss();
  });
  try {
    await editor.fill(draft);
    await note(page).getByRole("button", { name: "Read" }).click();
    await expect(note(page).getByText("Unsaved changes")).toBeVisible();
    await note(page).getByRole("button", { name: "Edit" }).click();
    await expect(editor).toHaveValue(draft);

    // Another note and back: the text is still there, in the editor.
    const other = page.locator("[data-doc]").filter({ hasNotText: name }).first();
    await other.click();
    await expect(page).not.toHaveURL(docUrl);
    await page.locator("[data-doc]").filter({ hasText: name }).first().click();
    await expect(editor).toHaveValue(draft);

    // A reload with unsaved text asks; dismissed, the page and the text stay.
    await page.reload({ timeout: 3000 }).catch(() => {});
    expect(dialogs).toEqual(["beforeunload"]);
    await expect(editor).toHaveValue(draft);
  } finally {
    // Leaving for the cleanup drops the draft on purpose.
    page.removeAllListeners("dialog");
    page.on("dialog", (d) => void d.accept());
    await page.goto(docUrl).catch(() => {});
    // Loaded first: an empty note opens straight in the editor, so it has no Edit button.
    await expect(note(page).getByRole("textbox", { name: "Content" })).toBeVisible();
    await deleteOpen(page);
    await expect(page).not.toHaveURL(docUrl);
  }
});

test("a quick note without a ticket lands in the day's note, line after line", async ({ page }) => {
  const marker = `note${Date.now()}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/docs");
  const capture = page.getByRole("textbox", { name: "Quick note" });
  await capture.fill(`${marker} one`);
  await expect(page.getByText(/^Enter adds it to Journal \d{4}-\d{2}-\d{2}$/)).toBeVisible();
  await capture.press("Enter");
  const saved = page
    .getByRole("status")
    .filter({ hasText: /Added to Journal \d{4}-\d{2}-\d{2}\./ });
  await expect(saved).toBeVisible();
  await capture.fill(`${marker} two`);
  await capture.press("Enter");
  await expect(saved).toBeVisible();
  await expect(capture).toHaveValue("");

  try {
    await saved.getByRole("button", { name: "Open" }).click();
    await expect(note(page).getByRole("heading", { level: 1 })).toHaveText(
      /^Journal \d{4}-\d{2}-\d{2}$/,
    );
    const lines = note(page).getByRole("listitem").filter({ hasText: marker });
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toContainText(`${marker} one`);
    await expect(lines.nth(1)).toContainText(`${marker} two`);
    await page.screenshot({ path: `${EVIDENCE}/journal-1440.png` });
  } finally {
    await deleteOpen(page);
  }
});
