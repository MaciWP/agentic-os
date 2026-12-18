import { expect, type Page, test } from "@playwright/test";
import { noClippedControls } from "./helpers.ts";

// /observe on synthetic payloads only (MISSION pagina step 4): the observe routes are fulfilled
// here, so the isolated server's empty data and the real figures never enter a test. Real
// numbers are the capture script's job (.claude/plans/010-observabilidad/capture/).

const AT = "2026-12-06T12:00:00.000Z";
const SINCE = "2026-11-29T12:00:00.000Z";
const WEEKS = ["2026-11-01", "2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29"].map(
  (d) => `${d}T00:00:00.000Z`,
);

const reading = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: `Pain ${id}`,
  kind: "historical",
  at: AT,
  since: SINCE,
  value: 12,
  unit: "%",
  previous: 10,
  better: "lower",
  series: WEEKS.map((weekStart, i) => ({ weekStart, value: i === 1 ? null : i * 3 })),
  verdict: "bad",
  action: "Do the one thing this pain asks for.",
  coverage: "What the figure covers and what it misses.",
  harnesses: ["claude"],
  byProject: null,
  ...over,
});

const report = (historical: unknown[], live: unknown[] = []) => ({
  since: SINCE,
  until: AT,
  now: AT,
  cursor: { usageToUntil: { rows: 0, lastRowid: null }, telemetryToUntil: null },
  lastIngest: null,
  backfill: null,
  historical,
  live,
  costMs: [],
});

const HOUR = 3_600_000;
const START = Date.parse("2026-12-04T10:00:00.000Z");
const quota = (level: (number | null)[]) => ({
  at: AT,
  week: {
    start: new Date(START).toISOString(),
    end: new Date(START + 168 * HOUR).toISOString(),
    elapsed: level.length,
    level,
    now: level.findLast((v) => v !== null) ?? null,
    peak: null,
    noData: level.filter((v) => v === null).length,
  },
  previous: {
    start: new Date(START - 168 * HOUR).toISOString(),
    level: Array.from({ length: 168 }, (_, h) => Math.min(100, h * 0.7)),
    atSamePoint: level.length ? level.length * 0.7 : null,
    readAt: null,
  },
  before: [],
  projection: null,
  backtest: { rows: [], byDay: [] },
  fiveHour: null,
  codex: [],
  windows: { at: 95, all: { total: 0, reached: 0 }, recent: { total: 0, reached: 0 } },
  burn: [],
  lastReading: null,
});

const LONG =
  "GET /api/coordination/consultations/:consultationId/participants/:participantId/followups/:followupId/attachments";
const unusedRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    kind: i % 7 === 0 ? "control" : "route",
    id: i === 0 ? LONG : `GET /api/feature-${i}/items/:id`,
    group: i === 0 ? "coordination-consultations-participants" : `feature-${i}`,
    uses: i < n / 2 ? 0 : i,
    enteredAt: "2026-10-01T00:00:00.000Z",
    tooEarly: i === n - 1,
    dueAt: i === n - 1 ? "2026-12-20T00:00:00.000Z" : null,
  }));

async function serve(
  page: Page,
  bodies: { pains?: unknown; quota?: unknown; unused?: unknown },
  status = 200,
) {
  const reply = (body: unknown) =>
    status === 200
      ? { json: body }
      : { status, json: { error: "internal", detail: "the observability read failed" } };
  await page.route("**/api/observe/pains*", (r) => r.fulfill(reply(bodies.pains)));
  await page.route("**/api/observe/quota*", (r) => r.fulfill(reply(bodies.quota)));
  await page.route("**/api/observe/unused*", (r) => r.fulfill(reply(bodies.unused)));
}

test("a confirmed pain shows its figure; an unconfirmed one is named without it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await serve(page, {
    pains: report(
      [
        reading("C1", {
          title:
            "Event-loop stalls while the usage ingest runs over weeks of transcripts on a loaded Mac",
          value: 14.8,
        }),
        reading("A2c", { value: 77.7 }),
        reading("C5b", {
          value: null,
          previous: null,
          notComparable:
            "counting since 2026-12-06T12:31:00.000Z; first figure due 2026-12-20T12:34Z",
        }),
      ],
      [reading("A5", { kind: "live", since: null, unit: "count", value: 197, series: [] })],
    ),
    quota: quota([0, 2, null, 5, 9, 12]),
    unused: { at: AT, rows: unusedRows(1000) },
  });
  await page.goto("/observe");

  const c1 = page.getByRole("listitem").filter({ hasText: "C1 Event-loop stalls" });
  await expect(c1.getByText("14.8 %", { exact: true })).toBeVisible();
  await expect(c1.getByText("+4.8 points against the window before")).toBeVisible();
  await expect(c1.getByRole("img", { name: /By week: Nov 1: 0 %, Nov 8: no data/ })).toBeVisible();
  await expect(page.getByText("Waiting for a second route, so no figure yet:")).toContainText(
    "A2c Pain A2c",
  );
  await expect(page.getByText("77.7 %")).toHaveCount(0);
  await expect(
    // Chromium and Bun join a date and a time differently ("Dec 6, 12:31" / "Dec 6 at 12:31").
    page.getByText(
      /counting since Dec 6(,| at) 12:31 UTC; first figure due Dec 20(,| at) 12:34 UTC/,
    ),
  ).toBeVisible();
  await expect(page.getByText("No weekly history: read live")).toBeVisible();

  // The week's chart is the /usage General block itself, on the isolated server's own data.
  await expect(page.getByRole("heading", { name: "Quota week" })).toBeVisible();

  // 1,000 rows: eight first, the rest unfolded in place, the long name wrapped, not clipped.
  const table = page.getByRole("table", { name: "Routes and controls by use" });
  await expect(table.getByRole("row")).toHaveCount(9);
  await page.getByRole("button", { name: "See all (1000)" }).click();
  await expect(table.getByRole("row")).toHaveCount(1001);
  await expect(table.getByText(LONG)).toBeVisible();
  await expect(table.getByText("too early, due Dec 20")).toBeVisible();
  await noClippedControls(page);
});

test("an unconfirmed quota projection keeps A1's verdict and action back (L23)", async ({
  page,
}) => {
  const level = [0, 2, null, 5, 9, 12];
  const mid = Array.from({ length: 168 - level.length }, (_, i) => 12 + i * 2);
  await serve(page, {
    pains: report([reading("A1", { action: "Hold new crews until the reset." })]),
    quota: {
      ...quota(level),
      projection: {
        method: "profile",
        mid,
        low: mid.map((v) => Math.min(100, v) * 0.9),
        high: mid.map((v) => Math.min(100, v) * 1.1),
        crossing: { mid: new Date(START + 132 * HOUR).toISOString(), early: null, late: null },
        error: null,
      },
    },
    unused: { at: AT, rows: [] },
  });
  await page.goto("/observe");
  await expect(page.getByText(/Quota projection not scored by a second route yet/)).toBeVisible();
  await expect(page.getByText("Hold new crews until the reset.")).toHaveCount(0);
});

test("empty payloads say there is nothing, never a zero", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await serve(page, {
    pains: report([]),
    quota: quota([]),
    unused: { at: AT, rows: [] },
  });
  await page.goto("/observe");
  const now = page.getByRole("region", { name: "Quota now" });
  await expect(now.getByText("No reading", { exact: true })).toHaveCount(3);
  await expect(now.getByText("No open window")).toBeVisible();
  await expect(page.getByText("No route or control in the inventory.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your work" })).toHaveCount(0);
  await noClippedControls(page);
});

test("a failed read is an error in its own section; the others still show", async ({ page }) => {
  await serve(page, {}, 500);
  await page.goto("/observe");
  await expect(page.getByRole("alert")).toHaveCount(3);
  await expect(page.getByRole("heading", { name: "Weekly quota" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "What is left over" })).toBeVisible();
});

test("opening pages and the palette sends their control ids, one batch", async ({ page }) => {
  await serve(page, { pains: report([]), quota: quota([]), unused: { at: AT, rows: [] } });
  const batch = page.waitForRequest(
    (r) => r.url().endsWith("/api/observe/ui") && r.method() === "POST",
    { timeout: 15_000 },
  );
  await page.goto("/observe");
  await page.getByRole("navigation").getByRole("link", { name: "Health" }).click();
  await expect(page).toHaveURL(/\/health$/);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  const body = (await batch).postDataJSON() as { ids: string[] };
  expect(body.ids).toEqual(["page.observe", "page.health", "palette.open"]);
});
