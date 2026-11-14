import { expect, test } from "@playwright/test";
import { terminal } from "../web/features/terminals/test-fixtures.ts";
import { origin, removeTerminals, resetWorkspace, waitReady } from "./helpers.ts";

// The work bar and the objective chip on the real server: the seeded "Mine rituals" button
// dragged onto a shell is refused with its reason and nothing is sent; a goal is created, set
// and closed from the tile's chip. Home's goal lane reads a stubbed agent, since an idle
// shell is not in Home. Only one shell at repo:contract is launched and removed again.
const EVIDENCE = "data/evidence/work-bar";
const headers = { origin, "content-type": "application/json" };

test.describe("work bar", () => {
  const ids: string[] = [];

  test.beforeAll(async ({ request }) => {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: "repo:contract" },
    });
    expect(res.ok(), await res.text()).toBe(true);
    ids.push(((await res.json()) as { terminal: { id: string } }).terminal.id);
  });

  test.afterAll(async ({ request }) => {
    await removeTerminals(request, ids);
  });

  test("a bar button dropped on a shell says why it is refused; the chip sets and closes a goal", async ({
    page,
    request,
  }) => {
    await resetWorkspace(request);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/terminals?ids=${ids.join(",")}`);
    const tile = page.locator("section[aria-label^='Shell in ']").first();
    await waitReady(tile);

    const bar = page.getByRole("list", { name: "Work bar" });
    const button = bar.getByRole("listitem").filter({ hasText: "Mine rituals" });
    await expect(button).toBeVisible();
    // A double click opens what the ritual sends, to read and edit it before dragging it.
    await button.getByRole("button").dblclick();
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
    const renamed = bar.getByRole("listitem").filter({ hasText: "Mine now" });
    await expect(renamed).toBeVisible();
    // Undone the same way, so the throwaway server keeps its seeded prompt.
    await renamed.getByRole("button").dblclick();
    const again = page.getByRole("dialog", { name: "Ritual “Mine now”" });
    await again.getByRole("textbox", { name: "Button name" }).fill("");
    const undo = again.getByRole("textbox", { name: "What is sent to the agent" });
    await undo.fill((await undo.inputValue()).replace(/\{\{branch\}\}$/, ""));
    await again.getByRole("button", { name: "Save" }).click();
    await expect(button).toBeVisible();
    const brought: unknown[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/bring")) brought.push(r.postDataJSON());
    });
    await button.dragTo(tile);
    await expect(page.getByRole("status", { name: /^Could not bring/ })).toHaveAttribute(
      "title",
      /Could not bring “Mine rituals” to .*: only a Claude or Codex agent receives buttons\./,
    );
    expect(brought).toEqual([]);
    await page.screenshot({ path: `${EVIDENCE}/bar-refused-1280.png` });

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
