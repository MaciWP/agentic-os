import { expect, type Page, test } from "@playwright/test";
import { currentDeck, origin, removeTerminals, shoot } from "./helpers.ts";
import { REPO_ONE } from "./repos.ts";

// The agent monitor: a shell that prints for 8 s shows working, then idle; a hidden page
// reads no snapshot; the row's actions reach the grid, the workspace and the terminal. One
// shell at the first throwaway repo, found by its id, so the grid suite's shells there never match.
const EVIDENCE = "data/evidence/w7";
const headers = { origin, "content-type": "application/json" };

// Hidden or shown as the browser would say it; TanStack listens on the window.
const setVisible = (page: Page, visible: boolean) =>
  page.evaluate((v) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (v ? "visible" : "hidden"),
    });
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  }, visible);

test.describe("agent monitor", () => {
  test.describe.configure({ mode: "serial" });
  let id = "";
  // A card's links add its own id last, after the ids already in the grid.
  // Its table row (by state) or its lane (lanes).
  const row = (page: Page) =>
    page.locator(":is(li, tr)", { has: page.locator(`a[href*="${id}&node="]`) });
  // A folded group of the board, opened by a click on its summary when it is closed.
  const fold = (page: Page, name: string) => page.locator(`details[aria-label="${name}"]`);
  const open = async (page: Page, name: string) => {
    if ((await fold(page, name).getAttribute("open")) === null)
      await fold(page, name).locator("summary").click();
  };

  test.beforeAll(async ({ request }) => {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: REPO_ONE },
    });
    expect(res.ok()).toBe(true);
    id = ((await res.json()) as { terminal: { id: string } }).terminal.id;
  });

  test.afterAll(async ({ request }) => {
    const { terminals } = (await (await request.get("/api/terminals")).json()) as {
      terminals: { id: string }[];
    };
    if (!terminals.some((t) => t.id === id)) return;
    await removeTerminals(request, [id]);
  });

  test("a shell printing for 8 s shows working, then idle, with its usage and last line", async ({
    page,
    request,
  }) => {
    // Under load each `sleep` fork can take a second, so the 8 s loop may take far longer.
    test.setTimeout(120_000);
    await page.goto("/agents");
    await expect(page.getByRole("heading", { name: "Agents" })).toBeVisible();
    // A login shell can take seconds to start under load, and it may drop keys typed before
    // its prompt; the row says "idle" from the start, so wait for the prompt itself. A shell at
    // its prompt asks nothing of the user: idle, never "waiting on you".
    await expect
      .poll(
        async () =>
          (
            (await (await request.get(`/api/terminals/${id}/text`)).json()) as { text: string }
          ).text.trim().length,
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);
    await expect(row(page)).toContainText("idle", { timeout: 10_000 });
    await expect(row(page)).toContainText("% CPU");

    const sent = await request.post(`/api/terminals/${id}/send`, {
      headers,
      data: { text: "for i in $(seq 40); do echo tick$i; sleep 0.2; done", enter: true },
    });
    expect(sent.ok()).toBe(true);
    await expect(row(page)).toContainText("working", { timeout: 10_000 });
    await expect(row(page)).toContainText(/tick\d+/, { timeout: 10_000 });
    await expect(page.getByText(/^[1-9]\d* working · /)).toBeVisible();
    await shoot(page, EVIDENCE, "working");
    // The loop has ended; from here the row must settle within the window plus the dwell.
    await expect
      .poll(
        async () =>
          (
            (await (await request.get(`/api/terminals/${id}/text`)).json()) as { text: string }
          ).text.includes("tick40"),
        { timeout: 60_000 },
      )
      .toBe(true);
    await expect(row(page)).toContainText("idle", { timeout: 20_000 });
    // Folded under Idle, not in the table of what asks, works or waits unread.
    const link = `a[href*="${id}&node="]`;
    await expect(fold(page, "Idle, failed and no data").locator(link)).toHaveCount(1);
    await expect(
      page.getByRole("list", { name: "Asking, working and done unread" }).locator(link),
    ).toHaveCount(0);
    // The fold is closed until asked, and opens from the keyboard on its summary.
    await expect(row(page)).toBeHidden();
    await fold(page, "Idle, failed and no data").locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(fold(page, "Idle, failed and no data")).toHaveAttribute("open", "");
    await expect(row(page)).toBeVisible();
    await expect(row(page)).toContainText(/ago|now/);
  });

  test("a hidden page reads no snapshot until it shows again", async ({ page }) => {
    const reads: number[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/agents") reads.push(Date.now());
    });
    await page.goto("/agents");
    await expect.poll(() => reads.length, { timeout: 8000 }).toBeGreaterThan(1);
    await setVisible(page, false);
    const hidden = reads.length;
    // Two intervals and a half.
    await page.waitForTimeout(12_500);
    expect(reads.length).toBe(hidden);
    await setVisible(page, true);
    await expect.poll(() => reads.length, { timeout: 6000 }).toBeGreaterThan(hidden);
  });

  test("Grid and View reach the grid and its node in the Deck; Stop then Remove end it", async ({
    page,
    request,
  }) => {
    await page.goto("/agents");
    await open(page, "Idle, failed and no data");
    await expect(row(page)).toBeVisible();
    await row(page)
      .getByRole("button", { name: /^Bring to the grid / })
      .click();
    await expect.poll(async () => (await currentDeck(page))?.ids).toContain(id);
    await expect(page.locator("section[aria-label^='Shell in ']")).toHaveCount(1);

    await page.goto("/agents");
    await open(page, "Idle, failed and no data");
    await row(page)
      .getByRole("link", { name: /^View / })
      .click();
    await expect.poll(async () => (await currentDeck(page))?.ids).toContain(id);
    await expect.poll(async () => (await currentDeck(page))?.node).toBe(REPO_ONE);

    await page.goto("/agents?h=shell");
    await expect(page.getByRole("combobox", { name: "Harness" })).toHaveValue("shell");
    await shoot(page, EVIDENCE, "filtered");
    // The lanes carry the same row and keep the filter; back to the board drops `v`.
    await page.getByRole("button", { name: "Lanes" }).click();
    await expect(page).toHaveURL(/v=lanes/);
    await expect(page).toHaveURL(/h=shell/);
    await expect(page.getByRole("button", { name: "Lanes" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(row(page)).toContainText("idle");
    await shoot(page, EVIDENCE, "lanes");
    await page.getByRole("button", { name: "By state" }).click();
    await expect(page).not.toHaveURL(/v=lanes/);
    await open(page, "Idle, failed and no data");
    await expect(row(page)).toBeVisible();
    // Stop sits in the row's "More" menu.
    await row(page)
      .getByRole("button", { name: /^More actions for / })
      .click();
    await page.getByRole("menuitem", { name: /^Stop / }).click();
    // Stop asks first: the dialog offers keeping the terminal stopped or closing it for good.
    await page.getByRole("button", { name: "Stop only" }).click();
    await expect(row(page)).toContainText("closed", { timeout: 8000 });
    await expect(row(page)).not.toContainText("idle");
    await open(page, "Closed");
    await row(page)
      .getByRole("button", { name: /^Remove / })
      .click();
    await expect(row(page)).toHaveCount(0);
    const { terminals } = (await (await request.get("/api/terminals")).json()) as {
      terminals: { id: string }[];
    };
    expect(terminals.some((t) => t.id === id)).toBe(false);
  });
});

// The row's Stop, then Stop and close, takes the terminal off the server's list in one go.
test("Stop and close from a row removes the terminal for good", async ({ page, request }) => {
  const res = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: REPO_ONE },
  });
  expect(res.ok()).toBe(true);
  const id = ((await res.json()) as { terminal: { id: string } }).terminal.id;

  try {
    await page.goto("/agents");
    const row = page.locator("li, tr", { has: page.locator(`a[href*="${id}&node="]`) });
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.getByRole("button", { name: /^More actions for / }).click();
    await page.getByRole("menuitem", { name: /^Stop / }).click();
    await page.getByRole("button", { name: "Stop and close" }).click();
    // The terminal must leave the server's list for good.
    await expect
      .poll(
        async () => {
          const { terminals } = (await (await request.get("/api/terminals")).json()) as {
            terminals: { id: string }[];
          };
          return !terminals.some((t) => t.id === id);
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    await expect(row).toHaveCount(0, { timeout: 8_000 });
  } finally {
    await removeTerminals(request, [id]);
  }
});
