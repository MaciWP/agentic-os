import { expect, type Route, test } from "@playwright/test";
import { noClippedControls, origin } from "./helpers.ts";

// Real server, real Jira. Screenshots hold company data, so they go to data/evidence.
const EVIDENCE = "data/evidence/home";

// One synthetic Outlook mail (rule 9: no company data), served in place of the Mac's helper.
const MAIL = {
  id: "9001",
  messageId: `e2e-${Date.now()}@example.test`,
  subject: `e2e mail ${Date.now()}`,
  from: "Ana Example <ana@example.test>",
  at: new Date().toISOString(),
  unread: true,
  flagged: false,
};

const localDay = (offset: number) => {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset + 1);
  return { from: start.toISOString(), to: end.toISOString() };
};

test("Home has Work, Today and Personal, and opens “Ticket by ticket” in the center", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  for (const name of ["Work", "Today", "Personal"])
    await expect(page.getByRole("region", { name, exact: true })).toBeVisible();

  const center = page.getByRole("region", { name: "Center" });
  await center.getByRole("button", { name: "Ticket by ticket" }).click();
  await expect(center.getByRole("heading", { level: 1, name: "Ticket by ticket" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(center.getByRole("region", { name: "Today" })).toBeVisible();
});

test("the old “Hoy” link (/hoy) lands on Home", async ({ page }) => {
  await page.goto("/hoy");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("region", { name: "Summary of the day" })).toBeVisible();
});

test("a typed task reads its day, time and priority; one for today is ticked and taken back", async ({
  page,
}) => {
  await page.goto("/");
  const today = page.getByRole("region", { name: "Today" });
  const input = today.getByRole("textbox", { name: "New task" });
  const later = `e2e later ${Date.now()}`;
  await input.fill(`${later} tomorrow 16:00 !`);
  const chips = today.getByRole("list", { name: "Read from the task" });
  await expect(chips.getByRole("button", { name: "Remove tomorrow" })).toBeVisible();
  await expect(chips.getByRole("button", { name: "Remove 16:00" })).toBeVisible();
  await expect(chips.getByRole("button", { name: "Remove priority" })).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("");
  // Due tomorrow: not on today's list.
  await expect(today.getByRole("checkbox", { name: later })).toHaveCount(0);

  const title = `e2e task ${Date.now()}`;
  await input.fill(title);
  await input.press("Enter");
  const box = page.getByRole("region", { name: "Tasks" }).getByRole("checkbox", { name: title });
  await expect(box).not.toBeChecked();
  await box.check();
  await expect(box).toBeChecked();
  await box.uncheck();
  await expect(box).not.toBeChecked();
});

test("a mail dragged to “Today” becomes a task linked to it", async ({ page }) => {
  await page.route(/\/api\/mac\/outlook\/inbox(\?|$)/, (route) =>
    route.fulfill({ json: { total: 1, messages: [MAIL] } }),
  );
  await page.goto("/");
  const work = page.getByRole("region", { name: "Work", exact: true });
  const row = work.getByRole("listitem").filter({ hasText: MAIL.subject });
  await row.dragTo(page.getByRole("region", { name: "Today" }));
  await expect(
    page.getByRole("region", { name: "Tasks" }).getByRole("checkbox", { name: MAIL.subject }),
  ).toBeVisible();
  await expect(row.getByText("In Today")).toBeVisible();
});

test("“Today” records the day's meetings once both calendars answered, not once per calendar", async ({
  page,
}) => {
  const after = (ms: number, json: unknown) => async (route: Route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.fulfill({ json });
  };
  await page.route(/\/api\/google\/agenda$/, after(200, { events: [] }));
  await page.route(/\/api\/mac\/outlook\/agenda$/, after(900, { events: [] }));
  await page.route(/\/api\/mac\/outlook\/inbox$/, after(0, { total: 0, messages: [] }));
  const syncs: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/api/meetings/sync"))
      syncs.push(req.postData() ?? "");
  });
  await page.goto("/");
  await expect.poll(() => syncs.length).toBe(1);
  await page.waitForTimeout(1500);
  expect(syncs).toHaveLength(1);
  expect(JSON.parse(syncs[0] as string).sources).toEqual(["google", "outlook"]);
});

test("Outlook without the Calendars grant offers “Give permission”, and says when Settings opened", async ({
  page,
}) => {
  // Both answered here: on the real route macOS would ask, or Settings would open, on this Mac.
  await page.route(/\/api\/mac\/outlook\/agenda$/, (route) =>
    route.fulfill({ status: 503, json: { error: "not_granted", detail: "" } }),
  );
  await page.route(/\/api\/mac\/outlook\/inbox$/, (route) =>
    route.fulfill({ json: { total: 0, messages: [] } }),
  );
  let asked = 0;
  await page.route(/\/api\/mac\/outlook\/grant$/, (route) => {
    asked++;
    return route.fulfill({ json: { calendar: "denied", settings: true } });
  });
  await page.goto("/");
  const today = page.getByRole("region", { name: "Today" });
  await expect(
    today.getByText("Outlook: AgenticMac needs permission in Privacy and Security"),
  ).toBeVisible();
  await today.getByRole("button", { name: "Give permission" }).click();
  await expect(
    today.getByText("Settings opened: tick AgenticMac in Calendars and come back here."),
  ).toBeVisible();
  expect(asked).toBe(1);
});

test("a meeting of yesterday never closed stays in “Today” until it is closed", async ({
  page,
}) => {
  const title = `e2e meeting ${Date.now()}`;
  const day = localDay(-1);
  const start = new Date(Date.parse(day.from) + 10 * 3600_000).toISOString();
  const end = new Date(Date.parse(day.from) + 11 * 3600_000).toISOString();
  const res = await page.request.post("/api/meetings/sync", {
    headers: { origin, "content-type": "application/json" },
    data: {
      ...day,
      sources: ["outlook"],
      events: [
        { source: "outlook", eventKey: title, occurrence: start, title, start, end, allDay: false },
      ],
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  await page.goto("/");
  const open = page.getByRole("region", { name: "Not closed" });
  await expect(open.getByText(title)).toBeVisible();
  await open.getByRole("button", { name: `Close ${title}` }).click();
  await expect(page.getByText(title)).toHaveCount(0);
});

test("a meeting's note is made from “Today”, its lines become tasks, and it closes", async ({
  page,
}) => {
  const title = `e2e note ${Date.now()}`;
  const line = `e2e line ${Date.now()}`;
  const day = localDay(0);
  const start = new Date(Date.parse(day.from) + 9 * 3600_000).toISOString();
  const end = new Date(Date.parse(day.from) + 10 * 3600_000).toISOString();
  const res = await page.request.post("/api/meetings/sync", {
    headers: { origin, "content-type": "application/json" },
    data: {
      ...day,
      sources: ["outlook"],
      events: [
        { source: "outlook", eventKey: title, occurrence: start, title, start, end, allDay: false },
      ],
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  await page.goto("/");
  const agenda = page.getByRole("region", { name: "Agenda" });
  await agenda.getByRole("button", { name: `Notes for ${title}` }).click();

  const note = page.getByRole("article", { name: `Note for ${title}` });
  const text = note.getByRole("textbox", { name: "Content" });
  await expect(text).toHaveValue(new RegExp(`^# Meeting · ${title} · `));
  await expect(note.getByRole("button", { name: "Nothing to move to tasks" })).toBeDisabled();
  await text.fill(`${(await text.inputValue()).replace(/- \[ \] $/m, `- [ ] ${line}`)}`);
  await note.getByRole("button", { name: "Save" }).click();
  await note.getByRole("button", { name: "Move 1 to tasks" }).click();
  await expect(note.getByText("1 task moved to Today.")).toBeVisible();
  await expect(note.getByRole("button", { name: "Nothing to move to tasks" })).toBeVisible();
  await note.getByRole("button", { name: "Close meeting" }).click();
  await expect(note.getByText("Meeting closed.")).toBeVisible();

  await note.getByRole("button", { name: "Back to Today" }).click();
  await expect(
    page.getByRole("region", { name: "Tasks" }).getByRole("checkbox", { name: line }),
  ).toBeVisible();
  await expect(agenda.getByRole("button", { name: `Reopen ${title}` })).toBeVisible();
  // Opened again, the same note: never a second one.
  await agenda.getByRole("button", { name: `Notes for ${title}` }).click();
  await expect(note.getByRole("textbox", { name: "Content" })).toHaveValue(new RegExp(line));
});

test("a categorizer's proposal is reviewed in the center and only what stays ticked is applied", async ({
  page,
}) => {
  const item = (id: string, folder: string | null, reason: string) => ({
    id,
    op: folder ? "move" : "trash",
    folder,
    reason,
    from: "Example <e@example.test>",
    subject: `e2e ${id}`,
    result: null,
  });
  const proposal = {
    id: 9001,
    account: "personal",
    createdAt: new Date().toISOString(),
    status: "pending",
    items: [item("t1", "Invoices", "You file their invoices"), item("t2", null, "Spam")],
  };
  const applied: unknown[] = [];
  await page.route(/\/api\/mail\/personal\/proposal$/, (route) =>
    route.fulfill({ json: { proposal: applied.length ? null : proposal } }),
  );
  // Mocked: the real route would open a dialog on the Mac.
  await page.route(/\/api\/mail\/proposals\/9001\/apply$/, async (route) => {
    applied.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        proposal: {
          ...proposal,
          status: "applied",
          items: [
            { ...proposal.items[0], result: "ok" },
            { ...proposal.items[1], result: "skipped" },
          ],
        },
      },
    });
  });
  await page.goto("/");
  // The column's footer sits in its aside, under the inbox's own section.
  const personal = page.getByRole("complementary", { name: "Personal" });
  await personal.getByRole("button", { name: "Review proposal · 2" }).click();
  const center = page.getByRole("region", { name: "Center" });
  await expect(center.getByRole("heading", { level: 1, name: "Sort Personal" })).toBeVisible();
  await expect(center.getByText("You file their invoices")).toBeVisible();
  await center.getByRole("checkbox", { name: /e2e t2/ }).uncheck();
  await expect(center.getByRole("checkbox", { name: "All in Trash" })).not.toBeChecked();
  await center.getByRole("button", { name: "Apply 1" }).click();
  await expect(center.getByRole("status")).toHaveText("Applied: 1 sorted · 1 not marked.");
  expect(applied).toEqual([{ keep: ["t1"] }]);
  await page.keyboard.press("Escape");
  await expect(center.getByRole("region", { name: "Today" })).toBeVisible();
  await expect(personal.getByRole("button", { name: /Review proposal/ })).toHaveCount(0);
});

for (const width of [1024, 1280, 1600]) {
  test(`Home at ${width} clips nothing`, async ({ browser }) => {
    const context = await browser.newContext({
      colorScheme: "dark",
      viewport: { width, height: 800 },
    });
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("region", { name: "Today" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await noClippedControls(page);
    await page.screenshot({ path: `${EVIDENCE}/home-${width}-dark.png` });
    await context.close();
  });
}
