import { expect, test } from "@playwright/test";
import { terminal } from "../web/features/terminals/test-fixtures.ts";
import { origin, removeTerminals, resetWorkspace, waitReady } from "./helpers.ts";
import { REPO_ONE } from "./repos.ts";

// The rituals and the objective chip on the real server: a shell's "⋯" Rituals menu reads and
// edits the seeded "Mine rituals" and refuses to send it with its reason; a free agent (stubbed)
// takes it from a round pill; a goal is created, set and closed from the tile's chip. Home's goal lane reads a stubbed agent, since an idle
// shell is not in Home. Only one shell at the first throwaway repo is launched and removed again.
const EVIDENCE = "data/evidence/work-bar";
const headers = { origin, "content-type": "application/json" };

test.describe("rituals", () => {
  const ids: string[] = [];

  test.beforeAll(async ({ request }) => {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: REPO_ONE },
    });
    expect(res.ok(), await res.text()).toBe(true);
    ids.push(((await res.json()) as { terminal: { id: string } }).terminal.id);
  });

  test.afterAll(async ({ request }) => {
    await removeTerminals(request, ids);
  });

  test("a shell's Rituals menu reads and edits each ritual and says why it cannot send; the chip sets and closes a goal", async ({
    page,
    request,
  }) => {
    await resetWorkspace(request);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/terminals?ids=${ids.join(",")}`);
    const tile = page.locator("section[aria-label^='Shell in ']").first();
    await waitReady(tile);
    // No pills on a shell, only the round "⋯" that holds every ritual.
    await expect(tile.getByRole("group", { name: "Reply with a ritual" })).toHaveCount(0);
    const brought: unknown[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/bring")) brought.push(r.postDataJSON());
    });
    const menu = tile.getByRole("button", { name: "Rituals" });
    await menu.click();
    await expect(
      page.getByText("Not now: only a Claude or Codex agent takes a prompt"),
    ).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Mine rituals" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(page.getByRole("menuitem", { name: "New ritual" })).toHaveAttribute(
      "href",
      "/docs",
    );
    await page.getByRole("menuitem", { name: "Edit a ritual" }).click();
    await page.getByRole("menuitem", { name: "Mine rituals" }).last().click();
    const editor = page.getByRole("dialog", { name: "Ritual “Mine rituals”" });
    const text = editor.getByRole("textbox", { name: "What is sent to the agent" });
    await expect(text).toHaveValue(/mine-rituals\.ts/);
    await expect(editor.getByRole("button", { name: "Save" })).toBeDisabled();
    await editor.getByRole("textbox", { name: "Button name" }).fill("Mine now");
    await editor.getByRole("button", { name: "{{branch}}" }).click();
    await expect(text).toHaveValue(/\{\{branch\}\}$/);
    await page.screenshot({ path: `${EVIDENCE}/ritual-editor-1280.png` });
    await editor.getByRole("button", { name: "Save" }).click();
    await expect(editor).toBeHidden();
    // Undone the same way, so the throwaway server keeps its seeded prompt.
    await menu.click();
    await page.getByRole("menuitem", { name: "Edit a ritual" }).click();
    await page.getByRole("menuitem", { name: "Mine now" }).last().click();
    const again = page.getByRole("dialog", { name: "Ritual “Mine now”" });
    await again.getByRole("textbox", { name: "Button name" }).fill("");
    const undo = again.getByRole("textbox", { name: "What is sent to the agent" });
    await undo.fill((await undo.inputValue()).replace(/\{\{branch\}\}$/, ""));
    await again.getByRole("button", { name: "Save" }).click();
    await expect(again).toBeHidden();
    expect(brought).toEqual([]);

    const title = `e2e goal ${Date.now()}`;
    await tile.getByRole("button", { name: "Goal: No goal" }).click();
    const field = page.getByRole("textbox", { name: "New goal" });
    await field.fill(title);
    await field.press("Enter");
    const chip = tile.getByRole("button", { name: `Goal: ${title}` });
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(page.getByRole("button", { name: `Close goal ${title}` })).toBeVisible();
    await page.screenshot({ path: `${EVIDENCE}/chip-1280.png`, animations: "disabled" });
    await page.getByRole("button", { name: `Close goal ${title}` }).click();
    // Closed, it leaves the list; the terminal keeps it until it is set to something else.
    await chip.click();
    await expect(page.getByRole("button", { name: `Close goal ${title}` })).toHaveCount(0);
    await page.getByRole("button", { name: "The launch goal" }).click();
    await expect(tile.getByRole("button", { name: "Goal: No goal" })).toBeVisible();
  });

  test("a free agent's turn offers rituals as round pills; one click brings that ritual", async ({
    page,
    request,
  }) => {
    await resetWorkspace(request);
    // The shell is read as a Claude that finished its turn, so its tile offers the pills.
    await page.route("**/api/terminals", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { terminals: Record<string, unknown>[] };
      for (const t of body.terminals) {
        t.harness = "claude";
        t.agent = { sessionId: `s-${t.id}`, state: "needs_you" };
      }
      return route.fulfill({ response: res, json: body });
    });
    const brought: unknown[] = [];
    await page.route(/\/api\/terminals\/[^/]+\/bring$/, (route) => {
      brought.push(route.request().postDataJSON());
      return route.fulfill({ json: {} });
    });
    // A Claude tile opens on its conversation, where the pills do not show: these tiles were
    // left on the terminal (`aos.terminal-view:<id>`, a text value, mobile.tsx).
    await page.addInitScript((list: string[]) => {
      for (const id of list) localStorage.setItem(`aos.terminal-view:${id}`, "terminal");
    }, ids);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/terminals?ids=${ids.join(",")}`);
    const tile = page.locator(`[data-terminal-id="${ids[0]}"]`);
    const pills = tile.getByRole("group", { name: "Reply with a ritual" });
    await pills.getByRole("button", { name: "Mine rituals" }).click();
    await expect(tile.getByRole("status").filter({ hasText: "“Mine rituals” sent" })).toBeVisible();
    expect(brought).toHaveLength(1);
    expect(brought[0]).toMatchObject({ prompt: expect.any(String) });
    await page.screenshot({ path: `${EVIDENCE}/turn-pills-1280.png` });
  });

  test("Home shows a goal as a lane with its agents and a link to its cost", async ({ page }) => {
    const goal = { kind: "goal" as const, id: 999, title: "Host refactor", closedAt: null };
    await page.route(
      (url) => url.pathname === "/api/terminals",
      (route) =>
        route.fulfill({
          json: {
            terminals: [
              terminal({
                id: "stub-agent",
                harness: "claude",
                ticket: null,
                objective: goal,
                agent: { sessionId: "s", state: "needs_you" },
              }),
            ],
          },
        }),
    );
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    // Goal lanes live in "Ticket by ticket", opened from "My tickets" into the center.
    const center = page.getByRole("region", { name: "Center" });
    await page.getByRole("button", { name: "Ticket by ticket" }).click();
    const lane = center.getByRole("listitem").filter({ hasText: "Host refactor" });
    await expect(lane.getByText("Goal", { exact: true })).toBeVisible();
    await expect(lane.getByRole("link", { name: "Usage" })).toHaveAttribute(
      "href",
      /\/usage\?ticket=goal%3A999/,
    );
    await page.screenshot({ path: `${EVIDENCE}/home-goal-1280.png` });
  });
});
