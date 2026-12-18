import { expect, type Page, test } from "@playwright/test";
import { addDeck, origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// Notes on the Canvas: made from the view, moved by hand or by keys, kept across a reload and
// gone with the Deck they sit in. Let go on a card that takes no prompt, a note says so and
// stays; launched, it offers only the agents that take a prompt. Runs under e2e:isolated.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
type Note = { id: string; deck: string | null; x: number; y: number; text: string };

test.beforeAll(async ({ request }) => {
  const res = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  expect(res.ok(), await res.text()).toBe(true);
  ids.push((await res.json()).terminal.id);
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});
test.beforeEach(async ({ request }) => {
  await resetWorkspace(request);
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: ids[0] ?? "" });
});

async function notesOf(request: Page["request"]): Promise<Note[]> {
  return ((await (await request.get("/api/notes")).json()) as { notes: Note[] }).notes;
}
const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`).locator("..");
async function open(page: Page) {
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator("[data-card]")).toHaveCount(1);
}
async function addNote(page: Page, text: string) {
  await page.getByRole("button", { name: "Add note", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New note" });
  // The field has the keys as the dialog opens: typing goes straight in.
  await expect(dialog.getByRole("textbox", { name: "Note text" })).toBeFocused();
  await page.keyboard.insertText(text);
  await dialog.getByRole("button", { name: "Add note" }).click();
  await expect(dialog).toHaveCount(0);
  return page.getByRole("article", { name: `Note: ${text}` });
}

test("a note made, moved by hand and by keys, kept on reload, gone with its Deck", async ({
  page,
  request,
}) => {
  await addDeck(request, { id: "deck-2", name: "Two", ids: [] });
  await open(page);
  const note = await addNote(page, "Check the flaky test");
  await expect(note).toBeVisible();
  const [made] = await notesOf(request);
  expect(made?.text).toBe("Check the flaky test");

  // Dragged by its handle onto Deck 2's frame: it now sits in that Deck.
  const handle = note.getByRole("button", { name: "Move note" });
  const from = await handle.boundingBox();
  const two = await frame(page, "deck-2").boundingBox();
  if (!from || !two) throw new Error("no box");
  await page.mouse.move(from.x + 5, from.y + 5);
  await page.mouse.down();
  await page.mouse.move(two.x + 40, two.y + 60, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await notesOf(request))[0]?.deck).toBe("deck-2");

  // By keys: one step right per arrow, one move when they are let go.
  const before = (await notesOf(request))[0];
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await notesOf(request))[0]?.x).toBe((before?.x ?? 0) + 24);

  await page.reload();
  await expect(page.getByRole("article", { name: "Note: Check the flaky test" })).toBeVisible();

  // Its Deck closed: the note goes with it.
  await workspaceIntent(request, { kind: "close", deck: "deck-2" });
  await expect.poll(async () => (await notesOf(request)).length).toBe(0);
  await expect(page.getByRole("article", { name: /^Note:/ })).toHaveCount(0);
});

test("let go on a shell, a note says why it was not sent and stays; edited and deleted", async ({
  page,
  request,
}) => {
  await open(page);
  const note = await addNote(page, "Run the migration check");
  const handle = note.getByRole("button", { name: "Move note" });
  const from = await handle.boundingBox();
  const card = await page.locator(`[data-card="${ids[0]}"]`).boundingBox();
  if (!from || !card) throw new Error("no box");
  let brought = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/bring")) brought++;
  });
  await page.mouse.move(from.x + 5, from.y + 5);
  await page.mouse.down();
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(
    page.getByRole("alert").filter({ hasText: "only a Claude or Codex agent takes a prompt" }),
  ).toBeVisible();
  expect(brought).toBe(0);
  expect(await notesOf(request)).toHaveLength(1);

  // Edited in place (Enter on its text): kept when the field is left.
  await note.getByRole("group", { name: "Note text" }).focus();
  await page.keyboard.press("Enter");
  const text = note.getByRole("textbox", { name: "Note text" });
  await expect(text).toBeFocused();
  await text.fill("Run the migration check twice");
  await text.blur();
  await expect
    .poll(async () => (await notesOf(request))[0]?.text)
    .toBe("Run the migration check twice");

  // Sent to the picked cards: its text waits in the group bar's prompt line, which asks first.
  const send = page
    .getByRole("article", { name: /^Note: Run the migration/ })
    .getByRole("button", { name: "Send to picked" });
  await expect(send).toBeDisabled();
  await page.locator(`[data-card="${ids[0]}"]`).focus();
  await page.keyboard.press("s");
  // From the keyboard (the focused card's controls show over the note meanwhile).
  await send.focus();
  await page.keyboard.press("Enter");
  const line = page.getByRole("textbox", { name: "Prompt for the selected agents" });
  await expect(line).toHaveValue("Run the migration check twice");
  await expect(line).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // Launched: only the agents that take a prompt; Esc launches nothing.
  await page
    .getByRole("article", { name: /^Note: Run the migration/ })
    .getByRole("button", { name: "Launch an agent with it" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Launch an agent with this note" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Claude", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Shell", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Grok", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Deleted, and brought back by Undo with the same id.
  const [kept] = await notesOf(request);
  await page
    .getByRole("article", { name: /^Note: Run the migration/ })
    .getByRole("button", { name: "Delete note" })
    .click();
  await expect.poll(async () => (await notesOf(request)).length).toBe(0);
  // Only the words are announced: the buttons sit outside the alert.
  const said = page.getByRole("alert").filter({ hasText: "Note deleted." });
  await expect(said).toBeVisible();
  await expect(said.getByRole("button")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  // The same note again (made anew, so with a new createdAt).
  const { createdAt: _, ...same } = kept as Note & { createdAt: string };
  await expect.poll(async () => (await notesOf(request))[0]).toMatchObject(same);

  // An edit the server refuses says why and keeps what was typed.
  await page.route(/\/api\/notes\/[^/]+$/, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({
          status: 404,
          json: { error: "note_missing", detail: "That note is gone." },
        })
      : route.fallback(),
  );
  const back = page.getByRole("article", { name: /^Note: Run the migration/ });
  await back.getByRole("button", { name: "Edit note" }).click();
  const field = back.getByRole("textbox", { name: "Note text" });
  await field.fill("Run it on staging");
  await field.blur();
  await expect(back.getByText("Not saved: That note is gone.")).toBeVisible();
  await expect(back.getByRole("group", { name: "Note text" })).toHaveText("Run it on staging");
});

test("a note reads as Markdown and is written with ⌘B, ⌘K, the bar and lists that go on", async ({
  page,
  request,
}) => {
  await open(page);
  await addNote(page, "plan");
  const saves: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && /\/api\/notes\//.test(r.url())) saves.push(r.url());
  });
  // Named by its text, which changes here: the only note on the Canvas.
  const note = page.getByRole("article", { name: /^Note: / });
  await note.getByRole("group", { name: "Note text" }).dblclick();
  const field = note.getByRole("textbox", { name: "Note text" });
  await expect(field).toBeFocused();
  // ⌘K makes the selection a link and leaves the palette shut.
  await field.press("ControlOrMeta+a");
  await field.press("ControlOrMeta+k");
  await expect(field).toHaveValue("[plan](url)");
  await expect(page.getByRole("dialog", { name: "Search", exact: true })).toHaveCount(0);
  await field.pressSequentially("https://example.com");
  // A list goes on with Enter, and ends on an empty item.
  await field.press("End");
  await field.press("Enter");
  await field.pressSequentially("- one");
  await field.press("Enter");
  await expect(field).toHaveValue("[plan](https://example.com)\n- one\n- ");
  await field.pressSequentially("two");
  // The bar's Bold, by the pointer, keeps the field focused and its selection.
  for (let n = 0; n < 3; n++) await field.press("Shift+ArrowLeft");
  await note
    .getByRole("toolbar", { name: "Format" })
    .getByRole("button", { name: /^Bold/ })
    .click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("[plan](https://example.com)\n- one\n- **two**");
  // Esc finishes, back on the text, read as Markdown.
  await field.press("Escape");
  const read = note.getByRole("group", { name: "Note text" });
  await expect(read).toBeFocused();
  await expect(read.getByRole("link", { name: "plan" })).toHaveAttribute(
    "href",
    "https://example.com",
  );
  await expect(read.locator("li strong")).toHaveText("two");
  await expect
    .poll(async () => (await notesOf(request))[0]?.text)
    .toBe("[plan](https://example.com)\n- one\n- **two**");
  // Leaving by Esc saves once, not again as the field goes.
  expect(saves).toHaveLength(1);
});

test("sent to a free agent by a drop and from the group bar, a note goes; the bar forgets it", async ({
  page,
  request,
}) => {
  // The shell shows as a free Claude, and /bring answers without a real agent.
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { terminals: Record<string, unknown>[] };
    for (const t of body.terminals)
      if (t.id === ids[0]) {
        t.harness = "claude";
        t.agent = { sessionId: "s-free", state: "needs_you" };
      }
    return route.fulfill({ response: res, json: body });
  });
  const brought: string[] = [];
  await page.route(/\/api\/terminals\/[^/]+\/bring$/, (route) => {
    brought.push((route.request().postDataJSON() as { text: string }).text);
    return route.fulfill({ json: { sent: true } });
  });
  await open(page);
  const card = page.locator(`[data-card="${ids[0]}"]`);

  // Let go on the agent: sent as its prompt, and the note goes.
  const dropped = await addNote(page, "Look at the logs");
  const from = await dropped.getByRole("button", { name: "Move note" }).boundingBox();
  const box = await card.boundingBox();
  if (!from || !box) throw new Error("no box");
  await page.mouse.move(from.x + 5, from.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByRole("alert").filter({ hasText: "Note sent to" })).toBeVisible();
  expect(brought).toEqual(["Look at the logs"]);
  await expect.poll(async () => (await notesOf(request)).length).toBe(0);

  // From the group bar: its text waits in the line; the bar closed, it is forgotten.
  const note = await addNote(page, "Run the suite");
  const send = note.getByRole("button", { name: "Send to picked" });
  await card.focus();
  await page.keyboard.press("s");
  await send.focus();
  await page.keyboard.press("Enter");
  const line = page.getByRole("textbox", { name: "Prompt for the selected agents" });
  await expect(line).toHaveValue("Run the suite");
  // Esc on the card clears the selection (in the line, Esc is the line's).
  await card.focus();
  await page.keyboard.press("Escape");
  await expect(line).toHaveCount(0);
  await card.focus();
  await page.keyboard.press("s");
  await expect(line).toHaveValue("");
  await expect(card).toBeFocused();

  // Sent from the bar after it asks: the note goes.
  await send.focus();
  await page.keyboard.press("Enter");
  await expect(line).toHaveValue("Run the suite");
  await page.keyboard.press("Enter");
  await page.getByRole("alertdialog").getByRole("button", { name: "Send" }).click();
  await expect.poll(() => brought.length).toBe(2);
  expect(brought[1]).toBe("Run the suite");
  await expect.poll(async () => (await notesOf(request)).length).toBe(0);
});

test("launched, a note waits for its agent; Cancel keeps it and sends nothing", async ({
  page,
}) => {
  // The launch makes a real shell, shown as a busy Claude, so the note waits for it.
  let made = "";
  let free = false;
  // Reads of the list after the agent turned free: the list is read on the server's word only.
  let readFree = 0;
  await page.route("**/api/terminals", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      const body = req.postDataJSON() as { location?: string };
      const res = await route.fetch({
        postData: JSON.stringify({ harness: "shell", location: body.location ?? "app" }),
      });
      if (!res.ok()) return route.fulfill({ response: res });
      const json = (await res.json()) as { terminal: { id: string } };
      made = json.terminal.id;
      ids.push(made);
      return route.fulfill({ response: res, json });
    }
    if (free) readFree++;
    const res = await route.fetch();
    const body = (await res.json()) as { terminals: Record<string, unknown>[] };
    for (const t of body.terminals)
      if (t.id === made) {
        t.harness = "claude";
        t.agent = { sessionId: "s-wait", state: free ? "needs_you" : "working" };
      }
    return route.fulfill({ response: res, json: body });
  });
  let brought = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/bring")) brought++;
  });
  await open(page);
  const note = await addNote(page, "Start with the tests");
  await note.getByRole("button", { name: "Launch an agent with it" }).click();
  const dialog = page.getByRole("dialog", { name: "Launch an agent with this note" });
  await dialog.getByRole("combobox").first().selectOption("app");
  await dialog.getByRole("button", { name: "Claude", exact: true }).click();
  await expect(note.getByRole("status")).toContainText("to be free");
  await note.getByRole("button", { name: "Cancel" }).click();
  await expect(note.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  await expect(note.getByText(/to be free/)).toHaveCount(0);
  // Free now, and the page told so (a rename makes the server announce the list): nothing
  // goes, and the note stays.
  free = true;
  const named = await page.request.post(`/api/terminals/${made}/name`, {
    headers,
    data: { name: "wait" },
  });
  expect(named.ok(), await named.text()).toBe(true);
  await expect.poll(() => readFree).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  expect(brought).toBe(0);
  await expect(note).toBeVisible();
});

test("an image pasted into a note is kept, shown in it, and left out of the image history", async ({
  page,
  request,
}) => {
  await open(page);
  await addNote(page, "screen");
  const note = page.getByRole("article", { name: /^Note: / });
  await note.getByRole("button", { name: "Edit note" }).click();
  const field = note.getByRole("textbox", { name: "Note text" });
  await field.press("End");
  // A 1×1 PNG, as a screenshot tool puts it on the clipboard.
  await field.evaluate((el) => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const data = new DataTransfer();
    data.items.add(
      new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], "shot.png", {
        type: "image/png",
      }),
    );
    el.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await expect(field).toHaveValue(
    /^screen\n!\[shot\.png\]\(\/api\/images\/note:[0-9a-f-]{36}\.png\)\n$/,
  );
  await expect(field).toBeFocused();
  const src = (await field.inputValue()).match(/\((\/api\/images\/[^)]+)\)/)?.[1] ?? "";
  await field.press("Escape");
  const img = note.getByRole("img", { name: "shot.png" });
  await expect(img).toHaveAttribute("src", src);
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1);
  // Its name never changes what it shows: the browser keeps it.
  const got = await request.get(src);
  expect(got.headers()["cache-control"]).toContain("immutable");
  const history = (await (await request.get("/api/images")).json()) as {
    items: { source: string }[];
  };
  expect(history.items.filter((i) => i.source === "note")).toEqual([]);
  await expect.poll(async () => (await notesOf(request))[0]?.text).toContain(src);
});
