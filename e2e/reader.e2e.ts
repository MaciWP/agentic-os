import { type APIRequestContext, expect, type Locator, test } from "@playwright/test";
import {
  noClippedControls,
  origin,
  removeTerminals,
  resetWorkspace,
  screenText,
  waitReady,
} from "./helpers.ts";

// The desktop tile of a Claude or Codex agent opens on its conversation: posts, the steps of
// each answer, a composer that types only when asked. A shell stands in for the agent (the
// terminal list says Claude) and the conversation is a fixture. Runs under e2e:isolated.

const headers = { origin, "content-type": "application/json" };
test.use({ viewport: { width: 1514, height: 900 } });

// Another terminal coming and going makes the page read the list again; the tile's new name
// (`as`, which the caller's route gives it) shows the read was drawn: one read can be dropped
// for the next.
async function drawn(request: APIRequestContext, tile: Locator, made: string[], as: string) {
  await expect(async () => {
    const extra = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: "app" },
    });
    const other = (await extra.json()).terminal.id as string;
    made.push(other);
    await request.post(`/api/terminals/${other}/stop`, { headers });
    await expect(tile.getByText(as, { exact: true })).toBeVisible({ timeout: 2000 });
  }).toPass();
}

// A box's top edge; NaN when it is not drawn, which fails any comparison.
const top = async (l: Locator) => (await l.boundingBox())?.y ?? Number.NaN;

// The session's strip sits right over the box: one per tile, the first row of the
// composer's frame, with nothing but attached files between it and the text, and one row high
// unless the frame is too narrow for it (`row`).
async function hudOverBox(tile: Locator, row = true) {
  const at = await tile.evaluate((el) => {
    const huds = el.querySelectorAll("[data-hud]");
    const hud = huds[0];
    const frame = hud?.parentElement;
    const area = frame?.querySelector("textarea");
    const between: string[] = [];
    for (let n = hud?.nextElementSibling; n && area && !n.contains(area); n = n.nextElementSibling)
      between.push(n.querySelector('[aria-label="Attached images"]') ? "attached" : n.outerHTML);
    const h = hud?.getBoundingClientRect();
    const a = area?.getBoundingClientRect();
    return {
      count: huds.length,
      inFrame: frame?.hasAttribute("data-composer-frame") ?? false,
      first: frame?.firstElementChild === hud,
      between,
      gap: h && a ? a.top - h.bottom : Number.NaN,
      height: h?.height ?? Number.NaN,
    };
  });
  expect(at).toMatchObject({ count: 1, inFrame: true, first: true });
  expect(at.between.filter((n) => n !== "attached")).toEqual([]);
  expect(at.gap).toBeGreaterThanOrEqual(0);
  if (row) expect(at.height).toBeLessThanOrEqual(33);
}

// The smallest PNG: one transparent pixel.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const CONVERSATION = {
  messages: [
    {
      role: "user",
      text: Array.from({ length: 14 }, (_, i) => `Plan line ${i + 1}`).join("\n"),
      at: "2026-10-08T08:59:00.000Z",
    },
    {
      role: "user",
      text: "Can you review the login?",
      at: "2026-10-08T09:00:00.000Z",
      images: [{ line: "12345678-1234-4123-8123-123456789abc", n: 0, mime: "image/png" }],
    },
    {
      role: "user",
      text: "Reply to the room\nwith one line",
      at: "2026-10-08T09:00:01.000Z",
      from: "courier",
    },
    {
      role: "assistant",
      text: "Reading.\n\nIt fails on **line 23**.",
      at: "2026-10-08T09:00:05.000Z",
      earlier: 3,
      steps: [
        { type: "text", text: "Reading." },
        { type: "thinking" },
        { type: "tool", name: "Read", summary: "login.ts", state: "ok" },
        { type: "tool", name: "Read", summary: "token.ts", state: "ok" },
        {
          type: "tool",
          name: "Bash",
          summary: "Run the tests",
          state: "error",
          error: "1 fail\nexpected 2",
        },
        { type: "text", text: "It fails on **line 23**." },
      ],
    },
  ],
};

test("a desktop agent tile reads its conversation, writes from the composer and flips to the terminal", async ({
  page,
  request,
}) => {
  // The tile alone, whatever an earlier run left in the Deck: among other tiles it would be
  // too small to read.
  await resetWorkspace(request);
  const created = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  const id = (await created.json()).terminal.id as string;
  const made = [id];
  let asks: string | null = null;
  let ask: unknown;
  // The tile's name: a change of it shows that the page drew a new read of the list.
  let name: string | undefined;
  try {
    await page.route("**/api/terminals", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({
        response,
        json: {
          ...data,
          terminals: data.terminals.map((t: { id: string }) =>
            t.id === id
              ? {
                  ...t,
                  harness: "claude",
                  ...(name ? { name } : {}),
                  agent: { sessionId: null, state: "needs_you", asks, ...(ask ? { ask } : {}) },
                }
              : t,
          ),
        },
      });
    });
    await page.route(new RegExp(`/api/agents/${id}/conversation\\?steps=1$`), (route) =>
      route.fulfill({ json: CONVERSATION }),
    );
    await page.route(
      new RegExp(`/api/agents/${id}/images/12345678-1234-4123-8123-123456789abc/0$`),
      (route) => route.fulfill({ contentType: "image/png", body: PNG }),
    );
    // Dictation is set up, and the microphone is a spy: what matters is that the keys ask for it.
    await page.addInitScript(() => {
      const w = window as unknown as { micAsks: number };
      w.micAsks = 0;
      navigator.mediaDevices.getUserMedia = async () => {
        w.micAsks++;
        throw new DOMException("denied", "NotAllowedError");
      };
    });
    await page.route("**/api/voice", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), configured: true } });
    });
    await page.route("**/api/voice/warm", (route) => route.fulfill({ json: {} }));
    await page.goto(`/terminals?t=${id}`);
    const tile = page.locator(`section[data-terminal-id="${id}"]`);
    await waitReady(tile, id);
    // A terminal opens on its screen; Read is one click away.
    await tile.getByRole("button", { name: "Read the conversation" }).click();

    // Posts, and the answer's steps between its words: two reads as one row, the failure open.
    const reader = tile.locator("[data-conversation]");
    const mine = reader.getByRole("article", { name: "You" });
    await expect(mine.last()).toContainText("review the login");
    // The image the user attached, from the transcript, under the words.
    const thumb = mine.last().getByRole("button", { name: "View image 1 larger" });
    await expect(thumb).toBeVisible();
    await expect
      .poll(() => thumb.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(1);
    // A long post shows its first lines; Show all opens the rest.
    const plan = mine.first();
    const clipped = () => plan.locator("p").evaluate((e) => e.scrollHeight > e.clientHeight + 1);
    expect(await clipped()).toBe(true);
    await plan.getByRole("button", { name: "Show all" }).click();
    await expect(plan.getByRole("button", { name: "Show less" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(await clipped()).toBe(false);
    const answer = reader.getByRole("article", { name: "Claude" });
    await expect(answer.getByText("3 earlier steps")).toBeVisible();
    // Redacted thinking above completed tool boxes hides the orphan header.
    await expect(answer.getByText("Thinking")).toHaveCount(0);
    await expect(answer.getByText("Read 2 files")).toBeVisible();
    // A plugin's message is one line that opens, never a post of the user's.
    const plugin = reader.getByRole("article", { name: "From courier" });
    await expect(plugin).toContainText("Reply to the room");
    await expect(mine).toHaveCount(2);
    await expect(answer.locator("strong")).toHaveText("line 23");
    const failed = answer.locator("details").filter({ hasText: "Run the tests" });
    await failed.locator("summary").click();
    await expect(failed).toContainText("expected 2");
    await page.screenshot({ path: test.info().outputPath("reader.png") });

    // Keys typed while reading go to the composer, never to the terminal underneath.
    const box = tile.getByRole("textbox", { name: "Message to Claude" });
    const send = tile.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeDisabled();
    await box.click();
    await page.keyboard.type("echo reader-$((2+3))");
    expect(await screenText(page.request, id)).not.toContain("reader-");
    await expect(send).toBeEnabled();
    await page.keyboard.press("Enter");
    await expect.poll(() => screenText(page.request, id)).toContain("reader-5");
    await expect(box).toHaveValue("");

    // An image waits in the strip above the box; ✕ takes it off.
    const file = tile.locator("form[data-composer] input[type=file]");
    const strip = tile.getByRole("list", { name: "Attached images" });
    // Waits for the thumbnail itself: an upload's placeholder is a list item too.
    const attach = async () => {
      await file.setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: PNG });
      await expect(
        strip.getByRole("button", { name: "View attached image 1 larger" }),
      ).toBeVisible();
    };
    await attach();
    await expect(strip.getByRole("listitem")).toHaveCount(1);
    await expect(box).toHaveValue("");
    await hudOverBox(tile);
    await tile.getByRole("button", { name: "Remove attached image 1" }).click();
    await expect(strip).toBeHidden();
    // A refused image stops the Send: the strip and the words stay, nothing reaches the terminal.
    await page.route(`**/api/terminals/${id}/bring`, (route) =>
      route.fulfill({ status: 409, json: { error: "busy", detail: "the terminal is busy" } }),
    );
    await attach();
    await expect(strip.getByRole("listitem")).toHaveCount(1);
    await box.fill("echo with-image");
    await box.press("Enter");
    await expect(
      tile.getByRole("status").filter({ hasText: "Could not paste the image" }),
    ).toBeVisible();
    await expect(box).toHaveValue("echo with-image");
    await expect(strip.getByRole("listitem")).toHaveCount(1);
    expect(await screenText(page.request, id)).not.toContain("with-image");
    // Accepted: the image's path goes first, then the words with Enter, and both empty.
    await page.unroute(`**/api/terminals/${id}/bring`);
    await box.press("Enter");
    await expect.poll(() => screenText(page.request, id)).toMatch(/\.png'? echo with-image/);
    await expect(box).toHaveValue("");
    await expect(strip).toBeHidden();
    // Typed but the words refused: the path is the prompt's now, so the strip lets it go and
    // the words stay for another Send, which finishes the line.
    await page.route(`**/api/terminals/${id}/send`, (route) =>
      route.fulfill({ status: 409, json: { error: "busy", detail: "the terminal is busy" } }),
    );
    await attach();
    await expect(strip.getByRole("listitem")).toHaveCount(1);
    await box.fill("echo send-refused");
    await box.press("Enter");
    await expect(tile.getByRole("status").filter({ hasText: "Could not send" })).toBeVisible();
    await expect(strip).toBeHidden();
    await expect(box).toHaveValue("echo send-refused");
    // One more image before the retry: it goes after a space, never glued to the first path.
    await page.unroute(`**/api/terminals/${id}/send`);
    await attach();
    await box.press("Enter");
    // Two paths with a space between them; the lines are joined because the screen wraps paths.
    await expect
      .poll(async () => (await screenText(page.request, id)).replaceAll("\n", ""))
      .toMatch(/\.png'? '?\/\S+\.png'? echo send-refused/);
    await expect(strip).toBeHidden();
    await expect(box).toHaveValue("");
    await noClippedControls(page);

    // Holding ⌃⌘ dictates from anywhere in the tile, not only with the box focused: after a
    // click on a post the keys still open the microphone.
    await answer.getByText("It fails on").click();
    await expect(box).not.toBeFocused();
    await page.keyboard.down("Control");
    await page.keyboard.down("Meta");
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { micAsks: number }).micAsks))
      .toBeGreaterThan(0);
    await page.keyboard.up("Meta");
    await page.keyboard.up("Control");

    // One button flips to the terminal and back; the tile keeps the view it was left on.
    await tile.getByRole("button", { name: "Show the terminal" }).click();
    await expect(reader).toHaveCount(0);
    await page.reload();
    await waitReady(tile, id);
    await expect(tile.locator("[data-conversation]")).toHaveCount(0);
    await tile.getByRole("button", { name: "Read the conversation" }).click();
    await expect(reader).toBeVisible();
    // The press lands in the message box, not on the terminal left inert underneath.
    await expect(box).toBeFocused();

    // A permission is a card at the end of the conversation, read from Claude's dialog on the
    // screen: a button per option answers with the dialog's keys. Send waits meanwhile.
    asks = "permission";
    const dialog = [
      "─".repeat(50),
      " Bash command",
      " Clean the build",
      "╌".repeat(50),
      " │ rm -rf dist",
      "╌".repeat(50),
      " Rule Bash(rm -rf *) from user settings says to ask.",
      "",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
    ].join("\n");
    await page.route(`**/api/terminals/${id}/text`, (route) =>
      route.fulfill({ json: { text: dialog, seq: 1, state: "running" } }),
    );
    const keys: string[] = [];
    let lose: string | null = "down";
    await page.route(`**/api/terminals/${id}/send`, async (route) => {
      const body = route.request().postDataJSON() as { keys?: string[] };
      if (!body.keys) return route.continue();
      if (lose && body.keys.includes(lose))
        return route.fulfill({ status: 500, json: { error: "internal" } });
      keys.push(...body.keys);
      return route.fulfill({ json: { sent: true, seq: 0 } });
    });
    await page.reload();
    // Read comes back on this tile after the reload, with the terminal hidden under it: the
    // reader is what there is to wait for.
    await expect(reader).toBeVisible();
    const card = reader.getByRole("region", { name: "Claude asks permission" });
    await expect(card).toBeInViewport();
    await expect(card.getByText("Clean the build")).toBeVisible();
    await expect(card.locator("pre")).toHaveText("rm -rf dist");
    await expect(card).not.toContainText("/permissions");
    await page.screenshot({ path: test.info().outputPath("permission.png") });
    // An arrow that fails stops the answer: Enter alone would pick "Yes", not what was asked.
    const no = card.getByRole("button", { name: "No", exact: true });
    await no.click();
    await expect(card.getByRole("alert")).toContainText("Could not answer");
    expect(keys).toEqual([]);
    await expect(no).toBeEnabled();
    lose = null;
    await no.click();
    await expect.poll(() => keys).toEqual(["down", "enter"]);
    await expect(card.getByRole("button", { name: "Yes", exact: true })).toBeDisabled();
    await box.fill("yes");
    await expect(send).toBeDisabled();

    // A question half answered stays so when the server restarts: the hook asks again under a
    // new id, and the panel must not go back to its first step.
    const options = [
      { label: "Alpha", description: "" },
      { label: "Beta", description: "" },
    ];
    const questions = ["First?", "Second?"].map((question) => ({
      question,
      header: "",
      multiSelect: false,
      options,
    }));
    asks = "question";
    ask = { kind: "question", id: "ask-1", key: "same", questions };
    const answered: string[] = [];
    await page.route("**/api/agent-asks/*/answer", (route) => {
      answered.push(new URL(route.request().url()).pathname);
      return route.fulfill({ json: { ok: true } });
    });
    await page.reload();
    await expect(reader).toBeVisible();
    const panel = reader.getByRole("region", { name: "Claude asks", exact: true });
    await panel.getByRole("button", { name: /Alpha/ }).click();
    await expect(panel.getByText("2 of 2")).toBeVisible();
    const reread = async (as: string) => {
      name = as;
      await drawn(request, tile, made, as);
    };
    // A server restart: the agent still asks, but the list comes without the question until
    // the hook asks again, under a new id.
    ask = undefined;
    await reread("no ask");
    await expect(panel).toBeHidden();
    ask = { kind: "question", id: "ask-2", key: "same", questions };
    await reread("asked again");
    await expect(panel.getByText("2 of 2")).toBeVisible();
    // The answer goes to the ask as it stands now.
    await panel.getByRole("button", { name: /Beta/ }).click();
    await expect.poll(() => answered).toEqual(["/api/agent-asks/ask-2/answer"]);

    // In a half-height tile the question takes the room it needs: its four options and
    // "Other…" without a scroll of its own; the conversation keeps a few lines above it.
    // 1600 wide: the e2e status bar (Connect links, Update PC) keeps one row there; at 1514 it
    // takes two since the quota bars came back, and the test is about the card's room.
    await page.setViewportSize({ width: 1600, height: 620 });
    const four = [1, 2, 3, 4].map((n) => ({
      label: `Option ${n}`,
      description: `What option ${n} does, said in a full sentence.`,
    }));
    ask = {
      kind: "question",
      id: "ask-3",
      key: "four",
      questions: [{ question: "Which one?", header: "", multiSelect: false, options: four }],
    };
    await reread("four options");
    await expect(panel.getByRole("button", { name: "Other…" })).toBeVisible();
    await expect
      .poll(() => panel.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeLessThanOrEqual(1);
    const log = await reader.locator("[data-log]").boundingBox();
    expect(log?.height ?? 0).toBeGreaterThanOrEqual(60);
    await hudOverBox(tile);
  } finally {
    await removeTerminals(request, made);
  }
});

// The reader's controls for a Claude terminal: its permission mode, read from the footer of
// its screen and changed with Shift+Tab one press at a time; Interrupt; the commands after a "/";
// the model of its last answer. The screen is a fixture whose footer follows the keys sent.
test("the reader's controls change the mode, stop the agent and send a command, never onto a dialog", async ({
  page,
  request,
}) => {
  await resetWorkspace(request);
  const created = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  const id = (await created.json()).terminal.id as string;
  const made = [id];
  let harness = "claude";
  let agent: Record<string, unknown> = { sessionId: null, state: "needs_you", asks: null };
  let name: string | undefined;
  // What a restart with another model leaves in the terminal's row.
  let row: Record<string, unknown> = {};
  const restarts: unknown[] = [];
  // A restart the test holds open, to act while the model is being changed.
  let restartHeld: Promise<void> | undefined;
  // What the session's last /context reported, once it ran one.
  let context: Record<string, unknown> | undefined;
  // What the conversation's route says of the turn: Claude's model, or a Codex rollout's.
  let said: Record<string, unknown> = { model: "claude-opus-5-5", effort: "medium" };
  let reports = true;
  const CYCLE = ["manual mode", "accept edits", "plan mode", "bypass permissions", "auto mode"];
  let at = 4;
  // A turn that starts at the first key of a walk (a message from another session lands).
  let turnStarts = false;
  // What Claude's own prompt box holds, and the text it gives back when an Esc stops its turn
  // before it answered.
  let boxed = "";
  let givesBack = "";
  let idleIn = 0;
  const sent: { keys?: string[]; text?: string; enter?: boolean }[] = [];
  const keysSent = (key: string) => sent.filter((b) => b.keys?.includes(key)).length;
  try {
    await page.route("**/api/terminals", async (route) => {
      if (idleIn > 0 && --idleIn === 0) agent = { sessionId: null, state: "needs_you", asks: null };
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({
        response,
        json: {
          ...data,
          terminals: data.terminals.map((t: { id: string }) =>
            t.id === id ? { ...t, harness, ...(name ? { name } : {}), agent, ...row } : t,
          ),
        },
      });
    });
    await page.route(new RegExp(`/api/agents/${id}/conversation\\?steps=1$`), (route) =>
      route.fulfill({
        json: { ...CONVERSATION, ...said, context },
      }),
    );
    await page.route(`**/api/terminals/${id}/restart`, async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      restarts.push(body);
      await restartHeld;
      // The same session resumed: started now, with the pick in its row, back in bypass.
      row = { ...body, startedAt: new Date().toISOString() };
      at = 3;
      return route.fulfill({ json: { terminal: {} } });
    });
    await page.route(`**/api/agents/${id}/commands`, (route) =>
      route.fulfill({
        json: {
          commands: [
            { name: "deep-research", hint: "Researches a question with sources." },
            { name: "dev-workflow", hint: "Applies the development loop." },
            // The worst a real folder gives: a long name, and a hint at its limit.
            {
              name: "vercel-react-view-transitions-shared-element-animations",
              hint: "Guide for implementing smooth, native-feeling animations with the View Transition API: page transitions, shared elements, list reorder, directional ones.",
            },
          ],
        },
      }),
    );
    await page.route(`**/api/terminals/${id}/text`, (route) =>
      route.fulfill({
        json: {
          text: [
            "─".repeat(40),
            `❯ ${boxed}`,
            "─".repeat(40),
            `  ⏵⏵ ${CYCLE[at]} on (shift+tab to cycle)`,
          ].join("\n"),
          seq: 1,
          state: "running",
        },
      }),
    );
    await page.route(`**/api/terminals/${id}/send`, (route) => {
      const body = route.request().postDataJSON() as (typeof sent)[number];
      sent.push(body);
      if (body.keys?.includes("shift-tab")) {
        at = (at + 1) % CYCLE.length;
        if (turnStarts) agent = { sessionId: null, state: "working", asks: null };
      }
      if (body.keys?.includes("esc") && givesBack) {
        boxed = givesBack;
        // Its state says so later than its screen: two reads of the list on.
        idleIn = 2;
      }
      if (body.keys?.includes("ctrl-c")) boxed = "";
      if (body.text === "/context" && reports)
        context = {
          at: new Date().toISOString(),
          model: "claude-opus-5-5",
          used: "49.2k",
          total: "120k",
          percent: 41,
          rows: [
            { name: "System prompt", tokens: "5k", percent: 4.2 },
            { name: "Messages", tokens: "10.1k", percent: 8.4 },
          ],
        };
      return route.fulfill({ json: { sent: true, seq: 0 } });
    });
    await page.goto(`/terminals?t=${id}`);
    const tile = page.locator(`section[data-terminal-id="${id}"]`);
    await waitReady(tile, id);
    // A terminal opens on its screen; Read is one click away.
    await tile.getByRole("button", { name: "Read the conversation" }).click();
    const reader = tile.locator("[data-conversation]");
    const box = tile.locator("[data-composer] textarea");
    // The mode is a pill named by the mode it shows; its menu walks there.
    const mode = tile.getByRole("button", { name: /^Permission mode: / });
    const modeIs = (label: string) =>
      expect(mode).toHaveAccessibleName(`Permission mode: ${label}`);
    const pick = async (label: string) => {
      await mode.click();
      const menu = page.getByRole("menu");
      await expect(menu.getByText("Each pick steps there with Shift+Tab")).toBeVisible();
      await menu.getByRole("menuitemradio", { name: new RegExp(`^${label}`) }).click();
      await expect(menu).toHaveCount(0);
    };
    const stop = tile.getByRole("button", { name: "Interrupt", exact: true });

    // The mode the screen says, the model of the last answer, and no Interrupt for an idle agent.
    await modeIs("Auto");
    // The model opens the hud's session, over the box, as in the terminal.
    const model = tile.locator("[data-hud]").getByRole("button", { name: "Opus 5.5 · medium" });
    await expect(model).toBeVisible();
    await expect(tile.locator('[data-hud-section="session"]')).toHaveAccessibleName("Session");
    expect(await top(model)).toBeLessThan(await top(box));
    await expect(stop).toHaveCount(0);
    await noClippedControls(page);

    // A pick walks the cycle to it, one Shift+Tab at a time: auto, manual, accept edits, plan.
    // A turn that starts on the way does not strand it in a mode between.
    turnStarts = true;
    await pick("Plan");
    await modeIs("Plan");
    // Plan tints its tab and the box's frame.
    await expect(mode).toHaveClass(/--term-plan/);
    await expect(tile.locator("[data-composer-frame]")).toHaveClass(/--term-plan/);
    expect(sent).toEqual([
      { keys: ["shift-tab"] },
      { keys: ["shift-tab"] },
      { keys: ["shift-tab"] },
    ]);
    await expect(tile.getByText("Mode: Plan.")).toBeVisible();
    turnStarts = false;
    agent = { sessionId: null, state: "needs_you", asks: null };
    name = "free after the walk";
    await drawn(request, tile, made, name);
    // Shift+Tab is one step, as in the terminal: from the box, empty or with text written
    // (which stays), and the box keeps the focus.
    await box.click();
    await page.keyboard.press("Shift+Tab");
    await modeIs("Bypass");
    // Amber is a wait's: bypass is said by its word and icon, the pill and the frame neutral.
    await expect(mode).not.toHaveClass(/--warn/);
    await expect(tile.locator("[data-composer-frame]")).not.toHaveClass(/--warn/);
    await expect(box).toBeFocused();
    expect(keysSent("shift-tab")).toBe(4);
    await box.fill("hello");
    await page.keyboard.press("Shift+Tab");
    await modeIs("Auto");
    await expect(box).toBeFocused();
    await expect(box).toHaveValue("hello");
    expect(keysSent("shift-tab")).toBe(5);
    // From the conversation's text too: a click on a post gives the reader the focus.
    await reader.getByText("It fails on").click();
    await expect(box).not.toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await modeIs("Manual");
    expect(keysSent("shift-tab")).toBe(6);
    // On a control it stays the way back to the one before, and sends nothing.
    await mode.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(mode).not.toBeFocused();
    expect(keysSent("shift-tab")).toBe(6);
    await box.fill("");

    // A "/" lists Claude's commands and the user's skills; the word narrows it, Tab completes,
    // Esc closes, Enter sends the command and empties the box.
    await box.fill("/");
    const list = tile.getByRole("listbox", { name: "Commands" });
    await expect(list.getByRole("option")).toHaveCount(8);
    await page.screenshot({ path: test.info().outputPath("controls.png") });
    // At the narrowest tile the long name is cut, never scrolled sideways, and every control
    // of the row under the box stays inside it.
    const narrow = await page.addStyleTag({
      content: `section[data-terminal-id="${id}"] [data-conversation] { right: auto; width: 290px; }`,
    });
    await box.fill("/vercel");
    await expect(list.getByRole("option")).toHaveCount(1);
    expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    const outside = await tile.locator("[data-reader-controls]").evaluate((row) => {
      const edge = row.getBoundingClientRect().right + 1;
      return [...row.querySelectorAll("button, select")]
        .filter((n) => n.getBoundingClientRect().right > edge)
        .map((n) => n.textContent?.slice(0, 30));
    });
    expect(outside).toEqual([]);
    await noClippedControls(page);
    if (process.env.AOS_SHOTS)
      await tile.screenshot({ path: `${process.env.AOS_SHOTS}/controls-narrow.png` });
    await narrow.evaluate((el) => (el as Element).remove());
    await box.fill("/");
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(box).toHaveValue("/");
    await page.keyboard.type("dee");
    await expect(list.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(box).toHaveValue("/deep-research ");
    await expect(list).toHaveCount(0);
    await box.fill("/dev");
    await expect(list.getByRole("option", { selected: true })).toContainText("/dev-workflow");
    await page.keyboard.press("Enter");
    await expect.poll(() => sent.at(-1)).toEqual({ text: "/dev-workflow", enter: true });
    await expect(box).toHaveValue("");

    // At work. Its own permission through the hook can be on its screen before its state says
    // it asks, and before the page knows: Interrupt reads the state again and sends no Esc
    // there, where it would be a "no".
    const held = (sub: string | null) => ({
      sessionId: null,
      state: "working",
      asks: null,
      permits: [
        {
          id: "p1",
          tool: "Bash",
          lead: "List",
          code: "ls",
          clipped: false,
          sub,
          askId: "",
        },
      ],
    });
    agent = { sessionId: null, state: "working", asks: null };
    name = "at work";
    await drawn(request, tile, made, name);
    await expect(stop).toBeVisible();
    agent = held(null);
    await stop.click();
    await expect(tile.getByText("Nothing was sent: it is waiting for your answer.")).toBeVisible();
    expect(keysSent("esc")).toBe(0);
    // Once the page knows, there is no Interrupt to press.
    name = "own permission";
    await drawn(request, tile, made, name);
    await expect(stop).toHaveCount(0);

    // Interrupt sends one Esc, and a second press right after sends no other (two open Claude's
    // rewind menu). A command of Claude's own waits until it is free.
    agent = { sessionId: null, state: "working", asks: null };
    name = "at work again";
    await drawn(request, tile, made, name);
    await stop.click();
    await expect(stop).toHaveAttribute("aria-disabled", "true");
    await stop.click();
    expect(keysSent("esc")).toBe(1);
    const texts = () => sent.filter((b) => b.text).length;
    const before = texts();
    await box.fill("/clear");
    await page.keyboard.press("Enter");
    await expect(tile.getByText("/clear runs when Claude is free")).toBeVisible();
    expect(texts()).toBe(before);
    await box.fill("");

    // A pick would walk through the modes between, bypass among them, under a turn at work:
    // refused, and nothing is sent. One step stays Claude's own key, and says where it landed.
    await pick("Plan");
    const atWork = tile.getByText("Claude is at work: pick the mode when it is free");
    await expect(atWork).toBeVisible();
    expect(keysSent("shift-tab")).toBe(6);
    // Said only while it is true: gone once the turn is over.
    agent = { sessionId: null, state: "needs_you", asks: null };
    name = "turn over";
    await drawn(request, tile, made, name);
    await expect(atWork).toHaveCount(0);
    // And it does not come back with the next turn, which refused nothing.
    agent = { sessionId: null, state: "working", asks: null };
    name = "next turn";
    await drawn(request, tile, made, name);
    await expect(stop).toBeVisible();
    await expect(atWork).toHaveCount(0);
    await box.click();
    await page.keyboard.press("Shift+Tab");
    await modeIs("Accept edits");
    await expect(tile.getByText("Mode: Accept edits.")).toBeVisible();
    expect(keysSent("shift-tab")).toBe(7);

    // A subagent's permission that opened since the page drew the list: the step reads the
    // state again and sends nothing; then the mode is off until it is answered.
    agent = held("scout");
    await page.keyboard.press("Shift+Tab");
    await expect(tile.getByText("It asks something: answer that first.")).toBeVisible();
    expect(keysSent("shift-tab")).toBe(7);
    // Off, it keeps the focus in the tile and opens no menu.
    await expect(mode).toHaveAttribute("aria-disabled", "true");
    // Forced: Playwright waits on an aria-disabled control, as a hand would not.
    await mode.click({ force: true });
    await expect(page.getByRole("menu")).toHaveCount(0);

    // Free again: /model opens the reader's own menu and sends nothing. A pick is applied by
    // resuming the session with it, once, and the mode it had is walked back to.
    agent = { sessionId: null, state: "needs_you", asks: null };
    name = "free";
    await drawn(request, tile, made, name);
    const atBefore = at;
    expect(atBefore).not.toBe(3);
    const commandsSent = () => sent.filter((b) => b.text !== undefined).length;
    const textsBefore = commandsSent();
    await box.fill("/mod");
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitemradio", { name: "Opus" })).toBeChecked();
    await expect(menu.getByRole("menuitemradio", { name: "medium" })).toBeChecked();
    await expect(menu.getByRole("menuitem", { name: "Apply" })).toBeDisabled();
    await menu.getByRole("menuitemradio", { name: "Sonnet" }).click();
    await menu.getByRole("menuitemradio", { name: "low" }).click();
    expect(restarts).toEqual([]);
    let release = () => {};
    restartHeld = new Promise((resolve) => {
      release = resolve;
    });
    await menu.getByRole("menuitem", { name: "Apply" }).click();
    await expect.poll(() => restarts).toEqual([{ model: "sonnet", effort: "low" }]);
    // While the model changes, a message waits: it would start a turn in a mode between.
    await box.fill("a message meanwhile");
    await page.keyboard.press("Enter");
    await expect(
      tile.getByText("Another change is under way here: nothing was sent."),
    ).toBeVisible();
    expect(commandsSent()).toBe(textsBefore);
    await box.fill("");
    // The window attaches again once the restart answers: its socket saw the old process end,
    // and without a new attach this box stays off.
    let attaches = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith(`/api/terminals/${id}/attach`)) attaches++;
    });
    release();
    await expect.poll(() => attaches).toBeGreaterThan(0);
    // The pick shows at once, before any answer with it, and the mode is the one before.
    const hudBar = tile.locator("[data-hud]");
    await expect(hudBar.getByRole("button", { name: "Sonnet · low" })).toBeVisible({
      timeout: 15_000,
    });
    await expect.poll(() => at, { timeout: 15_000 }).toBe(atBefore);
    await modeIs(["Manual", "Accept edits", "Plan", "Bypass", "Auto"][atBefore] as string);
    expect(commandsSent()).toBe(textsBefore);
    await expect(reader).toBeVisible();
    // At work, the menu does not open and nothing restarts.
    agent = { sessionId: null, state: "working", asks: null };
    name = "busy for the model";
    await drawn(request, tile, made, name);
    await hudBar.getByRole("button", { name: "Sonnet · low" }).click({ force: true });
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(
      tile
        .getByRole("status")
        .filter({ hasText: "The model changes when Claude is free; nothing was sent." }),
    ).toBeVisible();
    expect(restarts).toHaveLength(1);
    agent = { sessionId: null, state: "needs_you", asks: null };
    name = "free for commands";
    await drawn(request, tile, made, name);

    // /context is drawn here as a card, from what Claude reported, and closes.
    await box.fill("/context");
    await page.keyboard.press("Enter");
    const card = tile.locator("[data-context-card]");
    await expect(card).toContainText("49.2k / 120k · 41 %");
    await expect(card).toContainText("System prompt");
    await expect(card).toContainText("10.1k");
    await expect(reader).toBeVisible();
    await card.getByRole("button", { name: "Close the context breakdown" }).click();
    await expect(card).toHaveCount(0);
    // Compact is one press; Clear asks first, and a "no" sends nothing.
    await tile.getByRole("button", { name: "Compact", exact: true }).click();
    await expect.poll(() => sent.at(-1)).toEqual({ text: "/compact", enter: true });
    const clearDialog = page.getByRole("dialog", { name: "New conversation…" });
    await tile.getByRole("button", { name: "New conversation…", exact: true }).click();
    await expect(clearDialog).toBeVisible();
    await clearDialog.getByRole("button", { name: "Cancel" }).click();
    expect(sent.at(-1)).toEqual({ text: "/compact", enter: true });
    await tile.getByRole("button", { name: "New conversation…", exact: true }).click();
    await expect(clearDialog).toBeVisible();
    await clearDialog.getByRole("button", { name: "New conversation…", exact: true }).click();
    await expect.poll(() => sent.at(-1)).toEqual({ text: "/clear", enter: true });
    // From the "/" list too: Clear asks first.
    const cleared = sent.length;
    await box.fill("/clear");
    await page.keyboard.press("Enter");
    await expect(clearDialog).toBeVisible();
    await clearDialog.getByRole("button", { name: "Cancel" }).click();
    expect(sent.length).toBe(cleared);
    // Typed whole and sent another way, it asks all the same: Esc shuts the list, then Enter; Tab
    // takes the command with a space, then Enter; the Send button. A "no" sends nothing and keeps
    // the text.
    for (const how of ["Escape", "Tab", "button"] as const) {
      if (how === "button") {
        await box.fill("/clear");
        await page.keyboard.press("Escape");
        await tile.getByRole("button", { name: "Send", exact: true }).click();
      } else {
        await box.fill(how === "Tab" ? "/cle" : "/clear");
        await page.keyboard.press(how);
        await page.keyboard.press("Enter");
      }
      await expect(clearDialog, how).toBeVisible();
      await clearDialog.getByRole("button", { name: "Cancel" }).click();
      expect(sent.length, how).toBe(cleared);
      await expect(box, how).toHaveValue(/^\/clear\s*$/);
    }
    await page.keyboard.press("Enter");
    await expect(clearDialog).toBeVisible();
    await clearDialog.getByRole("button", { name: "New conversation…", exact: true }).click();
    await expect.poll(() => sent.length).toBe(cleared + 1);
    expect(sent.at(-1)).toEqual({ text: "/clear", enter: true });
    await box.fill("");
    // Text in Claude's own box would go with the command: nothing is sent, and it is said.
    boxed = "half a thought";
    await tile.getByRole("button", { name: "Compact", exact: true }).click();
    await expect(tile.getByText("/compact was not sent")).toBeVisible();
    expect(sent.at(-1)).toEqual({ text: "/clear", enter: true });
    boxed = "";
    // In a narrow box the two leave the row for "More", which keeps them one press away.
    const narrowBox = await page.addStyleTag({
      content: `section[data-terminal-id="${id}"] [data-conversation] { right: auto; width: 290px; }`,
    });
    await expect(tile.getByRole("button", { name: "Compact", exact: true })).toBeHidden();
    await tile.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Compact" }).click();
    await expect.poll(() => sent.at(-1)).toEqual({ text: "/compact", enter: true });
    await narrowBox.evaluate((node) => (node as Element).remove());
    // A report that never comes is not replaced by an old one: the terminal shows it.
    reports = false;
    await box.fill("/context");
    await page.keyboard.press("Enter");
    await expect(reader).toHaveCount(0, { timeout: 15_000 });
    await tile.getByRole("button", { name: "Read the conversation" }).click();
    await expect(reader).toBeVisible();
    await expect(card).toHaveCount(0);

    // Interrupted before it answered, Claude puts the message back in its own box, where the
    // next one sent would follow it: one Ctrl+C empties that box and the words return here.
    await box.fill("Fix teh typo in the README");
    await page.keyboard.press("Enter");
    await expect(box).toHaveValue("");
    agent = { sessionId: null, state: "working", asks: null };
    name = "answering";
    await drawn(request, tile, made, name);
    givesBack = "Fix teh typo in the README";
    const escs = keysSent("esc");
    await stop.click();
    await expect(box).toHaveValue("Fix teh typo in the README");
    await expect(tile.getByText("your message is back in the box")).toBeVisible();
    expect(keysSent("esc")).toBe(escs + 1);
    expect(keysSent("ctrl-c")).toBe(1);
    // Text there that this page did not send is left alone, and said.
    await box.fill("");
    agent = { sessionId: null, state: "working", asks: null };
    name = "answering again";
    await drawn(request, tile, made, name);
    givesBack = "words typed in the terminal";
    await stop.click();
    await expect(tile.getByText("Claude holds text in its own box")).toBeVisible();
    expect(keysSent("ctrl-c")).toBe(1);
    await expect(box).toHaveValue("");
    givesBack = "";
    boxed = "";

    // Codex: its keys and commands are not measured, so it gets no controls; its bar shows what
    // its rollout says (bypass only with no approvals and no sandbox, the model as Codex names
    // it, the context), and a question it asks with no hook is read here, answered there.
    harness = "codex";
    name = "as codex";
    said = {
      model: "gpt-x-codex",
      effort: "high",
      approval: "never",
      sandbox: "danger-full-access",
      contextPercent: 9,
    };
    agent = { sessionId: null, state: "needs_you", asks: "question", question: "Which database?" };
    await drawn(request, tile, made, name);
    await expect(tile.getByRole("textbox", { name: "Message to Codex" })).toBeVisible();
    await expect(mode).toHaveCount(0);
    await expect(stop).toHaveCount(0);
    const bar = tile.locator("[data-hud]");
    // The policy under the box, where Claude's mode is; the model and the figures in the strip.
    // Each piece carries its name for a screen reader ("Model: …").
    const policy = tile.locator("[data-composer]");
    await expect(policy).toContainText("Bypass");
    await expect(bar).not.toContainText("Bypass");
    await expect(bar).toContainText("Model: gpt-x-codex · high");
    await expect(bar).toContainText("9 %");
    await expect(
      tile.getByRole("status").filter({ hasText: "waiting for your answer in the terminal" }),
    ).toContainText("Which database?");
    // Another policy is said in Codex's own words, never as Claude's bypass.
    said = { ...said, approval: "on-request", sandbox: "workspace-write" };
    agent = { sessionId: null, state: "working", asks: null };
    name = "as codex again";
    await drawn(request, tile, made, name);
    await expect(policy).toContainText("Permission mode: on-request · workspace-write");
    await expect(policy).not.toContainText("Bypass");

    // agy reads its conversation too, with the plain box: no bar, no controls.
    harness = "agy";
    name = "as agy";
    await drawn(request, tile, made, name);
    await expect(tile.getByRole("textbox", { name: "Message to Antigravity" })).toBeVisible();
    await expect(tile.locator("[data-hud]")).toHaveCount(0);
    await expect(tile.getByText("It fails on").first()).toBeVisible();
  } finally {
    await removeTerminals(request, made);
  }
});

// What the user's mods and the other sessions put in a conversation, with the worst each can
// carry: a plan of 30 tasks, a comparison of four options, long names with no spaces.
const LONG = "Aleksandra-Wiśniewska-Kowalczyk/feature/reader-controls-and-mod-cards-that-never-end";
const tool = (name: string, detail: unknown, extra = {}) => ({
  type: "tool",
  name,
  summary: "",
  state: "ok",
  detail,
  ...extra,
});
const MODS = {
  messages: [
    {
      role: "user",
      text: `Use \`${LONG}\`.\n\n${Array.from({ length: 14 }, (_, i) => `- point ${i + 1}`).join("\n")}`,
      at: "2026-11-20T09:00:00.000Z",
      from: `@lead in ${LONG}`,
      fromKind: "room",
    },
    {
      role: "user",
      text: "Build done",
      at: "2026-11-20T09:00:01.000Z",
      from: "Background task",
      fromKind: "task",
    },
    {
      role: "assistant",
      text: "",
      at: "2026-11-20T09:00:05.000Z",
      steps: [
        {
          type: "text",
          text: "Router: dev-workflow sí (cambia cómo planifico), shadcn no.\n\nOn it.",
        },
        tool("progress", {
          kind: "tasks",
          tasks: Array.from({ length: 30 }, (_, i) => ({
            id: `t${i}`,
            title: i === 1 ? `Subtask ${LONG}` : i === 2 ? "" : `Task number ${i}`,
            ...(i % 5 ? { parent: "t0" } : {}),
            ...(i < 5
              ? { state: ["completed", "running", "blocked", "failed", "pending"][i] }
              : {}),
          })),
          more: 10,
        }),
        tool("show", {
          kind: "compare",
          title: "Where the mode is read from",
          options: ["The screen's footer", "The transcript", "A hook", LONG],
          topics: [
            {
              name: "Freshness",
              rows: [
                {
                  label: "After a key",
                  values: ["200 ms", "with the next message", "never", "unknown"],
                  best: 0,
                },
                { label: LONG, values: ["yes", "no", LONG, "no"] },
              ],
            },
          ],
          verdict: "**The screen**: the only one that changes with the key.",
        }),
        tool("show", {
          kind: "cards",
          title: "Slowest routes",
          items: [
            {
              name: `/api/${LONG}`,
              metric: "1,284.5 ms",
              badge: "p95",
              detail: "Three serial calls.",
            },
            { name: "/api/terminals", metric: "12 ms" },
          ],
        }),
        tool("show", {
          kind: "draft",
          title: "Commit message",
          label: "the commit message",
          subject: "Read the mode from the footer",
          body: `Body line.\n${LONG}\n${"More.\n".repeat(40)}`,
        }),
        tool("set", { kind: "effort", effort: "high", reason: "A risky migration." }),
        tool("actions", {
          kind: "links",
          title: "Open",
          items: [
            { label: "The docs", kind: "url", target: "https://example.com/docs" },
            { label: "Not a link", kind: "url", target: "javascript:alert(1)" },
            { label: "The reader", kind: "file", target: `web/${LONG}/reader.tsx:12` },
          ],
        }),
        tool("SendMessage", {
          kind: "message",
          via: "session",
          to: LONG,
          text: "Are you **done**?",
        }),
        tool(
          "Bash",
          { kind: "message", via: "room", to: "", text: "" },
          { state: "error", error: "no room" },
        ),
        { type: "text", text: "All sent.\n\nROBIN: Mods drawn; nothing waits on you." },
      ],
    },
  ],
};

test("the reader draws the mods' calls, messages between sessions and the ROBIN line, at any tile width", async ({
  page,
  request,
  context,
}) => {
  await resetWorkspace(request);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const created = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  const id = (await created.json()).terminal.id as string;
  try {
    await page.route("**/api/terminals", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({
        response,
        json: {
          ...data,
          terminals: data.terminals.map((t: { id: string }) =>
            t.id === id
              ? {
                  ...t,
                  harness: "claude",
                  agent: { sessionId: null, state: "needs_you", asks: null },
                }
              : t,
          ),
        },
      });
    });
    await page.route(new RegExp(`/api/agents/${id}/conversation\\?steps=1$`), (route) =>
      route.fulfill({ json: MODS }),
    );
    await page.goto(`/terminals?t=${id}`);
    const tile = page.locator(`section[data-terminal-id="${id}"]`);
    await waitReady(tile, id);
    // A terminal opens on its screen; Read is one click away.
    await tile.getByRole("button", { name: "Read the conversation" }).click();
    const reader = tile.locator("[data-conversation]");

    // A room's message is a bubble with its sender; a task's stays the row that opens.
    const peer = reader.getByRole("article", { name: `From @lead in ${LONG}` });
    await expect(peer.getByText("point 1", { exact: true })).toBeVisible();
    await expect(peer.getByRole("button", { name: "Show all" })).toBeVisible();
    await expect(reader.getByText("From a background task")).toBeVisible();

    // The router's note is one grey line; the ROBIN sentence closes the answer, out of its text.
    await expect(reader.getByText("Router", { exact: true })).toBeVisible();
    await expect(reader.getByText("On it.")).toBeVisible();
    await expect(reader.getByText("ROBIN", { exact: true })).toBeVisible();
    await expect(reader.getByText("Mods drawn; nothing waits on you.")).toBeVisible();
    await expect(reader.getByText("ROBIN:")).toHaveCount(0);

    // The plan: its first tasks, the rest on demand, a task without a title by its id.
    const plan = reader.getByRole("region", { name: "Plan" });
    await expect(plan.getByRole("listitem")).toHaveCount(8);
    await expect(plan.getByText("in progress")).toHaveCount(1);
    await expect(plan.getByText("t2", { exact: true })).toBeVisible();
    await plan.getByRole("button", { name: "Show all 30" }).click();
    await expect(plan.getByRole("listitem")).toHaveCount(30);
    await expect(plan.getByText("and 10 more")).toBeVisible();

    // The comparison is a table, its best value marked in words too.
    const compare = reader.getByRole("region", { name: "Comparison: Where the mode is read from" });
    await expect(compare.getByRole("columnheader", { name: "The transcript" })).toBeVisible();
    await expect(compare.getByRole("cell", { name: "Best: 200 ms" })).toBeVisible();
    await expect(compare.getByText("the only one that changes with the key")).toBeVisible();

    await expect(reader.getByRole("region", { name: "Cards: Slowest routes" })).toContainText(
      "1,284.5 ms",
    );
    await expect(reader.getByText("Effort set to high · A risky migration.")).toBeVisible();

    // A draft is taken whole with one button, and says so.
    const draft = reader.getByRole("region", { name: "Draft: Commit message" });
    await draft.getByRole("button", { name: "Copy the commit message" }).click();
    await expect(draft.getByRole("status")).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      "Read the mode from the footer\n\nBody line.",
    );

    // Only a web address opens from the links.
    const links = reader.getByRole("region", { name: "Links: Open" });
    await expect(links.getByRole("link")).toHaveCount(1);
    await expect(links.getByRole("link", { name: "The docs" })).toHaveAttribute(
      "href",
      "https://example.com/docs",
    );

    // What the agent sent: a bubble to its reader; one that failed, or whose words were in a
    // file, says so.
    await expect(reader.getByText(`To ${LONG}`)).toBeVisible();
    await expect(reader.getByText("Are you done?")).toBeVisible();
    await expect(reader.getByText("Not sent · To the room")).toBeVisible();
    await expect(
      reader.getByText("Its words were in a file this reader does not hold."),
    ).toBeVisible();
    await expect(reader.getByText("no room")).toBeVisible();

    // Nothing runs past the reader's edge, at the tile's widest and at its narrowest (290 px),
    // where each row of the comparison stacks under the names of the options.
    const scroller = reader.locator("> div.overflow-y-auto");
    const overflow = () => scroller.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await noClippedControls(page);

    // Scrolled up to read, a button takes the reader back to the end and leaves once there.
    const toEnd = reader.getByRole("button", { name: "Go to the end" });
    await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(toEnd).toHaveCount(0);
    await scroller.evaluate((el) => el.scrollTo(0, 0));
    await expect(toEnd).toBeVisible();
    await toEnd.click();
    await expect(toEnd).toHaveCount(0);
    expect(
      await scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
    ).toBeLessThan(40);
    if (process.env.AOS_SHOTS)
      await reader.screenshot({ path: `${process.env.AOS_SHOTS}/wide.png` });
    await page.addStyleTag({
      content: `section[data-terminal-id="${id}"] [data-conversation] { right: auto; width: 290px; }`,
    });
    await expect(compare.getByRole("columnheader")).toHaveCount(0);
    await expect(compare.getByRole("cell").getByText("The transcript").first()).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
    const wide = await reader.evaluate((el) =>
      [...el.querySelectorAll("*")]
        .filter((n) => n.getBoundingClientRect().right > el.getBoundingClientRect().right + 1)
        .map((n) => `${n.tagName} ${n.textContent?.slice(0, 30)}`),
    );
    expect(wide).toEqual([]);
    if (process.env.AOS_SHOTS) {
      for (const [name, part] of [
        ["narrow-plan", plan],
        ["narrow-compare", compare],
        ["narrow-draft", draft],
        ["narrow-peer", peer],
      ] as const) {
        await part.scrollIntoViewIfNeeded();
        await reader.screenshot({ path: `${process.env.AOS_SHOTS}/${name}.png` });
      }
      await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      await reader.screenshot({ path: `${process.env.AOS_SHOTS}/narrow-end.png` });
    }
  } finally {
    await removeTerminals(request, [id]);
  }
});

// A permission that came through the agent's hook: the card shows what the hook received, and
// answers the hook, never the terminal's keys.
test("a permission from the hook is answered in its card, with the text of a No sent only once the dialog left", async ({
  page,
  request,
}) => {
  // The tile alone, whatever an earlier run left in the Deck: among other tiles it would be
  // too small to read.
  await resetWorkspace(request);
  const created = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  const id = (await created.json()).terminal.id as string;
  const made = [id];
  const command = `rm -rf dist &&\n${Array.from({ length: 30 }, (_, i) => `echo step-${i + 1}`).join(" &&\n")}`;
  const permit = (pid: string, over: Record<string, unknown> = {}) => ({
    id: pid,
    tool: "Bash",
    lead: "Clean the build",
    code: command,
    clipped: false,
    sub: null,
    askId: `run-${pid}`,
    ...over,
  });
  const longTool = `mcp__${"atlassian_confluence_".repeat(9)}comments`.slice(0, 200);
  let asks: string | null = "permission";
  let ask: unknown;
  let permits: unknown[] = [permit("p-1")];
  let name: string | undefined;
  try {
    await page.route("**/api/terminals", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({
        response,
        json: {
          ...data,
          terminals: data.terminals.map((t: { id: string }) =>
            t.id === id
              ? {
                  ...t,
                  harness: "claude",
                  ...(name ? { name } : {}),
                  agent: {
                    sessionId: null,
                    state: "needs_you",
                    asks,
                    ...(ask ? { ask } : {}),
                    ...(permits.length ? { permits } : {}),
                  },
                }
              : t,
          ),
        },
      });
    });
    await page.route(new RegExp(`/api/agents/${id}/conversation\\?steps=1$`), (route) =>
      route.fulfill({ json: CONVERSATION }),
    );
    // Claude's own dialog is on the screen meanwhile: each read of it is the screen's card.
    const screenReads: number[] = [];
    await page.route(`**/api/terminals/${id}/text`, (route) => {
      screenReads.push(Date.now());
      return route.fulfill({
        json: {
          text: [
            " Bash command",
            " Clean the build",
            " Do you want to proceed?",
            " ❯ 1. Yes",
            "   2. No",
          ].join("\n"),
          seq: 1,
          state: "running",
        },
      });
    });
    const answers: { path: string; body: unknown; at: number }[] = [];
    let reply: { status: number; json: unknown } = { status: 200, json: { ok: true } };
    // The server holds the answer of a refused permission while Claude leaves its dialog.
    let held: Promise<void> | null = null;
    await page.route("**/api/agent-asks/*/answer", async (route) => {
      answers.push({
        path: new URL(route.request().url()).pathname,
        body: route.request().postDataJSON(),
        at: Date.now(),
      });
      await held;
      return route.fulfill(reply);
    });
    const sent: unknown[] = [];
    await page.route(`**/api/terminals/${id}/send`, (route) => {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ json: { sent: true, seq: 0 } });
    });
    await page.goto(`/terminals?t=${id}`);
    const tile = page.locator(`section[data-terminal-id="${id}"]`);
    await waitReady(tile, id);
    // A terminal opens on its screen; Read is one click away.
    await tile.getByRole("button", { name: "Read the conversation" }).click();
    const reader = tile.locator("[data-conversation]");
    const reread = async (as: string) => {
      name = as;
      await drawn(request, tile, made, as);
    };

    // The whole command, as the hook received it, and one card: not the screen's too.
    const cards = reader.getByRole("region", { name: /asks permission$/ });
    const card = reader.getByRole("region", { name: "Claude asks permission", exact: true });
    await expect(card).toBeInViewport();
    await expect(cards).toHaveCount(1);
    await expect(card.getByText("Clean the build")).toBeVisible();
    await expect(card.locator("pre")).toHaveText(command);
    expect(screenReads).toEqual([]);
    await noClippedControls(page);
    await page.screenshot({ path: test.info().outputPath("permit.png") });

    // Yes answers the hook with the permission alone: no input, no rules.
    await card.getByRole("button", { name: "Yes", exact: true }).click();
    await expect.poll(() => answers.length).toBe(1);
    expect(answers[0]?.path).toBe("/api/agent-asks/p-1/answer");
    expect(answers[0]?.body).toEqual({ permit: true });
    expect(sent).toEqual([]);
    // Claude's dialog stays up for a moment after the answer: the screen's card does not show
    // for it. A dialog still there a second later is another matter, and gets its card.
    permits = [];
    await reread("answered");
    await expect(card.locator('input[name="instead"]')).toHaveCount(0);
    await expect.poll(() => screenReads.length).toBeGreaterThan(0);
    expect((screenReads[0] ?? 0) - (answers[0]?.at ?? 0)).toBeGreaterThanOrEqual(900);
    asks = null;
    await reread("went on");
    await expect(cards).toHaveCount(0);

    // No with what to do instead: the words go as a message once the server saw the dialog go.
    asks = "permission";
    permits = [permit("p-2")];
    reply = { status: 200, json: { ok: true, left: true } };
    await reread("asks again");
    const instead = card.getByRole("textbox", { name: "With No: tell Claude what to do instead" });
    await instead.fill("Keep dist, clean only the cache");
    // The words outlive the card: the same permission back under a new id (a server restart),
    // known by the hook run that asks.
    permits = [permit("p-2b", { askId: "run-p-2" })];
    await reread("asked again");
    await expect(instead).toHaveValue("Keep dist, clean only the cache");
    let release = () => {};
    held = new Promise((done) => {
      release = done;
    });
    await card.getByRole("button", { name: "No, and send this" }).click();
    await expect.poll(() => answers.length).toBe(2);
    // The wait ended on the server, so the card goes while the answer is still held and the
    // dialog still up: the reader says it waits, and the screen's card stays away meanwhile.
    const reads = screenReads.length;
    permits = [];
    await reread("refused");
    // Its own status: the composer keeps one more, empty until it has something to say.
    const said = reader.locator("[data-instead]");
    await expect(said).toHaveRole("status");
    await expect(said).toContainText("Waiting for Claude to leave its dialog");
    await expect.poll(() => screenReads.length).toBeGreaterThan(reads);
    expect((screenReads[reads] ?? 0) - (answers[1]?.at ?? 0)).toBeGreaterThanOrEqual(900);
    expect(sent).toEqual([]);
    release();
    held = null;
    await expect
      .poll(() => sent)
      .toEqual([{ text: "Keep dist, clean only the cache", enter: true }]);
    await expect(said).toHaveCount(0);
    expect(answers[1]?.path).toBe("/api/agent-asks/p-2b/answer");
    expect(answers[1]?.body).toEqual({ permit: false });

    // The dialog was still up: nothing is typed, and the words wait in the composer.
    permits = [permit("p-3")];
    reply = { status: 200, json: { ok: true, left: false } };
    await reread("third");
    await instead.fill("Ask me first");
    await instead.press("Enter");
    const box = tile.getByRole("textbox", { name: "Message to Claude" });
    await expect(box).toHaveValue("Ask me first");
    await expect(said).toContainText("Not sent");
    expect(answers[2]?.body).toEqual({ permit: false });
    expect(sent).toHaveLength(1);
    // The line goes with the words: cleared from the box, or sent from it.
    await box.fill("");
    await expect(said).toHaveCount(0);

    // A browser that cannot keep them either: the line shows the words, until dismissed.
    permits = [permit("p-3b")];
    await reread("no storage");
    await page.evaluate(() => {
      const proto = Storage.prototype as Storage & { real?: Storage["setItem"] };
      proto.real = proto.setItem;
      proto.setItem = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
    });
    await instead.fill("Stop and tell me why");
    await instead.press("Enter");
    await expect(said).toContainText("could not keep your words: Stop and tell me why");
    await expect(box).toHaveValue("");
    expect(sent).toHaveLength(1);
    await page.evaluate(() => {
      const proto = Storage.prototype as Storage & { real?: Storage["setItem"] };
      if (proto.real) proto.setItem = proto.real;
    });
    await said.getByRole("button", { name: "Dismiss" }).click();
    await expect(said).toHaveCount(0);

    // Words left in a card that was answered in the terminal do not come back when the same
    // command is asked later: that is another permission.
    permits = [permit("p-4")];
    await reread("fourth");
    await instead.fill("Run only the reader tests");
    permits = [];
    asks = null;
    await reread("answered there");
    await expect(cards).toHaveCount(0);
    asks = "permission";
    permits = [permit("p-4b")];
    reply = { status: 409, json: { error: "ask_gone" } };
    await reread("asked later");
    await expect(instead).toHaveValue("");
    // Nor when the server restarts under that later ask: its hook run is not the one they
    // were written for.
    permits = [permit("p-4c", { askId: "run-p-4b" })];
    await reread("later, sent again");
    await expect(instead).toHaveValue("");
    // Answered first in the terminal: said so, not an error.
    await card.getByRole("button", { name: "No", exact: true }).click();
    await expect(card.getByRole("status")).toHaveText("Already answered in the terminal.");
    await expect(card.getByRole("button", { name: "No", exact: true })).toBeDisabled();

    // Cut at its limit: only its start is here, so it can be refused but not allowed. And a
    // subagent's, next to it: named, no words to send, the agent's question still in its panel.
    asks = "question";
    ask = {
      kind: "question",
      id: "ask-1",
      key: "k",
      questions: [
        {
          question: "Which one?",
          header: "",
          multiSelect: false,
          options: [{ label: "Alpha", description: "" }],
        },
      ],
    };
    permits = [
      // The longest tool name the hook's route takes, an MCP tool's shape: it must stay inside.
      permit("p-5", { clipped: true, sub: "Explore", lead: "Sweep the logs", tool: longTool }),
      permit("p-6", { sub: "general-purpose", tool: "Monitor", lead: "Watch the build" }),
    ];
    reply = { status: 200, json: { ok: true } };
    await reread("subagents");
    const cut = reader.getByRole("region", { name: "Claude's Explore subagent asks permission" });
    await expect(cut.getByText("Only its start fits here")).toBeVisible();
    await expect(cut.getByRole("button", { name: "Yes", exact: true })).toHaveCount(0);
    await expect(cut.getByRole("textbox")).toHaveCount(0);
    await expect(cut.getByText(longTool)).toBeVisible();
    expect(await cut.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect(
      await cut.getByText(longTool).evaluate((el) => {
        const [mine, card] = [el, el.closest("section") as Element].map((e) =>
          e.getBoundingClientRect(),
        );
        return (mine?.right ?? 0) <= (card?.right ?? 0) && (mine?.left ?? 0) >= (card?.left ?? 0);
      }),
    ).toBe(true);
    const sub = reader.getByRole("region", {
      name: "Claude's general-purpose subagent asks permission",
    });
    await expect(sub.getByText("Monitor", { exact: true })).toBeVisible();
    await expect(reader.getByRole("region", { name: "Claude asks", exact: true })).toContainText(
      "Which one?",
    );
    await noClippedControls(page);
    await page.screenshot({ path: test.info().outputPath("permit-subagents.png") });
    await sub.getByRole("button", { name: "Yes", exact: true }).click();
    await expect.poll(() => answers.at(-1)?.path).toBe("/api/agent-asks/p-6/answer");
    expect(answers.at(-1)?.body).toEqual({ permit: true });
  } finally {
    await removeTerminals(request, made);
  }
});

// What the chat shows that the terminal does not, or shows better. The hud's figures
// over the composer (read from the screen's last rows, the 5-hour window from the system read),
// the working state on the tile and at the conversation's end, code in its colours, a Mermaid
// block as a diagram under the page's CSP, and a plan read whole and approved in the chat.
const HUD_BAR = [
  "╭─ SESIÓN ───────────────────────────────────────┬─ TRABAJO ──────────────────┬─ CONTEXTO ──────┬─ LÍMITES ─────────────────────╮ [-]",
  "│  ◆ Fable 5.2 · medio   caché fría   gasto $23,06 │ plan ▰▰▱▱▱▱ 2 de 6  CI 3/3 │ █▊         72 % │ 5 h 28 % ↻ 3 h 22  semana 37 % │",
  "╰─────────────────────────────────────────────────┴────────────────────────────┴─────────────────┴───────────────────────────────╯",
].join("\n");
const PLAN = `# Reader plan\n\n${Array.from({ length: 30 }, (_, i) => `${i + 1}. Step ${i + 1}`).join("\n")}`;
const RICH = {
  messages: [
    { role: "user", text: "Draw it", at: "2026-11-25T09:00:00.000Z" },
    {
      role: "assistant",
      text: "",
      at: "2026-11-25T09:00:05.000Z",
      steps: [
        {
          type: "text",
          text: "Here:\n\n```ts\nconst answer: number = 42; // why\n```\n\n```mermaid\nflowchart LR\n  A[Reader] --> B{Plan?}\n  B -- yes --> C[Approve]\n```\n\n```mermaid\nthis is not a diagram\n```",
        },
        {
          type: "tool",
          name: "ExitPlanMode",
          summary: "",
          state: "ok",
          detail: { kind: "plan", text: PLAN },
        },
        { type: "text", text: "Done.\n\nROBIN: Drawn; nothing waits on you." },
      ],
    },
  ],
};

// The same conversation at the end of the longest one the reader holds (CONVERSATION.max), with
// what widens a column: a path with no break, a long line of code, a wide table.
const LONG_RICH = {
  messages: [
    ...Array.from({ length: 198 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      at: "2026-11-25T08:00:00.000Z",
      text:
        i % 2
          ? `Turn ${i}: \`${"very/long/path/".repeat(12)}file.ts\`\n\n\`\`\`sh\n${"echo wide ".repeat(30)}\n\`\`\`\n\n| a | b | c |\n|---|---|---|\n| ${"cell ".repeat(20)} | 2 | 3 |`
          : `Ask ${i} ${"word".repeat(60)}`,
    })),
    ...RICH.messages,
  ],
};

test("the reader shows the hud, the working state, rich code and diagrams, and a plan to approve", async ({
  page,
  request,
}) => {
  await resetWorkspace(request);
  await page.addInitScript(() => {
    const w = window as unknown as { cspViolations: string[] };
    w.cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      w.cspViolations.push(`${e.effectiveDirective} ${e.blockedURI || "inline"}`);
    });
  });
  const created = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  const id = (await created.json()).terminal.id as string;
  const made = [id];
  let agent: Record<string, unknown> = {
    sessionId: null,
    state: "working",
    asks: null,
    tool: "Bash",
  };
  let name = "works";
  let bar = HUD_BAR;
  const answered: unknown[] = [];
  try {
    await page.route("**/api/terminals", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({
        response,
        json: {
          ...data,
          terminals: data.terminals.map((t: { id: string }) =>
            t.id === id ? { ...t, harness: "claude", name, agent } : t,
          ),
        },
      });
    });
    await page.route("**/api/system", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({
        response,
        json: {
          ...data,
          plans: {
            ...data.plans,
            claude: {
              updatedAt: new Date().toISOString(),
              windows: [
                {
                  minutes: 300,
                  percent: 91,
                  resetAt: new Date(Date.now() + 3_600_000).toISOString(),
                },
                { minutes: 10_080, percent: 37, resetAt: null },
              ],
            },
          },
        },
      });
    });
    await page.route(new RegExp(`/api/agents/${id}/conversation\\?steps=1$`), (route) =>
      route.fulfill({ json: LONG_RICH }),
    );
    await page.route(`**/api/terminals/${id}/text`, (route) =>
      route.fulfill({
        json: {
          text: ["answer", "❯ ", bar, "  ⏵⏵ auto mode on (shift+tab to cycle)"].join("\n"),
          seq: 1,
          state: "running",
        },
      }),
    );
    await page.route(/\/api\/agent-asks\/[^/]+\/answer$/, (route) => {
      answered.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    });
    const doc = await page.goto(`/terminals?t=${id}`);
    expect(doc?.headers()["content-security-policy"]).toContain("script-src 'self'");
    const tile = page.locator(`section[data-terminal-id="${id}"]`);
    await waitReady(tile, id);
    // A terminal opens on its screen; Read is one click away.
    await tile.getByRole("button", { name: "Read the conversation" }).click();
    const reader = tile.locator("[data-conversation]");

    // Working: motion, not a word. The conversation's last line starts with the shared
    // spinner, then the time and the tool; the header shows the spinner alone, in both views; no
    // bar, no tint. "Working" is case-sensitive: the header's sr-only state says "working".
    const line = reader.locator("[data-working-line]");
    const spin = tile.locator('header [data-phase="working"]');
    await expect(line).not.toContainText("Working");
    await expect(line).toContainText("Bash");
    await expect(line.locator("[data-spin]")).toHaveCount(1);
    await expect(tile.locator(".work-bar")).toHaveCount(0);
    await expect(tile.locator("[data-working]")).toHaveCount(0);
    await expect(spin).toBeVisible();
    await expect(tile.locator('header[data-part="tile-header"]')).not.toContainText("Working");
    // The xterm view of the same agent: the same spinner in the header, no word, still no tint
    // or bar. Then back to reading.
    await tile.getByRole("button", { name: "Show the terminal" }).click();
    await expect(spin.locator("[data-spin]")).toHaveCount(1);
    await expect(tile.locator('header[data-part="tile-header"]')).not.toContainText("Working");
    await expect(tile.locator(".work-bar")).toHaveCount(0);
    await tile.getByRole("button", { name: "Read the conversation" }).click();
    await expect(line.locator("[data-spin]")).toHaveCount(1);

    // The hud's figures: a context past 70 % (grey: amber is a wait's) and a cold cache in their
    // tones, the 5-hour window from the system read because it is about to fill. The week, at
    // 37 %, is the account's and reads in "More" and the status bar, not in every tile.
    const hud = tile.locator("[data-hud]");
    await expect(hud).toContainText("Context72 %");
    await expect(hud).toContainText("Cachecold");
    await expect(hud).toContainText("5 h91 %");
    await expect(hud).not.toContainText("Week");
    // The cost is read in "More" and in the context card, not in the bar.
    await expect(hud).not.toContainText("Spent");
    // The work in hand as the terminal says it, and the bar over the box, as in the terminal.
    await expect(hud.locator('[data-hud-section="work"]')).toHaveText("plan ▰▰▱▱▱▱ 2 de 6  CI 3/3");
    await hudOverBox(tile);
    await expect(hud.locator(".tone-bad").filter({ hasText: "Cache" })).toHaveCount(1);
    await expect(hud.locator(".tone-quiet").filter({ hasText: "Context" })).toHaveCount(1);
    await expect(hud.locator(".tone-warn")).toHaveCount(0);

    // Code in its language's colours, a diagram drawn, and a broken one as its source, all
    // under the page's policy.
    const code = reader.locator("pre[data-lang]").filter({ hasText: "const answer" });
    await expect(code).toContainText("const answer: number = 42; // why");
    await expect(code.locator("span[style*='color']").first()).toBeVisible();
    const diagram = reader.locator("[data-diagram]");
    await expect(diagram.locator("svg")).toBeVisible();
    await expect(diagram.locator("svg")).toContainText("Approve");
    await expect(
      reader.getByText("The diagram could not be drawn; this is its source."),
    ).toBeVisible();
    await expect(reader.getByText("this is not a diagram")).toBeVisible();
    // Mermaid's own error drawing stays off the page.
    await expect(page.locator('body > [id^="dmermaid-"]')).toHaveCount(0);
    await diagram.getByText("View source").click();
    await expect(diagram.getByText("flowchart LR")).toBeVisible();
    expect(
      await page.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations),
    ).toEqual([]);

    // A plan already answered stays in the conversation, folded; ROBIN closes it in its tone.
    const past = reader.getByRole("region", { name: "Plan proposed" });
    await expect(past).toContainText("approved");
    await expect(past.getByText("Step 1", { exact: true })).toBeVisible();
    await expect(past.getByRole("button", { name: "Show all" })).toBeVisible();
    await expect(reader.locator(".tone-ok.tone-strong").getByText("ROBIN")).toBeVisible();

    // Nothing runs past the reader's edge, wide or at 290 px; there the windows and the cost
    // go behind "More".
    const scroller = reader.locator("> div.overflow-y-auto");
    const overflow = () => scroller.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await noClippedControls(page);
    if (process.env.AOS_SHOTS)
      await tile.screenshot({ path: `${process.env.AOS_SHOTS}/r4-wide.png` });

    // A plan that waits: read whole in the chat with the dialog's own answers, and the working
    // line gone. Its answer goes to the hook.
    agent = {
      sessionId: null,
      state: "needs_you",
      asks: "permission",
      ask: { kind: "plan", id: "ask-plan", key: "k1", plan: PLAN },
    };
    name = "plan waits";
    bar = "";
    await drawn(request, tile, made, name);
    const panel = tile.getByRole("region", { name: "Claude's plan" });
    await expect(panel.getByText("Step 30", { exact: true })).toBeAttached();
    await expect(panel.getByRole("button", { name: /Yes, and bypass permissions/ })).toBeVisible();
    await expect(panel.getByRole("button", { name: /No, keep planning/ })).toBeVisible();
    await expect(line).toHaveCount(0);
    // A wait shows the tile's frame and its card only: no pill in the header (V1).
    await expect(tile.locator('header [data-part="wait"]')).toHaveCount(0);
    // The bar is under the dialog now: the last figures stay.
    await expect(hud).toContainText("Context72 %");
    if (process.env.AOS_SHOTS)
      await tile.screenshot({ path: `${process.env.AOS_SHOTS}/r4-plan.png` });
    await panel.getByRole("button", { name: /Yes, manually approve edits/ }).click();
    await expect.poll(() => answered).toEqual([{ approve: "manual" }]);

    // A question that waits: its card only, no header and no pill (V1); "View terminal" sits
    // after "1 of 2" on the question's line, and Enter on it opens the xterm view.
    agent = {
      sessionId: null,
      state: "needs_you",
      asks: "question",
      ask: {
        kind: "question",
        id: "ask-q",
        key: "q1",
        questions: ["First?", "Second?"].map((question) => ({
          question,
          header: "",
          multiSelect: false,
          options: [{ label: "Alpha", description: "" }],
        })),
      },
    };
    name = "question waits";
    await drawn(request, tile, made, name);
    const asked = tile.getByRole("region", { name: "Claude asks", exact: true });
    const view = asked.getByRole("button", { name: "View terminal" });
    await expect(view.locator("..")).toHaveText(/^1 of 2\s*·\s*View terminal$/);
    await expect(asked.locator("header")).toHaveCount(0);
    await expect(tile.locator('header [data-part="wait"]')).toHaveCount(0);
    await view.focus();
    await page.keyboard.press("Enter");
    await tile.getByRole("button", { name: "Read the conversation" }).click();
    await expect(asked.getByText("1 of 2")).toBeVisible();
    // Back from the xterm view with the question still open, the hud keeps its last figures
    // (H-hud): the strip mounts again but reads no screen while the agent asks.
    await expect(hud).toContainText("Context72 %");

    await page.addStyleTag({
      content: `section[data-terminal-id="${id}"] [data-conversation] { right: auto; width: 290px; }`,
    });
    const more = tile.getByRole("button", { name: "More", exact: true });
    await hudOverBox(tile, false);
    // What does not fit beside the mode goes to a second row: nothing is drawn over anything.
    expect(await hud.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    const overlaps = await hud.evaluate((el) => {
      const boxes = [...el.querySelectorAll("button, [data-hud-section], .tone-bad")].map((n) => ({
        n,
        r: n.getBoundingClientRect(),
      }));
      return boxes.flatMap((a, i) =>
        boxes
          .slice(i + 1)
          .filter(
            (b) =>
              !a.n.contains(b.n) &&
              !b.n.contains(a.n) &&
              a.r.width > 0 &&
              b.r.width > 0 &&
              a.r.left < b.r.right - 1 &&
              b.r.left < a.r.right - 1 &&
              a.r.top < b.r.bottom - 1 &&
              b.r.top < a.r.bottom - 1,
          )
          .map((b) => `${a.n.textContent?.slice(0, 20)} × ${b.n.textContent?.slice(0, 20)}`),
      );
    });
    expect(overlaps).toEqual([]);
    await expect(hud.getByText("Week")).toBeHidden();
    await expect(hud.getByText("plan ▰▰▱▱▱▱")).toBeHidden();
    await more.click();
    const moreMenu = page.getByRole("menu");
    await expect(moreMenu).toContainText("Week37 %");
    await expect(moreMenu).toContainText("Spent$23,06");
    await expect(moreMenu).toContainText("Workplan ▰▰▱▱▱▱ 2 de 6  CI 3/3");
    await page.keyboard.press("Escape");
    expect(await overflow()).toBeLessThanOrEqual(0);
    const wide = await reader.evaluate((el) =>
      [...el.querySelectorAll("*")]
        .filter((n) => n.getBoundingClientRect().right > el.getBoundingClientRect().right + 1)
        // Code and tables scroll sideways inside their own box, on purpose.
        .filter((n) => {
          for (let p = n.parentElement; p && p !== el; p = p.parentElement)
            if (p.classList.contains("overflow-x-auto")) return false;
          return true;
        })
        .map((n) => `${n.tagName} ${n.textContent?.slice(0, 30)}`),
    );
    expect(wide).toEqual([]);
    if (process.env.AOS_SHOTS)
      await tile.screenshot({ path: `${process.env.AOS_SHOTS}/r4-narrow.png` });
  } finally {
    await removeTerminals(request, made);
  }
});

test("Read stays on the tile where it was pressed; a new terminal opens on its screen", async ({
  page,
  request,
}) => {
  await resetWorkspace(request);
  const make = async () => {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: "app" },
    });
    return (await res.json()).terminal.id as string;
  };
  const a = await make();
  const b = await make();
  const made = [a, b];
  try {
    // Every terminal made here is a Claude agent with a conversation to read.
    await page.route("**/api/terminals", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({
        response,
        json: {
          ...data,
          terminals: data.terminals.map((t: { id: string }) =>
            made.includes(t.id)
              ? { ...t, harness: "claude", agent: { sessionId: null, state: "idle", asks: null } }
              : t,
          ),
        },
      });
    });
    await page.route(/\/api\/agents\/[^/]+\/conversation\?steps=1$/, (route) =>
      route.fulfill({ json: CONVERSATION }),
    );
    // The global pick an older build kept: no tile may inherit it.
    await page.addInitScript(() => localStorage.setItem("aos.terminal-touch-view", "read"));
    await page.goto(`/terminals?ids=${a},${b}`);
    const tileOf = (id: string) => page.locator(`section[data-terminal-id="${id}"]`);
    const reads = (id: string) => tileOf(id).locator("[data-conversation]");
    await waitReady(tileOf(a), a);
    await waitReady(tileOf(b), b);
    await expect(reads(a)).toHaveCount(0);
    await expect(reads(b)).toHaveCount(0);

    await tileOf(a).getByRole("button", { name: "Read the conversation" }).click();
    await expect(reads(a)).toBeVisible();
    await expect(reads(b)).toHaveCount(0);

    // Away and back mounts the tiles again; a reload starts the page again. Each keeps its own.
    await page.goto("/");
    await page.goto(`/terminals?ids=${a},${b}`);
    await waitReady(tileOf(b), b);
    await expect(reads(a)).toBeVisible();
    await expect(reads(b)).toHaveCount(0);
    await page.reload();
    await waitReady(tileOf(b), b);
    await expect(reads(a)).toBeVisible();
    await expect(reads(b)).toHaveCount(0);
    // The screen Read kept hidden since the reload draws as soon as the tile shows it again.
    await tileOf(a).getByRole("button", { name: "Show the terminal" }).click();
    await waitReady(tileOf(a), a);
    await tileOf(a).getByRole("button", { name: "Read the conversation" }).click();

    // A terminal made after the pick opens on its screen.
    const c = await make();
    made.push(c);
    await page.goto(`/terminals?ids=${a},${b},${c}`);
    await waitReady(tileOf(c), c);
    await expect(reads(c)).toHaveCount(0);
    await expect(reads(a)).toBeVisible();

    // Typing reaches the view that has the focus: the screen of B.
    await tileOf(b).locator(".xterm").click();
    await page.keyboard.type("echo typed-$((4+4))");
    await page.keyboard.press("Enter");
    await expect.poll(() => screenText(page.request, b)).toContain("typed-8");
  } finally {
    await removeTerminals(request, made);
  }
});
