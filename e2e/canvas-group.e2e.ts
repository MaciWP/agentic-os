import { expect, type Page, test } from "@playwright/test";
import { origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// Several cards at once on the Canvas: a lasso with Shift or S picks them, the count is heard,
// a prompt goes only to the free agents after a question in the page that names who is skipped,
// numbered groups come back after a reload and N twice brings one into sight, and what agents
// ask through their hook is answered with clicks and digits, one by one (together, when they
// ask the same, in decisions.e2e.ts). Real shells shown as agents; nothing reaches a program (the sends and the asks
// are fixtures: page.route). Runs under e2e:isolated.
// Tall enough that the fitted Canvas reads its grown decision cards up close (not far away).
test.use({ viewport: { width: 1440, height: 1100 } });
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
let brought: { id: string; body: unknown }[] = [];
let answered: { id: string; body: unknown }[] = [];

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
const MENU = "Which database?\n❯ 1. Postgres\n  2. SQLite";
const DB = {
  question: QUESTION,
  header: "DB",
  multiSelect: false,
  options: [
    { label: "Postgres", description: "The one in production." },
    { label: "SQLite", description: "" },
  ],
};
const FRUIT = {
  question: "Which fruit?",
  header: "",
  multiSelect: true,
  options: [
    { label: "Apple", description: "" },
    { label: "Plum", description: "" },
  ],
};
// What each agent's hook brings (shared/agent-asks.ts), by the test's case: the same question
// for both, two different asks (a multiple choice in two steps, and the question), a plan, or
// a turn that ended on a question in prose.
type Case = "free" | "asks" | "steps" | "plan" | "decision";
const DECISION = "Which first: **the route** or the tests?";
const askOf = (c: Case, id: string, n: number) =>
  c === "asks"
    ? { kind: "question", id: `ask-${id}`, key: "db", questions: [DB] }
    : c === "steps"
      ? n === 0
        ? { kind: "question", id: `ask-${id}`, key: "steps", questions: [FRUIT, DB] }
        : { kind: "question", id: `ask-${id}`, key: "db", questions: [DB] }
      : { kind: "plan", id: `ask-${id}`, key: "p", plan: "# Plan\n\n1. Add the route." };

// The first two terminals read as Claude agents (free, or asking); the third stays a shell.
async function open(page: Page, agent: Case) {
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
          : agent === "decision"
            ? {
                sessionId: `s-${t.id}`,
                state: "needs_you",
                asks: "question",
                ask: { kind: "decision" },
                lastMessage: DECISION,
              }
            : {
                sessionId: `s-${t.id}`,
                state: "needs_you",
                asks: "question",
                ask: askOf(agent, String(t.id), ids.indexOf(String(t.id))),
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
  // The second agent's ask was answered in its terminal first: the page hears 409.
  await page.route(/\/api\/agent-asks\/[^/]+\/answer$/, (route) => {
    const id = decodeURIComponent(route.request().url().split("/").at(-2) ?? "");
    answered.push({ id, body: route.request().postDataJSON() });
    return id === `ask-${ids[1]}`
      ? route.fulfill({ status: 409, json: { error: "ask_gone", detail: "answered" } })
      : route.fulfill({ json: { ok: true } });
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

test("a deciding card answers its agent: a digit picks, a multiple choice takes Other, steps send once", async ({
  page,
}) => {
  await open(page, "steps");
  // The second agent's question alone: Tab from its card reaches its options, a digit picks.
  await card(page, ids[1] ?? "").focus();
  const second = page.locator(`[data-controls="${ids[1]}"]`);
  await expect(second).toContainText(QUESTION);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Digit2");
  await expect(second.getByRole("alert")).toHaveText("Already answered in the terminal.");
  expect(answered).toEqual([{ id: `ask-${ids[1]}`, body: { answers: { [QUESTION]: "SQLite" } } }]);

  // The first asks two: picks and the user's own words, then the second step.
  answered = [];
  await card(page, ids[0] ?? "").focus();
  const first = page.locator(`[data-controls="${ids[0]}"]`);
  await expect(first).toContainText("1 of 2");
  await first.getByRole("button", { name: "Apple" }).click();
  await expect(first.getByRole("button", { name: "Apple" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await first.getByRole("button", { name: "Other…" }).click();
  await first.getByRole("textbox", { name: /Your own answer/ }).fill("Kiwi");
  await first.getByRole("button", { name: "Next" }).click();
  await expect(first).toContainText("2 of 2");
  expect(answered).toEqual([]);
  await first.getByRole("button", { name: /Postgres/ }).click();
  await expect
    .poll(() => answered)
    .toEqual([
      {
        id: `ask-${ids[0]}`,
        body: { answers: { "Which fruit?": "Apple, Kiwi", [QUESTION]: "Postgres" } },
      },
    ]);
});

test("a plan is approved or sent back on its card, in the dialog's own words", async ({ page }) => {
  await open(page, "plan");
  // The same plan asked by both: each card answers its own until "Answer all" is pressed.
  await expect(page.getByRole("region", { name: "Same questions" })).toHaveCount(0);
  await card(page, ids[0] ?? "").focus();
  const own = page.locator(`[data-controls="${ids[0]}"]`);
  // The plan reads as the Markdown it is.
  await expect(own.getByRole("listitem").filter({ hasText: "Add the route." })).toBeVisible();
  await expect(own.getByRole("button", { name: "Yes, and bypass permissions" })).toBeVisible();
  await own.getByRole("button", { name: "No, keep planning…" }).click();
  await own.getByRole("textbox", { name: "What to change in the plan" }).fill("Add tests.");
  await own.getByRole("button", { name: "Send back" }).click();
  await expect
    .poll(() => answered)
    .toEqual([{ id: `ask-${ids[0]}`, body: { approve: false, message: "Add tests." } }]);
  // Sent: the focus goes on to the other decision's first answer.
  await expect(
    page
      .locator(`[data-controls="${ids[1]}"]`)
      .getByRole("button", { name: "Yes, and bypass permissions" }),
  ).toBeFocused();
});

test("a turn that ended on a question in prose is answered by writing", async ({ page }) => {
  await open(page, "decision");
  await card(page, ids[0] ?? "").focus();
  const own = page.locator(`[data-controls="${ids[0]}"]`);
  // The message it ended on, as Markdown, and a line to answer it; no options, no keys.
  await expect(own.locator("strong", { hasText: "the route" })).toBeVisible();
  await expect(own.getByRole("button", { name: "Other…" })).toHaveCount(0);
  const line = own.getByRole("textbox", { name: /^Prompt for / });
  await line.fill("The route first.");
  await line.press("Enter");
  await expect.poll(() => brought).toEqual([{ id: ids[0], body: { text: "The route first." } }]);
});
