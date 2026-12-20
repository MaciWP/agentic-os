import { expect, type Page, type Route, test } from "@playwright/test";
import { noClippedControls, noClippedText, origin } from "./helpers.ts";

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

test("Home shows the day and both inboxes, and opens “Ticket by ticket” in the center", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  for (const name of ["Today", "Agenda", "Tasks", "My tickets", "Work", "Personal"])
    await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
  // The day by the clock leaves room for the tasks: adding one needs no scroll at 1280x800.
  await expect(page.getByRole("textbox", { name: "New task" })).toBeInViewport();

  const center = page.getByRole("region", { name: "Center" });
  await page.getByRole("button", { name: "Ticket by ticket" }).click();
  await expect(center.getByRole("heading", { level: 1, name: "Ticket by ticket" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(center.getByRole("region", { name: "Today" })).toBeVisible();
});

// A synthetic day (rule 9): four meetings and a few tasks, so the fit is measured on a known
// day, not on what earlier runs left in the isolated database.
const at = ([h, m]: readonly [number, number]) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};
const EVENTS = (
  [
    ["e2e-fit-1", "Daily", [9, 30], [10, 0]],
    ["e2e-fit-2", "Design review", [11, 0], [12, 30]],
    ["e2e-fit-3", "Planning", [14, 0], [15, 0]],
    ["e2e-fit-4", "One to one", [16, 30], [17, 0]],
  ] as const
).map(([id, title, from, to]) => ({
  source: "outlook",
  id,
  occurrence: at(from),
  title,
  start: at(from),
  end: at(to),
  allDay: false,
  location: null,
  meet: null,
  link: null,
  attendees: [],
}));
const TASKS = Array.from({ length: 6 }, (_, i) => ({
  id: 9000 + i,
  title: `e2e fit task ${i + 1}`,
  createdAt: new Date().toISOString(),
  closedAt: null,
  dueOn: null,
  dueHm: null,
  priority: 0,
  position: i,
  about: null,
  source: null,
  sourceKey: null,
}));

// Like a calendar's day view: every hour the same height, 40 to 64px, and each meeting as tall
// as its real length (Daily 30 min, Planning 60; Daily 09:30, Design 11:00, Planning 14:00).
const expectByTheClock = async (page: Page, max = 64) => {
  // Read in one go, again until the line settles: it grows as the tasks and calendars arrive.
  const measure = () =>
    page.evaluate(() => {
      const line = document.querySelector('ol[aria-label="The day by the clock"]');
      const box = (title: string) => {
        const li = [...(line?.querySelectorAll(":scope > li") ?? [])].find((el) =>
          el.textContent?.startsWith(title),
        );
        return li?.getBoundingClientRect() ?? { y: 0, height: 0 };
      };
      const [daily, design, planning] = [box("Daily"), box("Design review"), box("Planning")];
      const hour = (design.y - daily.y) / 1.5;
      // Each top and height is rounded to a whole pixel, so a few pixels apart at most.
      const off = Math.max(
        Math.abs(planning.y - design.y - 3 * hour),
        Math.abs(planning.height - hour),
        Math.abs(daily.height - hour / 2),
      );
      return { hour, off };
    });
  await expect
    .poll(async () => (await measure()).off, { message: "hours evenly spaced" })
    .toBeLessThanOrEqual(3);
  const { hour } = await measure();
  expect(hour).toBeGreaterThanOrEqual(40 - 0.5);
  expect(hour).toBeLessThanOrEqual(max + 0.5);
};

// From lg the agenda takes the middle column of three, between the day and the mail, and the
// whole 08:00 to 20:00 fills it; the page never scrolls and "Today" is as tall as its tasks.
for (const [width, height] of [
  [1280, 800],
  [1920, 1080],
  [2560, 1440],
  [5120, 2160],
] as const)
  test(`Home at ${width}x${height} puts the agenda in the middle of three columns`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.route(/\/api\/mac\/outlook\/agenda$/, (r) =>
      r.fulfill({ json: { events: EVENTS } }),
    );
    await page.route(/\/api\/google\/agenda$/, (r) => r.fulfill({ json: { events: [] } }));
    // What earlier runs left at 16:00 would be listed under the line.
    await page.route(/\/api\/objectives\/tasks(\?|$)/, (r) =>
      r.fulfill({ json: { tasks: TASKS } }),
    );
    await page.route(/\/api\/meetings\/sync$/, (r) => r.fulfill({ json: { meetings: [] } }));
    await page.route(/\/api\/meetings\/open(\?|$)/, (r) => r.fulfill({ json: { meetings: [] } }));
    await page.goto("/");
    const column = page.getByRole("region", { name: "Agenda column" });
    const agenda = column.getByRole("region", { name: "Agenda" });
    for (const e of EVENTS)
      await expect(agenda.getByText(e.title, { exact: true })).toBeInViewport({ ratio: 1 });
    // One agenda only: the day's column keeps its tasks without a second one.
    await expect(page.getByRole("region", { name: "Agenda", exact: true })).toHaveCount(1);
    const x = async (name: string) =>
      (await page.getByRole("region", { name, exact: true }).boundingBox())?.x ?? 0;
    expect(await x("Center")).toBeLessThan(await x("Agenda column"));
    const work = await page.getByRole("complementary", { name: "Work" }).boundingBox();
    expect(await x("Agenda column")).toBeLessThan(work?.x ?? 0);
    const below = await page.evaluate(
      () =>
        (document.querySelector('section[aria-label="Agenda"]')?.getBoundingClientRect().bottom ??
          Number.POSITIVE_INFINITY) - window.innerHeight,
    );
    expect(below).toBeLessThanOrEqual(0);
    await expect(page.getByRole("textbox", { name: "New task" })).toBeInViewport();
    const gaps = await page.evaluate(() => {
      const today = document.querySelector('section[aria-label="Today"]')?.getBoundingClientRect();
      const input = document.querySelector('input[aria-label="New task"]')?.getBoundingClientRect();
      return {
        page: document.documentElement.scrollHeight - window.innerHeight,
        // Under the input, only the section's own padding.
        underTasks: (today?.bottom ?? 0) - (input?.bottom ?? 0),
      };
    });
    expect(gaps.page).toBeLessThanOrEqual(0);
    expect(gaps.underTasks).toBeLessThanOrEqual(40);
    // Alone in its column, the day fills it: the hours grow past 64px, no band under 20:00.
    await expectByTheClock(page, Number.POSITIVE_INFINITY);
    const day = await page.getByRole("list", { name: "The day by the clock" }).boundingBox();
    const col = await column.boundingBox();
    expect((col?.y ?? 0) + (col?.height ?? 0) - ((day?.y ?? 0) + (day?.height ?? 0))).toBeLessThan(
      40,
    );
    await page.screenshot({ path: `${EVIDENCE}/three-columns-${width}x${height}.png` });
  });

// A block is the meeting and nothing more, as in Outlook: a click or Enter opens its note, whose
// head carries the time, the calendar, Join and Close.
test("a meeting's block opens its note, where Join and Close live", async ({ page }) => {
  const now = Date.now();
  const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const minute = new Date().getHours() * 60 + new Date().getMinutes();
  test.skip(minute < 15 || minute > 23 * 60, "the live meeting must sit inside today");
  const event = {
    source: "outlook",
    id: "e2e-block-1",
    occurrence: iso(-10),
    title: "Live review",
    start: iso(-10),
    end: iso(50),
    allDay: false,
    location: null,
    meet: "https://meet.example.test/x",
    link: null,
    attendees: [],
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route(/\/api\/mac\/outlook\/agenda$/, (r) => r.fulfill({ json: { events: [event] } }));
  await page.route(/\/api\/google\/agenda$/, (r) => r.fulfill({ json: { events: [] } }));
  const saved = {
    id: 990_000,
    source: "outlook",
    eventKey: event.id,
    occurrence: event.occurrence,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: false,
    noteId: "notes:e2e-block.md",
    closedAt: null,
  };
  await page.route(/\/api\/meetings\/sync$/, (r) => r.fulfill({ json: { meetings: [saved] } }));
  await page.route(/\/api\/meetings\/990000\/note$/, (r) =>
    r.fulfill({ json: { meeting: saved, noteId: saved.noteId } }),
  );
  await page.route(/\/api\/memory\/doc\?/, (r) =>
    r.fulfill({ json: { doc: { id: "notes:e2e-block.md", body: "- [ ] one\n" } } }),
  );
  await page.route(/\/api\/objectives\/tasks\/source\?/, (r) => r.fulfill({ json: { tasks: [] } }));
  await page.route(/\/api\/meetings\/open(\?|$)/, (r) => r.fulfill({ json: { meetings: [] } }));
  await page.goto("/");
  const line = page.getByRole("list", { name: "The day by the clock" });
  const block = line.getByRole("button", { name: /^Live review, .+, Outlook, now$/ });
  // No action of its own inside the block.
  await expect(line.getByRole("link")).toHaveCount(0);
  await expect(
    line.getByRole("listitem").filter({ hasText: "Live review" }).getByRole("button"),
  ).toHaveCount(1);

  await block.focus();
  await page.keyboard.press("Enter");
  const note = page.getByRole("article", { name: "Note for Live review" });
  await expect(note.getByRole("link", { name: "Join" })).toHaveAttribute(
    "href",
    "https://meet.example.test/x",
  );
  await expect(note.getByRole("button", { name: "Close meeting" })).toBeVisible();
  await note.getByRole("button", { name: "Back to Today" }).click();
  await block.click();
  await expect(note).toBeVisible();
});

test("“Close the day” writes the time in today's journal and “Since” counts from it", async ({
  page,
}) => {
  await page.goto("/");
  const since = page.getByRole("region", { name: "Since the day was closed" });
  await expect(since.getByRole("heading", { level: 2, name: /^Since / })).toBeVisible();
  await page.getByRole("button", { name: "Close the day" }).click();
  await expect(page.getByRole("button", { name: "Close the day" })).toBeEnabled();

  // The isolated server writes English: today's note is "Journal YYYY-MM-DD".
  const day = await page.evaluate(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  const res = await page.request.get(
    `/api/memory/doc?id=${encodeURIComponent(`notes:Journal ${day}.md`)}`,
  );
  expect(res.ok(), await res.text()).toBe(true);
  const { doc } = (await res.json()) as { doc: { body: string } };
  const last = doc.body
    .trim()
    .split("\n")
    .filter((l) => l.endsWith(" Day closed"))
    .at(-1);
  expect(last).toBeDefined();
  const time = (last ?? "").replace(/^- /, "").replace(/ Day closed$/, "");
  await expect(since.getByRole("heading", { level: 2, name: `Since ${time}` })).toBeVisible();
  await expect(since.getByText("No close recorded")).toHaveCount(0);
});

// The day's summary in a short bar ends in "…", never cut mid-word under "Close the day".
test("the day's summary ends in an ellipsis when the bar is short", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  const summary = page.getByRole("region", { name: "Summary of the day" });
  await expect(summary).toBeVisible();
  await summary.evaluate((el) => {
    (el as HTMLElement).style.maxWidth = "160px";
  });
  await noClippedText(summary);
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
  // "Today" settles once "Since" has read the close (the cards under it last): drag then, so the
  // drop lands where it was aimed.
  await expect(row).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: /^Since [^…]/ })).toBeVisible();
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
  const today = page.getByRole("region", { name: "Agenda" });
  await expect(
    today.getByText("Outlook: AgenticMac needs permission in Privacy and Security"),
  ).toBeVisible();
  await today.getByRole("button", { name: "Give permission" }).click();
  await expect(
    today.getByText("Settings opened: tick AgenticMac in Calendars and come back here."),
  ).toBeVisible();
  expect(asked).toBe(1);
});

test("a meeting of yesterday never closed is carried over until it is closed", async ({ page }) => {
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
  const open = page.getByRole("region", { name: "Carried over" });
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
  // Only this run's meeting on the line: the ones earlier runs recorded at 09:00 would crowd
  // it out of the lanes.
  await page.route(/\/api\/meetings\/sync$/, async (r) => {
    const body = (await (await r.fetch()).json()) as { meetings: { title: string }[] };
    await r.fulfill({ json: { meetings: body.meetings.filter((m) => m.title === title) } });
  });
  await page.goto("/");
  const agenda = page.getByRole("region", { name: "Agenda" });
  const block = (closed: string) =>
    agenda.getByRole("button", { name: new RegExp(`^${title}, .+, Outlook(, now)?${closed}$`) });
  await block("").click();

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
  await expect(block(", closed")).toBeVisible();
  // Opened again, the same note: never a second one.
  await block(", closed").click();
  await expect(note.getByRole("textbox", { name: "Content" })).toHaveValue(new RegExp(line));
});

// Both ways to apply: the footer's "Apply all" sends every ticked mail; a group's own
// "Apply N" sends only that group, as `partial`, so the rest of the proposal keeps waiting.
for (const [via, button, sent] of [
  ["the footer", "Apply all 1", { keep: ["t1"] }],
  ["its group", "Apply 1", { keep: ["t1"], partial: true }],
] as const) {
  test(`a categorizer's proposal is reviewed in the center and only what stays ticked is applied, from ${via}`, async ({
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
    await center.getByRole("button", { name: button, exact: true }).click();
    await expect(center.getByRole("status")).toHaveText("Applied: 1 sorted · 1 not marked.");
    expect(applied).toEqual([sent]);
    await page.keyboard.press("Escape");
    await expect(center.getByRole("region", { name: "Today" })).toBeVisible();
    await expect(personal.getByRole("button", { name: /Review proposal/ })).toHaveCount(0);
  });
}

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
