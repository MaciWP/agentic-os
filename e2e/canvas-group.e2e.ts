import { expect, type Page, test } from "@playwright/test";
import { origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// Several cards at once on the Canvas: a lasso with Shift or S picks them, the count is heard,
// a prompt goes only to the free agents after a question in the page that names who is skipped,
// numbered groups come back after a reload and N twice brings one into sight, and agents with
// the same ask are answered together with the ask card's keys, the menu in sight. Real shells shown as agents; nothing reaches a program
// (the sends are fixtures). Runs under e2e:isolated.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
let brought: { id: string; body: unknown }[] = [];
let answered: unknown[] = [];

test.beforeAll(async ({ request }) => {
  for (let n = 0; n < 3; n++) {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: "app" },
    });
    expect(res.ok()).toBe(true);
    ids.push((await res.json()).terminal.id);
  }
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});
test.beforeEach(async ({ request }) => {
  await resetWorkspace(request);
  for (const tile of ids) await workspaceIntent(request, { kind: "add", deck: "deck-1", tile });
});
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

const card = (page: Page, id: string) => page.locator(`[data-card="${id}"]`);
const QUESTION = "Which database?";
// The whole ask (every question with its options), as doing.ts names it.
const ASK_KEY = "db-postgres-sqlite";
const MENU = "Which database?\n❯ 1. Postgres\n  2. SQLite";

// The first two terminals read as Claude agents (free, or asking QUESTION); the third stays a shell.
async function open(page: Page, agent: "free" | "asks") {
  brought = [];
  answered = [];
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { terminals: Record<string, unknown>[] };
    for (const t of body.terminals) {
      if (t.id !== ids[0] && t.id !== ids[1]) continue;
      t.harness = "claude";
      t.agent =
        agent === "free"
          ? { sessionId: `s-${t.id}`, state: "needs_you" }
          : {
              sessionId: `s-${t.id}`,
              state: "needs_you",
              asks: "question",
              question: QUESTION,
              askKey: ASK_KEY,
            };
    }
    return route.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/terminals\/[^/]+\/bring$/, (route) => {
    const id = decodeURIComponent(route.request().url().split("/").at(-2) ?? "");
    brought.push({ id, body: route.request().postDataJSON() });
    return route.fulfill({ json: { sent: true, bytes: 1 } });
  });
  await page.route(/\/api\/terminals\/[^/]+\/text$/, (route) =>
    route.fulfill({ json: { text: MENU, seq: 1, state: "running" } }),
  );
  await page.route("**/api/terminals/answer", (route) => {
    const body = route.request().postDataJSON() as { ids: string[] };
    answered.push(body);
    return route.fulfill({ json: { sent: body.ids, skipped: [] } });
  });
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator("[data-card]")).toHaveCount(3);
}
const live = (page: Page) => page.locator('section[aria-label="Deck canvas"] [aria-live="polite"]');

test("a lasso picks the cards; a prompt goes to the free agents and names the shell it skips", async ({
  page,
}) => {
  await open(page, "free");
  const boxes = await Promise.all(ids.map((id) => card(page, id).boundingBox()));
  const xs = boxes.flatMap((b) => (b ? [b.x, b.x + b.width] : []));
  const ys = boxes.flatMap((b) => (b ? [b.y, b.y + b.height] : []));
  // From the background left of the frame (its title sits right over the cards), across all three.
  await page.keyboard.down("Shift");
  await page.mouse.move(Math.min(...xs) - 40, Math.min(...ys) + 10);
  await page.mouse.down();
  await page.mouse.move(Math.max(...xs) - 10, Math.max(...ys) - 10, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(live(page)).toHaveText("3 selected");
  await expect(page.locator("[data-expanded]")).toHaveCount(0);

  // A question said no to gives the focus back to the button that asked it.
  await page.getByRole("button", { name: "Interrupt", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("button", { name: "Interrupt", exact: true })).toBeFocused();
  // ⌘K "Prompt the selected cards" lands on the bar's prompt line.
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Prompt the selected cards");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Prompt for the selected agents" })).toBeFocused();

  await page
    .getByRole("textbox", { name: "Prompt for the selected agents" })
    .fill("Run the tests.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("to 2 agents");
  await expect(ask).toContainText("only a Claude or Codex agent takes a prompt");
  // Nothing goes before the yes.
  expect(brought).toEqual([]);
  await ask.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sent to 2. Skipped 1:" })).toBeVisible();
  expect(brought.map((b) => b.id).sort()).toEqual([ids[0], ids[1]].sort());
  expect(brought[0]?.body).toEqual({ text: "Run the tests." });

  // Esc clears the selection; the bar goes.
  await card(page, ids[0] ?? "").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("form", { name: "Selected cards" })).toHaveCount(0);
  await expect(live(page)).toHaveText("Selection cleared");
});

test("S picks by keys, Alt+N keeps a group and N picks it again after a reload", async ({
  page,
}) => {
  await open(page, "free");
  await card(page, ids[0] ?? "").focus();
  await page.keyboard.press("s");
  await expect(live(page)).toHaveText("1 selected");
  await card(page, ids[2] ?? "").focus();
  await page.keyboard.press("s");
  await expect(live(page)).toHaveText("2 selected");
  await page.keyboard.press("Alt+Digit3");
  await expect(page.getByRole("alert").filter({ hasText: "Group 3 holds 2 cards" })).toBeVisible();
  await page.reload();
  await expect(page.locator("[data-card]")).toHaveCount(3);
  await card(page, ids[1] ?? "").focus();
  await page.keyboard.press("Digit3");
  await expect(live(page)).toHaveText("2 selected");
  for (const id of [ids[0], ids[2]])
    await expect(card(page, id ?? "")).toHaveAttribute("aria-label", /selected$/);
  await expect(card(page, ids[1] ?? "")).not.toHaveAttribute("aria-label", /selected$/);
  // An empty group says how to fill it.
  await page.keyboard.press("Digit7");
  await expect(page.getByRole("alert").filter({ hasText: "Group 7 has no card" })).toBeVisible();

  // Moved out of sight, N twice brings the group back into it.
  const canvas = page.getByRole("region", { name: "Deck canvas" });
  const box = await canvas.boundingBox();
  if (!box) throw new Error("no canvas");
  await page.mouse.move(box.x + 20, box.y + box.height - 20);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 20, box.y + box.height - 20, { steps: 4 });
  await page.mouse.move(box.x + box.width - 20, box.y + 20, { steps: 4 });
  await page.mouse.up();
  await page.mouse.move(box.x + 20, box.y + box.height - 20);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 20, box.y + 20, { steps: 4 });
  await page.mouse.up();
  await expect(card(page, ids[0] ?? "")).not.toBeInViewport();
  await page.keyboard.press("Digit3");
  await page.keyboard.press("Digit3");
  await expect(card(page, ids[0] ?? "")).toBeInViewport();
  await expect(card(page, ids[2] ?? "")).toBeInViewport();

  // Clear from the bar: the focus goes to the first card it held.
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(card(page, ids[0] ?? "")).toBeFocused();
});

test("agents asking the same question are answered together with the ask card's keys", async ({
  page,
}) => {
  await open(page, "asks");
  const panel = page.getByRole("region", { name: "Same questions" });
  await expect(panel).toContainText("2 agents ask");
  await expect(panel.getByRole("figure")).toContainText("❯ 1. Postgres");
  await panel.getByRole("button", { name: "Add ↓" }).click();
  await panel.getByRole("button", { name: "Add Enter" }).click();
  // Cancel keeps the keys built, and the focus on the button that asked.
  await panel.getByRole("button", { name: "Answer all" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await expect(panel.getByRole("button", { name: "Answer all" })).toBeFocused();
  await panel.getByRole("button", { name: "Answer all" }).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("Press ↓ Enter in 2 agents");
  await ask.getByRole("button", { name: "Answer all" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Answered 2." })).toBeVisible();
  expect(answered).toEqual([{ ids: [ids[0], ids[1]], askKey: ASK_KEY, keys: ["down", "enter"] }]);
});
