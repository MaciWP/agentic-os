import { resolve } from "node:path";
import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";
import { origin, removeTerminals, resetWorkspace, waitReady } from "./helpers.ts";

// The reader's composer of a Claude tile: a dictation released in a question's own
// field ("Other…") goes there and not to the message box, and comes back to the box when the
// field has gone meanwhile; ↑ at the start of the box brings back what the user sent. A shell
// stands in for the agent, Chromium's fake microphone plays a synthetic phrase and the voice
// endpoints are fixtures, so no model runs. Runs under e2e:isolated.
test.use({
  viewport: { width: 1514, height: 900 },
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${resolve("e2e/fixtures/voz.wav")}`,
    ],
  },
});

const headers = { origin, "content-type": "application/json" };
const made: string[] = [];
test.afterAll(async ({ request }) => {
  await removeTerminals(request, made);
});

const QUESTION = {
  kind: "question",
  id: "ask-q",
  key: "q1",
  questions: [
    {
      question: "Which way?",
      header: "",
      multiSelect: false,
      options: [{ label: "Alpha", description: "" }],
    },
  ],
};
const SENT = {
  messages: [
    { role: "user", text: "revisa el login", at: "2026-12-07T09:00:00.000Z" },
    { role: "assistant", text: "Hecho.", at: "2026-12-07T09:00:05.000Z" },
    { role: "user", text: "from the room", at: "2026-12-07T09:01:00.000Z", from: "room" },
    { role: "user", text: "[Image #1] ¿qué es esto?", at: "2026-12-07T09:02:00.000Z" },
    { role: "assistant", text: "Un píxel.", at: "2026-12-07T09:02:05.000Z" },
  ],
};

// A Claude tile whose agent asks `state.ask` (null: free). The voice endpoint answers once
// `state.gate` (when set) resolves.
async function open(page: Page, request: APIRequestContext, ask: typeof QUESTION | null) {
  await resetWorkspace(request);
  const created = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  const id = (await created.json()).terminal.id as string;
  made.push(id);
  const state = { ask, gate: null as Promise<void> | null };
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const data = await response.json();
    const agent = state.ask
      ? { sessionId: null, state: "needs_you", asks: "question", ask: state.ask }
      : { sessionId: null, state: "needs_you", asks: null };
    await route.fulfill({
      response,
      json: {
        ...data,
        terminals: data.terminals.map((t: { id: string }) =>
          t.id === id ? { ...t, harness: "claude", agent } : t,
        ),
      },
    });
  });
  await page.route(new RegExp(`/api/agents/${id}/conversation\\?steps=1$`), (route) =>
    route.fulfill({ json: SENT }),
  );
  await page.route(`**/api/terminals/${id}/text`, (route) =>
    route.fulfill({
      json: { text: "❯ \n  ⏵⏵ auto mode on (shift+tab to cycle)", seq: 1, state: "running" },
    }),
  );
  await page.route("**/api/voice", (route) =>
    route.fulfill({ json: { configured: true, browserProcessing: true, warmSeconds: 0 } }),
  );
  await page.route(/\/api\/voice\/(warm|report)$/, (route) => route.fulfill({ json: {} }));
  await page.route("**/api/voice/transcribe", async (route) => {
    if (state.gate) await state.gate;
    return route.fulfill({ json: { text: "Revisa el login." } });
  });
  await page.goto(`/terminals?t=${id}`);
  const tile = page.locator(`section[data-terminal-id="${id}"]`);
  await waitReady(tile, id);
  // A terminal opens on its screen; the reader is one click away.
  await tile.getByRole("button", { name: "Read the conversation" }).click();
  return { id, tile, state };
}

// Another terminal coming and going makes the page read the list again.
async function reread(request: APIRequestContext) {
  const extra = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  const other = (await extra.json()).terminal.id as string;
  made.push(other);
  await request.post(`/api/terminals/${other}/stop`, { headers });
}

const hold = async (page: Page, tile: Locator) => {
  await page.keyboard.down("Control");
  await page.keyboard.down("Meta");
  await expect(tile.getByRole("button", { name: "Stop dictation" })).toBeVisible();
  await page.waitForTimeout(1200);
};
const release = async (page: Page) => {
  await page.keyboard.up("Meta");
  await page.keyboard.up("Control");
};

test("a dictation released in a question's Other… goes there, not to the message box", async ({
  page,
  request,
}) => {
  const { tile } = await open(page, request, QUESTION);
  const asked = tile.getByRole("region", { name: "Claude asks", exact: true });
  await asked.getByRole("button", { name: "Other…" }).click();
  const other = asked.getByRole("textbox", { name: "Your own answer to: Which way?" });
  await other.fill("Por aquí");
  await other.focus();
  await hold(page, tile);
  await release(page);
  await expect(other).toHaveValue("Por aquí Revisa el login. ");
  await expect(tile.locator("[data-composer] textarea")).toHaveValue("");
});

test("a field gone before the text comes back leaves it in the message box, and says so", async ({
  page,
  request,
}) => {
  const { tile, state } = await open(page, request, QUESTION);
  const asked = tile.getByRole("region", { name: "Claude asks", exact: true });
  await asked.getByRole("button", { name: "Other…" }).click();
  await asked.getByRole("textbox", { name: "Your own answer to: Which way?" }).focus();
  let letGo = () => {};
  state.gate = new Promise<void>((done) => {
    letGo = done;
  });
  await hold(page, tile);
  await release(page);
  // The question is answered in the terminal meanwhile: the card, and its field, go.
  state.ask = null;
  await expect(async () => {
    await reread(request);
    await expect(asked).toHaveCount(0, { timeout: 2000 });
  }).toPass();
  letGo();
  await expect(tile.locator("[data-composer] textarea")).toHaveValue(/^Revisa el login\. ?$/);
  await expect(
    tile.getByText("The field had closed when the text came back: it is in the message box."),
  ).toBeVisible();
});

test("↑ at the start of the box brings back what the user sent, ↓ returns to the draft", async ({
  page,
  request,
}) => {
  const { tile } = await open(page, request, null);
  const box = tile.locator("[data-composer] textarea");
  await box.fill("a medias");
  await box.press("Home");
  await box.press("ArrowUp");
  // The newest first, its image marker gone; the room's post is not the user's.
  await expect(box).toHaveValue("¿qué es esto?");
  await box.press("ArrowUp");
  await expect(box).toHaveValue("revisa el login");
  // Past the oldest it stays.
  await box.press("ArrowUp");
  await expect(box).toHaveValue("revisa el login");
  await box.press("End");
  await box.press("ArrowDown");
  await expect(box).toHaveValue("¿qué es esto?");
  await box.press("ArrowDown");
  await expect(box).toHaveValue("a medias");
  // With the "/" list open, the arrows are the list's.
  await box.fill("/");
  await box.press("Home");
  await box.press("ArrowUp");
  await expect(box).toHaveValue("/");
});
