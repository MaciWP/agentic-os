import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";
import {
  addDeck,
  noClippedControls,
  origin,
  removeTerminals,
  resetWorkspace,
  workspaceIntent,
} from "./helpers.ts";

// What waits on the user's decision, answered on the Canvas: the asking agent's card grows in
// its place (D14), J and K walk the decisions newest first, digits and Enter answer, each
// answer goes on to the next; agents asking the same are answered together after a yes; the
// camera never jumps when a card grows or shrinks (D17). Real shells shown as agents; nothing
// reaches a program (the asks and the sends are fixtures: page.route). Runs under e2e:isolated.
// Tall enough that the fitted Canvas reads its grown decision cards up close (not far away).
test.use({ viewport: { width: 1440, height: 1100 } });
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
let answered: { id: string; body: unknown }[] = [];
let brought: { id: string; body: unknown }[] = [];
// The agents that read as free (their turn ended, nothing asked) on the next read of the list.
const free = new Set<string>();

test.beforeAll(async ({ request }) => {
  for (let n = 0; n < 2; n++) ids.push(await shell(request));
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});
test.beforeEach(async ({ request }) => {
  free.clear();
  await resetWorkspace(request);
  for (const tile of ids) await workspaceIntent(request, { kind: "add", deck: "deck-1", tile });
});
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

async function shell(request: APIRequestContext) {
  const res = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  expect(res.ok()).toBe(true);
  return String((await res.json()).terminal.id);
}
// The list is read again only when the server says it changed: a terminal started and stopped
// makes it say so.
async function changeList(request: APIRequestContext) {
  await removeTerminals(request, [await shell(request)]);
}

const QUESTION = "Which database?";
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
// A long plan: it scrolls inside its box, never the Canvas.
const PLAN = `# Plan\n\n1. Add the route.\n${Array.from({ length: 120 }, (_, i) => `- Step ${i + 2}.`).join("\n")}`;
// What each agent's hook brings, by case: two different asks (two steps, and one question), the
// same question for both, the same plan for both, or a turn that ended on a decision in prose.
// The first agent asked last, so it comes first.
type Case = "steps" | "same" | "plan" | "decision";
const askOf = (c: Case, id: string, n: number) =>
  c === "steps"
    ? n === 0
      ? { kind: "question", id: `ask-${id}`, key: "steps", questions: [FRUIT, DB] }
      : { kind: "question", id: `ask-${id}`, key: "db", questions: [DB] }
    : c === "same"
      ? { kind: "question", id: `ask-${id}`, key: "db", questions: [DB] }
      : { kind: "plan", id: `ask-${id}`, key: "p", plan: PLAN };

async function open(page: Page, c: Case, extra: readonly string[] = []) {
  answered = [];
  brought = [];
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { terminals: Record<string, unknown>[] };
    // More agents than the server can run: copies of the first shell under ids of their own.
    const model = body.terminals.find((t) => t.id === ids[0]);
    if (model) for (const id of extra) body.terminals.push({ ...model, id, title: `Agent ${id}` });
    const all = [...ids, ...extra];
    const now = Date.now();
    for (const t of body.terminals) {
      const n = all.indexOf(String(t.id));
      if (n < 0) continue;
      t.harness = "claude";
      t.lastOutputAt = new Date(now - (n + 1) * 60_000).toISOString();
      t.agent = free.has(String(t.id))
        ? { sessionId: `s-${t.id}`, state: "needs_you" }
        : c === "decision"
          ? {
              sessionId: `s-${t.id}`,
              state: "needs_you",
              asks: "question",
              ask: { kind: "decision" },
              prompt: "Add the export route.",
              lastMessage: "Which first: **the route** or the tests?",
            }
          : {
              sessionId: `s-${t.id}`,
              state: "needs_you",
              asks: "question",
              prompt: "Pick a database for the cache.",
              ask: askOf(c, String(t.id), n),
            };
    }
    return route.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/terminals\/[^/]+\/bring$/, (route) => {
    const id = decodeURIComponent(route.request().url().split("/").at(-2) ?? "");
    brought.push({ id, body: route.request().postDataJSON() });
    return route.fulfill({ json: { sent: true, bytes: 1 } });
  });
  // The second agent's ask was answered in its terminal first: the page hears 409.
  await page.route(/\/api\/agent-asks\/[^/]+\/answer$/, (route) => {
    const id = decodeURIComponent(route.request().url().split("/").at(-2) ?? "");
    answered.push({ id, body: route.request().postDataJSON() });
    return id === `ask-${ids[1]}`
      ? route.fulfill({ status: 409, json: { error: "ask_gone", detail: "answered" } })
      : route.fulfill({ json: { ok: true } });
  });
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator("[data-card]")).toHaveCount(2 + extra.length);
}
const canvas = (page: Page) => page.getByRole("region", { name: "Deck canvas" });
const answer = (page: Page, id: string) => page.locator(`[data-controls="${id}"]`);
const head = (page: Page, id: string) => page.locator(`[data-card="${id}"]`);
// A text's size on screen, in CSS pixels: its font size times the Canvas's zoom.
const screenPx = (l: Locator) =>
  l.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return (
      Number.parseFloat(getComputedStyle(el).fontSize) * (r.width / (el as HTMLElement).offsetWidth)
    );
  });

test("from the keyboard alone: J and K walk the decisions, digits answer, each answer goes on", async ({
  page,
}) => {
  await open(page, "steps");
  // The view switch counts them on the Canvas's button.
  await expect(page.getByRole("button", { name: /Canvas\s*2 waiting/ })).toBeVisible();
  // Both cards grew to answer: a decision for each, no panel.
  await expect(page.getByRole("group", { name: /^Decision for you:/ })).toHaveCount(2);
  await canvas(page).focus();
  await page.keyboard.press("j");
  // The newest first, its first option under the keyboard, read at 12 px or more.
  await expect(answer(page, ids[0] ?? "").getByRole("button", { name: "Apple" })).toBeFocused();
  expect(
    await screenPx(answer(page, ids[0] ?? "").getByRole("button", { name: "Apple" })),
  ).toBeGreaterThanOrEqual(12);
  await expect(answer(page, ids[0] ?? "")).toContainText("1 of 2");
  // Its card's name is the prompt it was given, so "You asked" is left out.
  await expect(answer(page, ids[0] ?? "")).not.toContainText("You asked");

  await page.keyboard.press("j");
  await expect(answer(page, ids[1] ?? "").getByRole("button", { name: /Postgres/ })).toBeFocused();
  await page.keyboard.press("k");
  await expect(answer(page, ids[0] ?? "").getByRole("button", { name: "Apple" })).toBeFocused();

  // The second one: its terminal had answered first (409): it goes on to the other one.
  await page.keyboard.press("j");
  await page.keyboard.press("Digit2");
  await expect
    .poll(() => answered)
    .toEqual([{ id: `ask-${ids[1]}`, body: { answers: { [QUESTION]: "SQLite" } } }]);
  await expect(answer(page, ids[0] ?? "").getByRole("button", { name: "Apple" })).toBeFocused();

  // Two steps: a digit picks in the multiple choice, Tab to "Next", a digit in the second
  // sends both at once; then the next one.
  answered = [];
  await page.keyboard.press("Digit1");
  await expect(answer(page, ids[0] ?? "").getByRole("button", { name: "Apple" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  for (const _ of ["Plum", "Other…", "Next"]) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(answer(page, ids[0] ?? "")).toContainText("2 of 2");
  expect(answered).toEqual([]);
  await page.keyboard.press("Digit1");
  await expect
    .poll(() => answered)
    .toEqual([
      {
        id: `ask-${ids[0]}`,
        body: { answers: { "Which fruit?": "Apple", [QUESTION]: "Postgres" } },
      },
    ]);
  await expect(answer(page, ids[1] ?? "").getByRole("button", { name: /Postgres/ })).toBeFocused();
  await noClippedControls(page);
});

test("agents asking the same question are answered together, after a yes that names them", async ({
  page,
}) => {
  await open(page, "same");
  const own = answer(page, ids[0] ?? "");
  await own.getByRole("button", { name: /Same as 1 more/ }).click();
  const same = own.getByRole("region", { name: "Same questions" });
  await expect(same).toContainText("2 agents ask the same");
  await expect(same).toContainText("The one in production.");
  // One key never answers several agents.
  await same.getByRole("button", { name: /Postgres/ }).focus();
  await page.keyboard.press("Digit2");
  await expect(same.getByRole("alertdialog")).toHaveCount(0);
  await same.getByRole("button", { name: /Postgres/ }).click();
  const ask = same.getByRole("alertdialog");
  await expect(ask).toContainText("Answer “Postgres” for 2 agents?");
  // A no sends nothing.
  await ask.getByRole("button", { name: "Cancel" }).click();
  expect(answered).toEqual([]);
  await same.getByRole("button", { name: /Postgres/ }).click();
  await same.getByRole("alertdialog").getByRole("button", { name: "Answer" }).click();
  const body = { answers: { [QUESTION]: "Postgres" } };
  await expect
    .poll(() => answered)
    .toEqual([
      { id: `ask-${ids[0]}`, body },
      { id: `ask-${ids[1]}`, body },
    ]);
});

test("a long plan scrolls inside its card, never the Canvas, and is approved", async ({ page }) => {
  await open(page, "plan");
  const own = answer(page, ids[0] ?? "");
  await expect(own.getByRole("listitem").filter({ hasText: "Add the route." })).toBeVisible();
  const transform = () =>
    page.locator('section[aria-label="Deck canvas"] > div').first().getAttribute("style");
  const camera = await transform();
  const box = own.locator(".overflow-auto").first();
  const top = await box.evaluate((el) => el.scrollTop);
  await box.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => box.evaluate((el) => el.scrollTop)).toBeGreaterThan(top);
  expect(await transform()).toBe(camera);
  await own.getByRole("button", { name: "Yes, manually approve edits" }).click();
  await expect.poll(() => answered).toEqual([{ id: `ask-${ids[0]}`, body: { approve: "manual" } }]);
});

test("a decision in prose is answered by writing", async ({ page }) => {
  await open(page, "decision");
  const own = answer(page, ids[0] ?? "");
  await expect(own.locator("strong", { hasText: "the route" })).toBeVisible();
  const line = own.getByRole("textbox", { name: /^Prompt for / });
  await line.fill("The route first.");
  await line.press("Enter");
  await expect.poll(() => brought).toEqual([{ id: ids[0], body: { text: "The route first." } }]);
});

for (const camera of ["fitted", "moved"] as const)
  test(`a card grows and shrinks in place: the card the user is on keeps its place on screen (${camera} camera)`, async ({
    page,
    request,
  }) => {
    free.add(ids[1] ?? "");
    await open(page, "steps");
    await expect(answer(page, ids[0] ?? "")).toBeVisible();
    if (camera === "moved") {
      await canvas(page).focus();
      await page.keyboard.press("+");
      await expect(answer(page, ids[0] ?? "")).toBeVisible();
    }
    // The card under the decision, focused: where it is on screen.
    await head(page, ids[1] ?? "").focus();
    const at = async () => {
      const b = await head(page, ids[1] ?? "").boundingBox();
      return { x: b?.x ?? Number.NaN, y: b?.y ?? Number.NaN };
    };
    const was = await at();
    const near = async () => {
      const p = await at();
      expect(Math.abs(p.x - was.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(p.y - was.y)).toBeLessThanOrEqual(1);
    };
    // The first agent carries on: its card shrinks within 2 s, the focused one stays put.
    free.add(ids[0] ?? "");
    await changeList(request);
    await expect(answer(page, ids[0] ?? "")).toHaveCount(0, { timeout: 2_000 });
    await near();
    await expect(head(page, ids[1] ?? "")).toBeFocused();
    // It asks again: it grows at once (its hook brought the question), nothing moves.
    free.delete(ids[0] ?? "");
    await changeList(request);
    await expect(answer(page, ids[0] ?? "")).toBeVisible({ timeout: 2_000 });
    await near();
  });

test("J and K inside a card opened in its place are its own keys: the camera stays", async ({
  page,
}) => {
  free.add(ids[1] ?? "");
  await open(page, "steps");
  await head(page, ids[1] ?? "").focus();
  await page.keyboard.press("Space");
  const opened = page.locator(`[data-expanded="${ids[1]}"]`);
  await expect(opened).toBeVisible();
  await opened.getByRole("tab", { name: "Screen" }).focus();
  const transform = () =>
    page.locator('section[aria-label="Deck canvas"] > div').first().getAttribute("style");
  const camera = await transform();
  await page.keyboard.press("j");
  await page.keyboard.press("k");
  expect(await transform()).toBe(camera);
  await expect(opened.getByRole("tab", { name: "Screen" })).toBeFocused();
});

test("at 1440×900 the decisions fit with nothing clipped, and J reads one at 12 px or more", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "plan");
  await noClippedControls(page);
  await canvas(page).focus();
  await page.keyboard.press("j");
  const yes = answer(page, ids[0] ?? "").getByRole("button", {
    name: "Yes, manually approve edits",
  });
  await expect(yes).toBeVisible();
  expect(await screenPx(yes)).toBeGreaterThanOrEqual(12);
  await noClippedControls(page);
});

test("far away the card shows the question large; «Answer here» and J bring it close", async ({
  page,
}) => {
  await open(page, "steps");
  await canvas(page).focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("-");
  await expect(canvas(page)).toHaveAttribute("data-detail", "far");
  await page
    .getByRole("button", { name: /^Answer here\s*: / })
    .first()
    .click();
  await expect(canvas(page)).toHaveAttribute("data-detail", "mid");
  await expect(answer(page, ids[0] ?? "").getByRole("button", { name: "Apple" })).toBeFocused();
  // From far again, J too.
  for (let i = 0; i < 4; i++) await page.keyboard.press("-");
  await page.keyboard.press("j");
  await expect(canvas(page)).toHaveAttribute("data-detail", "mid");
  expect(
    await screenPx(answer(page, ids[1] ?? "").getByRole("button", { name: /Postgres/ })),
  ).toBeGreaterThanOrEqual(12);
});

test("fifty decisions at 1440×900: J walks them with nothing clipped, each read at 12 px", async ({
  page,
  request,
}) => {
  const extra = Array.from({ length: 48 }, (_, i) => `fake-${i}`);
  // Six to a Deck, as many as one holds.
  for (const id of extra.slice(0, 4))
    await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: id });
  for (let n = 4; n < extra.length; n += 6)
    await addDeck(request, { id: `deck-${n}`, name: `Deck ${n}`, ids: extra.slice(n, n + 6) });
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "plan", extra);
  await expect(page.locator("[data-controls]")).toHaveCount(50);
  await noClippedControls(page);
  await canvas(page).focus();
  for (const n of [0, 1, 2]) {
    await page.keyboard.press("j");
    // The keyboard lands on the decision's first answer, in sight and readable.
    const on = page.locator("[data-controls] :focus");
    await expect(on).toBeInViewport({ ratio: 1 });
    expect(await screenPx(on), `decision ${n}`).toBeGreaterThanOrEqual(12);
    // The whole decision in sight: the camera moved, so the others may lie past the edge.
    await expect(page.locator("[data-controls]:has(:focus)")).toBeInViewport({ ratio: 1 });
  }
});

test("an answer half given survives its card going far and coming back", async ({ page }) => {
  await open(page, "steps");
  await canvas(page).focus();
  await page.keyboard.press("j");
  const apple = answer(page, ids[0] ?? "").getByRole("button", { name: "Apple" });
  await expect(apple).toBeFocused();
  await page.keyboard.press("1");
  await expect(apple).toHaveAttribute("aria-pressed", "true");
  // Far away the answer is not drawn: it unmounts, and comes back with the pick kept.
  for (let i = 0; i < 4; i++) await page.keyboard.press("-");
  await expect(canvas(page)).toHaveAttribute("data-detail", "far");
  await expect(apple).toHaveCount(0);
  await page
    .getByRole("button", { name: /^Answer here\s*: / })
    .first()
    .click();
  await expect(apple).toHaveAttribute("aria-pressed", "true");
});

// Far away the answers unmount; they come back with their drafts. By the keys, the camera
// zooms back and nothing moves the focus, so a field that grabbed it on mount would show;
// «Answer here» focuses the first option itself.
async function farAndBack(page: Page, by: "keys" | "button" = "keys") {
  for (let i = 0; i < 4; i++) await page.keyboard.press("-");
  await expect(canvas(page)).toHaveAttribute("data-detail", "far");
  if (by === "keys") {
    for (let i = 0; i < 4; i++) await page.keyboard.press("=");
    await expect(canvas(page)).not.toHaveAttribute("data-detail", "far");
  } else
    await page
      .getByRole("button", { name: /^Answer here\s*: / })
      .first()
      .click();
}

test("its step and own words come back too, and the field does not take the focus", async ({
  page,
}) => {
  await open(page, "steps");
  const own = answer(page, ids[0] ?? "");
  await own.getByRole("button", { name: "Apple" }).click();
  await own.getByRole("button", { name: "Next" }).click();
  await own.getByRole("button", { name: "Other…" }).click();
  const field = own.getByRole("textbox", { name: `Your own answer to: ${QUESTION}` });
  await expect(field).toBeFocused();
  await field.fill("Redis");
  await canvas(page).focus();
  await farAndBack(page);
  await expect(field).toHaveValue("Redis");
  await expect(field).not.toBeFocused();
});

test("two agents asking the same keep their drafts apart", async ({ page }) => {
  await open(page, "same");
  for (const [id, words] of [
    [ids[0], "Mine"],
    [ids[1], "Theirs"],
  ] as const) {
    const own = answer(page, id ?? "");
    await own.getByRole("button", { name: "Other…" }).click();
    await own.getByRole("textbox", { name: `Your own answer to: ${QUESTION}` }).fill(words);
  }
  await canvas(page).focus();
  await farAndBack(page, "button");
  for (const [id, words] of [
    [ids[0], "Mine"],
    [ids[1], "Theirs"],
  ] as const)
    await expect(
      answer(page, id ?? "").getByRole("textbox", { name: `Your own answer to: ${QUESTION}` }),
    ).toHaveValue(words);
});

test("what to change in a plan comes back after the card went far", async ({ page }) => {
  await open(page, "plan");
  const own = answer(page, ids[0] ?? "");
  await own.getByRole("button", { name: /No, keep planning/ }).click();
  const field = own.getByRole("textbox", { name: "What to change in the plan" });
  await field.fill("Smaller steps");
  await canvas(page).focus();
  await farAndBack(page);
  await expect(field).toHaveValue("Smaller steps");
  await expect(field).not.toBeFocused();
});
