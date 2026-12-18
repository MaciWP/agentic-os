import { expect, test } from "@playwright/test";
import { origin, removeTerminals, resetWorkspace } from "./helpers.ts";

// The working signal (12-07): a working agent shows the spinner alone in its tile's header, in the
// terminal view and in the read view, with no visible word; the conversation's last line starts
// with the spinner, then the elapsed time, which never truncates, then the tool, which does.
// A real shell; the agent, its tool and its conversation are fixtures. Runs under e2e:isolated.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
const TOOL = `Bash npm run test -- --reporter=verbose ${"packages/very/long/path/".repeat(6)}`;

test.beforeAll(async ({ request }) => {
  const res = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  expect(res.ok()).toBe(true);
  ids.push((await res.json()).terminal.id);
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});

test("a working agent: the spinner alone in the header in both views; the last line puts the time before the tool", async ({
  page,
  request,
}) => {
  const [id] = ids as [string];
  await resetWorkspace(request);
  // His last words 75 s ago: the line counts from them.
  const since = new Date(Date.now() - 75_000).toISOString();
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    for (const t of body.terminals)
      if (t.id === id) {
        t.harness = "claude";
        t.agent = { sessionId: `s-${id}`, state: "working", tool: TOOL };
      }
    await route.fulfill({ response, json: body });
  });
  await page.route(/\/api\/agents\/[^/]+\/conversation(\?.*)?$/, (route) =>
    route.fulfill({ json: { messages: [{ role: "user", text: "Run the tests.", at: since }] } }),
  );
  // A tool longer than any tile, on a 900 px page.
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(`/terminals?ids=${id}`);
  const tile = page.locator(`section[data-terminal-id="${id}"]`);
  const working = tile.locator("[data-phase=working]");
  const header = working.locator("xpath=..");
  const toRead = tile.getByRole("button", { name: "Read the conversation" });
  const toTerminal = tile.getByRole("button", { name: "Show the terminal" });
  await expect(toRead.or(toTerminal)).toBeVisible();
  if (await toRead.isVisible()) await toRead.click();

  // Read view: the spinner, its title, and no visible word ("Claude, working" is sr-only).
  await expect(toTerminal).toBeVisible();
  await expect(working).toBeVisible();
  await expect(working).toHaveAttribute("title", "Working");
  // In the agent's hue, set inline (agentTone).
  await expect(working).toHaveAttribute("style", /color/);
  // Case-sensitive: innerText would count the sr-only state too, which is clipped, not hidden.
  await expect(header).not.toContainText("Working");

  const line = tile.locator("[data-working-line]");
  const time = line.locator(".tabular-nums");
  const tool = line.locator(".font-mono");
  await expect(line).not.toContainText("Working");
  await expect(time).toHaveText(/^1:\d\d/);
  await expect(tool).toHaveText(TOOL);
  const box = async (el: typeof time) => (await el.boundingBox()) ?? { x: Number.NaN };
  const spin = line.locator("[data-spin]");
  expect((await box(spin)).x).toBeLessThan((await box(time)).x);
  expect((await box(time)).x).toBeLessThan((await box(tool)).x);
  // The tool gives way; the time never does.
  expect(await time.evaluate((el) => getComputedStyle(el).flexShrink)).toBe("0");
  expect(await time.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await tool.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

  // Terminal view: the same spinner in the same place.
  await toTerminal.click();
  await expect(toRead).toBeVisible();
  await expect(working).toBeVisible();
  await expect(header).not.toContainText("Working");

  // A separate window has no tile around it: the line's spinner still takes the agent's hue,
  // the same computed colour as the header's.
  await page.goto(`/terminal/${id}`);
  const solo = page.locator("[data-phase=working]");
  const soloRead = page.getByRole("button", { name: "Read the conversation" });
  const soloTerminal = page.getByRole("button", { name: "Show the terminal" });
  await expect(soloRead.or(soloTerminal)).toBeVisible();
  if (await soloRead.isVisible()) await soloRead.click();
  const soloLine = page.locator("[data-working-line] [data-spin]");
  await expect(soloLine).toBeVisible();
  await expect(solo).toBeVisible();
  const colour = (el: typeof solo) => el.evaluate((n) => getComputedStyle(n).color);
  expect(await colour(soloLine)).toBe(await colour(solo.locator("[data-spin]")));
});
