import { expect, type Page, test } from "@playwright/test";
import type { WorkspaceSnapshot } from "../shared/workspace.ts";
import { origin, railNew, removeTerminals, waitReady } from "./helpers.ts";

// The server makes a launched crew's Deck: the workspace read after the launch has it, and the
// dialog opens it then.
async function serverMakesDeck(page: Page, launched: () => Record<string, unknown> | null) {
  await page.route("**/api/workspace", async (route) => {
    const crew = launched() as { requestId: string; name: string } | null;
    if (route.request().method() !== "GET" || !crew) return route.fallback();
    const response = await route.fetch();
    const data = (await response.json()) as WorkspaceSnapshot;
    data.decks.push({ id: crew.requestId, name: crew.name, ids: [] });
    data.revision += 1;
    return route.fulfill({ response, json: data });
  });
}

// "New crew" on a fixture of POST /api/crews: no agent starts. The dialog opens from the Deck
// list, refuses a crew it cannot launch, and sends the name, purpose, place and agents.
test("the New crew dialog sends one crew with its lead and agents", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  let sent: Record<string, unknown> | null = null;
  await page.route("**/api/crews", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({
      status: 201,
      json: {
        id: sent.requestId,
        name: sent.name,
        purpose: sent.purpose,
        location: sent.location,
        createdAt: new Date().toISOString(),
        stoppedAt: null,
        status: "launching",
        waiting: 0,
        members: [],
        posts: [],
      },
    });
  });
  await serverMakesDeck(page, () => sent);
  await page.goto("/terminals");
  await railNew(page, "Crew…");
  const dialog = page.getByRole("dialog", { name: "New crew" });
  await expect(dialog).toBeVisible();
  const launch = dialog.getByRole("button", { name: "Launch crew" });
  // The places come from the env list, slow when cold, as in the launch dialog.
  await expect(launch).toBeDisabled({ timeout: 30_000 });
  await dialog.getByLabel("Name").fill("Docs crew");
  await dialog.getByLabel("Purpose").fill("Rewrite the setup guide");
  await dialog.getByLabel("Where").selectOption({ index: 1 });
  await dialog.getByRole("button", { name: "Add an agent" }).click();
  await dialog.getByLabel("Role of agent 2").fill("lead");
  await expect(dialog.getByText("Two agents share a role.")).toBeVisible();
  await expect(launch).toBeDisabled();
  await dialog.getByLabel("Role of agent 2").fill("writer");
  await dialog.getByLabel("Mission of @writer").fill("Write the install section");
  // An optional budget: a word is refused, numbers go with the crew.
  await dialog.getByLabel("Budget in dollars at API prices").fill("lots");
  await expect(
    dialog.getByText("A budget is a number above zero, and its minutes are whole."),
  ).toBeVisible();
  await expect(launch).toBeDisabled();
  await dialog.getByLabel("Budget in dollars at API prices").fill("20");
  await dialog.getByLabel("Budget in minutes").fill("90");
  await launch.click();
  await expect(dialog).toBeHidden();
  expect(sent).toMatchObject({
    name: "Docs crew",
    purpose: "Rewrite the setup guide",
    slots: [
      { role: "lead", harness: "claude", model: "opus", effort: "medium" },
      {
        role: "writer",
        harness: "claude",
        model: "sonnet",
        effort: "medium",
        mission: "Write the install section",
      },
    ],
    budget: { usd: 20, minutes: 90 },
  });
  expect(typeof (sent as unknown as { location: string }).location).toBe("string");
});

// The room on fixtures of the crew, its usage and its decisions: no agent starts. The lead's
// question is answered with the digit of its recommended option, shown first; a mission is
// edited, and two member cards start with one confirmed press of "Approve all", in order,
// the edit with them. A member card opens that agent's pane.
test("the room answers the lead's question and approves every member card at once", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const at = "2026-11-17T08:00:00.000Z";
  const line = (key: string, cost: number) => ({
    key,
    calls: 3,
    tokens: { input: 10, cacheRead: 0, cacheWrite: 0, output: 5 },
    cost,
    unpricedTokens: 0,
    longCalls: 0,
    saved: null,
  });
  const card = (id: string, role: string) => ({
    id,
    crew: "e2e-crew",
    from: "t-e2e-lead",
    fromRole: "lead",
    kind: "proposal",
    text: `Proposes a new member @${role}`,
    recipients: [],
    messageIds: [],
    createdAt: at,
    proposal: {
      kind: "member",
      role,
      mission: "Check the guide",
      why: "untested",
      model: "sonnet",
      effort: "low",
    },
    prompt: `You are @${role}`,
    decision: null as Record<string, unknown> | null,
    deliveries: [],
  });
  const ask = {
    ...card("q1", "lead"),
    text: "Asks: Which docs first?",
    proposal: {
      kind: "ask",
      question: "Which docs first?",
      options: ["Install", "API"],
      recommend: 1,
    },
    prompt: undefined,
  };
  const posts = [ask, card("p2", "tester"), card("p3", "editor")];
  const crew = () => ({
    id: "e2e-crew",
    name: "E2E crew",
    purpose: "Check the guide",
    location: "app",
    createdAt: at,
    stoppedAt: null,
    budget: { usd: 1.8 },
    status: "running",
    waiting: posts.filter((p) => p.kind === "proposal" && !p.decision).length,
    members: [
      {
        role: "lead",
        harness: "claude",
        model: "opus",
        effort: "medium",
        launchRequestId: "00000000-0000-4000-8000-000000000001",
        terminalId: "t-e2e-lead",
        state: "launched",
        error: null,
        prompt: "p",
        terminalState: "running",
        asks: false,
        sessions: ["s-e2e-lead"],
      },
    ],
    posts,
  });
  const decided: { post: string; body: Record<string, unknown> }[] = [];
  // The crew's Deck lost its room (an older build closed it): opening the Deck puts it back.
  const deck = (ids: string[], revision: number) =>
    ({
      revision,
      decks: [{ id: "e2e-crew", name: "E2E crew", ids }],
      blocks: [],
    }) satisfies WorkspaceSnapshot;
  const intents: unknown[] = [];
  await page.route("**/api/workspace", (route) => route.fulfill({ json: deck([], 1) }));
  await page.route("**/api/workspace/commands", (route) => {
    intents.push(route.request().postDataJSON().action?.intent);
    return route.fulfill({ json: deck(["room:e2e-crew"], 2) });
  });
  await page.route(/\/api\/crews(\?.*)?$/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: [
            {
              id: "e2e-crew",
              name: "E2E crew",
              waiting: crew().waiting,
              terminals: ["t-e2e-lead"],
            },
          ],
        })
      : route.fallback(),
  );
  await page.route(/\/api\/crews\/e2e-crew(\?.*)?$/, (route) => route.fulfill({ json: crew() }));
  await page.route(/\/api\/crews\/e2e-crew\/proposals\/\w+$/, (route) => {
    const id = route.request().url().split("/").at(-1) ?? "";
    const body = route.request().postDataJSON() as Record<string, unknown>;
    decided.push({ post: id, body });
    const post = posts.find((p) => p.id === id);
    if (!post) return route.fulfill({ status: 404, json: { error: "no such post" } });
    post.decision = { state: body.state, at, error: null, answer: body.answer };
    return route.fulfill({ json: post });
  });
  await page.route(/\/api\/usage\/sessions/, (route) =>
    route.fulfill({
      json: {
        total: line("", 1.5),
        sessions: [{ ...line("s-e2e-lead", 1.5), agents: [line("", 1), line("Explore", 0.5)] }],
      },
    }),
  );

  await page.goto("/terminals?deck=e2e-crew");
  const members = page.getByRole("list", { name: "Members" });
  await expect(members).toContainText("Claude · opus · medium");
  await expect(members).toContainText("waits for you");
  await expect(members).toContainText("$1.50");
  // Its budget beside the spend: $1.50 of $1.80, amber past 80 %.
  const budget = page.getByTitle(/^The crew’s budget, a challenge/);
  await expect(budget).toHaveText("83 % of $1.80");
  await expect(budget).toHaveClass(/text-warn/);
  await expect
    .poll(() => intents)
    .toEqual([{ kind: "add", deck: "e2e-crew", tile: "room:e2e-crew" }]);
  // The crew's own Deck is its room: it cannot be taken out of it.
  await expect(page.getByRole("button", { name: /^Remove .* from the grid$/ })).toHaveCount(0);

  // What waits sits in the panel above the chat. The question: one of its options is the
  // answer the lead gets, and the chat's line for it says so.
  const panel = page.getByRole("region", { name: /^Waiting for you/ });
  const question = panel.getByRole("region", { name: "Which docs first?" });
  // The chat's line for a waiting card leads to its row.
  await page.locator("#room-post-q1").getByRole("button", { name: "waits for you" }).click();
  await expect(question.getByRole("heading", { name: "Which docs first?" })).toBeFocused();
  // The lead's pick goes first, marked, and its digit answers.
  const options = question.getByRole("list", { name: "Options" }).getByRole("listitem");
  await expect(options.first()).toContainText("API");
  await expect(options.first()).toContainText("Recommended");
  await page.keyboard.press("1");
  await expect(page.getByText("decided ✓ API")).toBeVisible();
  // The answered row leaves; the focus goes to the next one, not to the page.
  await expect(page.locator("#room-wait-p2")).toBeFocused();
  expect(decided[0]).toEqual({ post: "q1", body: { state: "approved", answer: "API" } });

  // The mission is edited before approving; the edit is what starts.
  const tester = panel.getByRole("region", { name: /@tester/ });
  await tester.getByText("Mission", { exact: true }).click();
  await tester.getByRole("button", { name: "Edit the mission" }).click();
  await tester.getByLabel("Mission for @tester").fill("Check only the install");
  await expect(tester).toContainText("Approving sends your edit.");

  // Approve all asks once more with what it will start, then starts both in order.
  const all = page.getByRole("button", { name: "Approve all (2)" });
  await all.click();
  const confirm = page.getByRole("button", { name: /^Start @tester on .+, @editor on .+\?$/ });
  await expect(confirm).toBeFocused();
  await confirm.click();
  await expect
    .poll(() => decided.slice(1).map((d) => [d.post, d.body.state, d.body.mission]))
    .toEqual([
      ["p2", "approved", "Check only the install"],
      ["p3", "approved", undefined],
    ]);
  await expect(page.getByRole("button", { name: /Approve all|Starting/ })).toBeHidden();
  // The run emptied the panel: the focus lands on the last card's line in the chat.
  await expect(page.locator("#room-post-p3")).toBeFocused();
  await expect(members).not.toContainText("waits for you");

  // A member card opens its agent's pane beside the room, focused; Esc closes it.
  await members.getByRole("button", { name: /lead/ }).click();
  const pane = page.getByRole("region", { name: "@lead" });
  await expect(pane).toBeFocused();
  // The fixture's terminal does not exist: the pane says so instead of a transcript.
  await expect(pane).toContainText("Its terminal is closed.");
  await page.keyboard.press("Escape");
  await expect(pane).toBeHidden();

  // A post in flight: the box says so and refuses a second send; once done, it empties.
  let release = () => {};
  const sent: { text: string }[] = [];
  await page.route(/\/api\/crews\/e2e-crew\/posts$/, async (route) => {
    const body = route.request().postDataJSON() as { text: string };
    sent.push(body);
    await new Promise<void>((done) => {
      release = done;
    });
    // The room keeps it as the user's post: ↑ walks it, the chat draws it.
    const post = {
      ...card(`u${sent.length}`, "lead"),
      from: "user",
      fromRole: "user",
      kind: "post",
      text: body.text,
      proposal: undefined,
      prompt: undefined,
    } as unknown as (typeof posts)[number];
    posts.push(post);
    await route.fulfill({ status: 201, json: post });
  });
  const box = page.getByRole("textbox", { name: "Post in the room" });
  await box.fill("@lead how is it going?");
  await box.press("ControlOrMeta+Enter");
  await expect(page.getByRole("button", { name: "Posting…" })).toBeDisabled();
  await box.press("ControlOrMeta+Enter");
  await expect.poll(() => sent.length).toBe(1);
  release();
  await expect(box).toHaveValue("");
  expect(sent).toHaveLength(1);

  // Typing @ lists the members right above the box.
  await box.fill("@");
  await expect(page.getByRole("listbox", { name: "Mentions" })).toBeVisible();
  await box.press("Escape");
  await box.fill("");

  // ↑ on the empty box brings back the user's last post; Esc empties it again.
  await expect(page.locator("#room-post-u1")).toContainText("how is it going?");
  await box.press("ArrowUp");
  await expect(box).toHaveValue("@lead how is it going?");
  await expect(page.getByText("Your post 1 of 1")).toBeVisible();
  await box.press("Escape");
  await expect(box).toHaveValue("");

  // "/" lists the room's commands. One runs with Enter and is never posted; one that cannot
  // run says why and sends nothing.
  const interrupted: unknown[] = [];
  await page.route("**/api/terminals/interrupt", (route) => {
    interrupted.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await box.fill("/");
  const commands = page.getByRole("listbox", { name: "Room commands" });
  await expect(commands.getByRole("option")).toHaveCount(7);
  await box.fill("/in");
  await expect(commands.getByRole("option")).toHaveText([/^\/interrupt @role\|all/]);
  await box.press("Enter");
  await expect(box).toHaveValue("/interrupt @");
  await box.press("End");
  await box.pressSequentially("lead");
  await box.press("Enter");
  await expect(box).toHaveValue("/interrupt @lead ");
  await expect(page.getByRole("button", { name: "Run" })).toBeVisible();
  await box.press("Enter");
  await expect.poll(() => interrupted).toEqual([{ ids: ["t-e2e-lead"] }]);
  await expect(box).toHaveValue("");
  // Enter first completes the role being typed, then runs the line.
  await box.fill("/compact @lead");
  await box.press("Enter");
  await expect(box).toHaveValue("/compact @lead ");
  await box.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "/compact runs when" })).toHaveText(
    "/compact runs when @lead is free; nothing was sent.",
  );
  await expect(box).toHaveValue("/compact @lead ");
  await box.fill("");
  expect(sent).toHaveLength(1);

  // An image added waits in the strip above the box, never as a URL in the text; the post
  // carries it as a line after the words, the feed draws it, and ↑ brings it back.
  const uploaded: unknown[] = [];
  await page.route("**/api/images", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    uploaded.push(route.request().postDataJSON());
    return route.fulfill({ json: { item: { id: "note:e2e.png" } } });
  });
  // The smallest PNG: one transparent pixel.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  );
  // The strip asks for the id escaped, the feed as the post names it.
  await page.route(/\/api\/images\/note(:|%3A)e2e\.png$/, (route) =>
    route.fulfill({ contentType: "image/png", body: png }),
  );
  await page
    .locator("form", { has: box })
    .locator('input[type="file"]')
    .setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: png });
  const strip = page.getByRole("list", { name: "Attached images" });
  await expect(strip.getByRole("button", { name: "View attached image 1 larger" })).toBeVisible();
  await expect(box).toHaveValue("");
  expect(uploaded).toEqual([
    { source: "note", image: { mime: "image/png", data: png.toString("base64") } },
  ]);
  // A command other than /dm does not take them, and keeps them.
  await box.fill("/open @lead ");
  await box.press("Enter");
  await expect(
    page.getByRole("status").filter({ hasText: "Images go with a post or a /dm." }),
  ).toBeVisible();
  await expect(strip.getByRole("listitem")).toHaveCount(1);
  await box.fill("@lead look");
  await box.press("ControlOrMeta+Enter");
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]?.text).toBe("@lead look\n![Attached image](/api/images/note:e2e.png)");
  release();
  await expect(
    page.locator("#room-post-u2").getByRole("img", { name: "Attached image" }),
  ).toBeVisible();
  await expect(box).toHaveValue("");
  await expect(strip).toBeHidden();
  await box.press("ArrowUp");
  await expect(box).toHaveValue("@lead look");
  await expect(strip.getByRole("listitem")).toHaveCount(1);
  await box.press("Escape");
  await expect(box).toHaveValue("");
  await expect(strip).toBeHidden();

  // The members column is an edge to drag or step with the arrows, kept after a reload.
  const edge = page.getByRole("separator", { name: "Width of the crew members" });
  const aside = page.getByRole("complementary", { name: "Crew members" });
  const before = (await aside.boundingBox())?.width ?? 0;
  await edge.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await aside.boundingBox())?.width ?? 0).toBeGreaterThan(before);
  const wider = (await aside.boundingBox())?.width ?? 0;
  await expect(edge).toHaveAttribute("aria-valuemax", /\d+/);
  await page.reload();
  await expect
    .poll(async () => Math.round((await aside.boundingBox())?.width ?? 0))
    .toBe(Math.round(wider));
});

// The member pane's box writes to that agent's terminal alone: a real shell stands in for the
// lead (the list says Claude, the conversation is a fixture), and nothing reaches the room.
// Holding ⌃⌘ asks for the microphone over the pane and over the room's chat alike.
test("the member pane writes to its agent alone; ⌃⌘ dictates in the pane and the room", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await request.post("/api/terminals", {
    headers: { origin, "content-type": "application/json" },
    data: { harness: "shell", location: "app" },
  });
  const id = (await created.json()).terminal.id as string;
  try {
    const at = "2026-11-17T08:00:00.000Z";
    const crew = {
      id: "e2e-direct",
      name: "Direct crew",
      purpose: "Check the guide",
      location: "app",
      createdAt: at,
      stoppedAt: null,
      status: "running",
      waiting: 0,
      members: [
        {
          role: "lead",
          harness: "claude",
          model: "opus",
          effort: "medium",
          launchRequestId: "00000000-0000-4000-8000-000000000002",
          terminalId: id,
          state: "launched",
          error: null,
          prompt: "p",
          terminalState: "running",
          asks: false,
          sessions: [],
        },
      ],
      posts: [],
    };
    const roomPosts: unknown[] = [];
    await page.route("**/api/workspace", (route) =>
      route.fulfill({
        json: {
          revision: 1,
          decks: [{ id: "e2e-direct", name: "Direct crew", ids: ["room:e2e-direct"] }],
          blocks: [],
        } satisfies WorkspaceSnapshot,
      }),
    );
    await page.route(/\/api\/crews(\?.*)?$/, (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: [{ id: "e2e-direct", name: "Direct crew", waiting: 0, terminals: [id] }],
          })
        : route.fallback(),
    );
    await page.route(/\/api\/crews\/e2e-direct(\?.*)?$/, (route) => route.fulfill({ json: crew }));
    await page.route(/\/api\/crews\/e2e-direct\/posts$/, (route) => {
      roomPosts.push(route.request().postDataJSON());
      return route.fulfill({ status: 500, json: { error: "no post expected" } });
    });
    await page.route("**/api/terminals", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({
        response,
        json: {
          ...data,
          terminals: data.terminals.map((t: { id: string }) =>
            t.id === id
              ? { ...t, harness: "claude", agent: { sessionId: null, state: "needs_you" } }
              : t,
          ),
        },
      });
    });
    await page.route(new RegExp(`/api/agents/${id}/conversation\\?steps=1$`), (route) =>
      route.fulfill({
        json: {
          messages: [{ role: "assistant", text: "Ready for the guide.", at }],
        },
      }),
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
    const micAsks = () => page.evaluate(() => (window as unknown as { micAsks: number }).micAsks);
    const holdKeys = async () => {
      await page.keyboard.down("Control");
      await page.keyboard.down("Meta");
      await page.keyboard.up("Meta");
      await page.keyboard.up("Control");
    };

    await page.goto("/terminals?deck=e2e-direct");
    await page.getByRole("list", { name: "Members" }).getByRole("button", { name: /lead/ }).click();
    const pane = page.getByRole("region", { name: "@lead" });
    await expect(pane).toContainText("Ready for the guide.");
    await expect(pane).toContainText("Direct to @lead");
    // The session's strip is the first row of the direct box, right over the text.
    await expect(pane.locator("[data-hud]")).toHaveCount(1);
    await expect(pane.locator("[data-composer-frame] > [data-hud]:first-child")).toHaveCount(1);

    // What is typed in the pane reaches the lead's terminal, and the room gets nothing.
    const direct = pane.getByRole("textbox", { name: "Message to @lead" });
    await direct.click();
    await page.keyboard.type("echo direct-$((2+3))");
    await page.keyboard.press("Enter");
    await expect
      .poll(async () => {
        const res = await request.get(`/api/terminals/${id}/text`);
        return ((await res.json()) as { text: string }).text;
      })
      .toContain("direct-5");
    await expect(direct).toHaveValue("");
    expect(roomPosts).toEqual([]);

    // ⌃⌘ over the pane dictates into its box; over the room's chat, into the room's box.
    await direct.click();
    await holdKeys();
    await expect.poll(micAsks).toBe(1);
    // Once only: neither the room nor a second listener asks again.
    await page.waitForTimeout(300);
    expect(await micAsks()).toBe(1);
    const room = page.getByRole("textbox", { name: "Post in the room" });
    await room.click();
    await holdKeys();
    await expect.poll(micAsks).toBe(2);
    await page.waitForTimeout(300);
    expect(await micAsks()).toBe(2);
    await expect(
      page.locator("form", { has: room }).getByRole("button", { name: "Dictate" }),
    ).toBeVisible();
    expect(roomPosts).toEqual([]);

    // /dm takes the room's images to that member alone: their paths first, then the words.
    const strip = page
      .locator("form", { has: room })
      .getByRole("list", { name: "Attached images" });
    // Waits for the thumbnail itself, not an upload's placeholder: Send waits for the upload.
    const attach = async () => {
      await page
        .locator("form", { has: room })
        .locator('input[type="file"]')
        .setInputFiles({
          name: "shot.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
            "base64",
          ),
        });
      await expect(
        strip.getByRole("button", { name: "View attached image 1 larger" }),
      ).toBeVisible();
    };
    const screen = async () => {
      const res = await request.get(`/api/terminals/${id}/text`);
      return ((await res.json()) as { text: string }).text;
    };
    await attach();
    await room.fill("/dm @lead echo dm-image");
    // Refused: the box keeps the command and the image, and says why.
    await page.route(`**/api/terminals/${id}/bring`, (route) =>
      route.fulfill({ status: 409, json: { error: "busy", detail: "the terminal is busy" } }),
    );
    await room.press("Enter");
    await expect(
      page.getByRole("status").filter({ hasText: "Could not paste the image" }),
    ).toBeVisible();
    await expect(room).toHaveValue("/dm @lead echo dm-image");
    await expect(strip.getByRole("listitem")).toHaveCount(1);
    await page.unroute(`**/api/terminals/${id}/bring`);
    await room.press("Enter");
    await expect.poll(screen).toMatch(/\.png'? echo dm-image/);
    await expect(room).toHaveValue("");
    await expect(strip).toBeHidden();
    // Typed but the words refused: the strip lets the path go, the command stays, and the retry
    // leaves a space after the path.
    await page.route(`**/api/terminals/${id}/send`, (route) =>
      route.fulfill({ status: 409, json: { error: "busy", detail: "the terminal is busy" } }),
    );
    await attach();
    await room.fill("/dm @lead echo dm-retry");
    await room.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Could not send" })).toBeVisible();
    await expect(strip).toBeHidden();
    await expect(room).toHaveValue("/dm @lead echo dm-retry");
    await page.unroute(`**/api/terminals/${id}/send`);
    await room.press("Enter");
    await expect.poll(screen).toMatch(/\.png'? echo dm-retry/);
    await expect(room).toHaveValue("");
    expect(roomPosts).toEqual([]);
  } finally {
    await removeTerminals(request, [id]);
  }
});

// What the user clears and controls in a crew: posts to them marked done, one or all; the lead's
// card to remove a member; a member held on a question, in orange with the way to answer; and
// each member closed, started again or removed. The crew's routes are fixtures.
test("the user clears posts, answers a blocked member and closes, starts or removes members", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await request.post("/api/terminals", {
    headers: { origin, "content-type": "application/json" },
    data: { harness: "shell", location: "app" },
  });
  const id = (await created.json()).terminal.id as string;
  try {
    const at = "2026-11-17T08:00:00.000Z";
    const slot = (role: string, terminalId: string | null) => ({
      role,
      harness: "claude",
      model: "opus",
      effort: "medium",
      launchRequestId: `00000000-0000-4000-8000-00000000001${role.length}`,
      terminalId,
      state: "launched",
      error: null,
      prompt: "p",
      terminalState: terminalId === id ? "running" : null,
      asks: false,
      sessions: [],
    });
    const post = (n: string, from: string, fromRole: string, text: string) => ({
      id: n,
      crew: "e2e-ctl",
      from,
      fromRole,
      kind: "post",
      text,
      recipients: [],
      messageIds: [],
      createdAt: at,
      deliveries: [],
      done: undefined as string | undefined,
      proposal: undefined as Record<string, unknown> | undefined,
      decision: null as Record<string, unknown> | null,
    });
    const card = {
      ...post("r1", "t-gone-lead", "lead", "Proposes to remove @editor: idle"),
      kind: "proposal",
      proposal: { kind: "remove", role: "editor", why: "idle since noon" },
    };
    const posts = [
      post("w1", id, "writer", "@user the guide is ready"),
      post("w2", id, "writer", "@user links checked"),
      post("w3", id, "writer", "@user one more thing"),
      card,
    ];
    const crew = () => ({
      id: "e2e-ctl",
      name: "Control crew",
      purpose: "Check the guide",
      location: "app",
      contract: 2,
      createdAt: at,
      stoppedAt: null,
      status: "running",
      waiting: 0,
      members: [slot("lead", "t-gone-lead"), slot("writer", id), slot("editor", null)],
      posts,
    });
    const calls: { path: string; body: unknown }[] = [];
    await page.route("**/api/workspace", (route) =>
      route.fulfill({
        json: {
          revision: 1,
          decks: [{ id: "e2e-ctl", name: "Control crew", ids: ["room:e2e-ctl"] }],
          blocks: [],
        } satisfies WorkspaceSnapshot,
      }),
    );
    await page.route(/\/api\/crews(\?.*)?$/, (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: [{ id: "e2e-ctl", name: "Control crew", waiting: 0, terminals: [id] }],
          })
        : route.fallback(),
    );
    await page.route(/\/api\/crews\/e2e-ctl(\?.*)?$/, (route) => route.fulfill({ json: crew() }));
    await page.route(/\/api\/crews\/e2e-ctl\/.+$/, (route) => {
      const path = new URL(route.request().url()).pathname.replace("/api/crews/e2e-ctl/", "");
      const body = route.request().postDataJSON();
      calls.push({ path, body });
      if (path === "done") for (const p of posts) if (body.posts.includes(p.id)) p.done = at;
      if (path === "proposals/r1") card.decision = { state: body.state, at, error: null };
      return route.fulfill({ json: path === "done" ? { done: body.posts.length } : {} });
    });
    // The writer's terminal is a shell dressed as a Claude that asks the user a question.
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
                  agent: {
                    sessionId: null,
                    state: "needs_you",
                    asks: "question",
                    question: "Which branch?",
                  },
                }
              : t,
          ),
        },
      });
    });
    await page.goto("/terminals?deck=e2e-ctl");

    // Three posts to the user and the card wait. "Done" takes one; "Clear messages" the rest,
    // on a second press. The card stays.
    const panel = page.getByRole("region", { name: /^Waiting for you/ });
    await expect(panel.getByRole("heading", { name: "Waiting for you (4)" })).toBeVisible();
    await panel
      .getByRole("listitem")
      .filter({ hasText: "the guide is ready" })
      .getByRole("button", { name: "Done" })
      .click();
    await expect(panel.getByRole("heading", { name: "Waiting for you (3)" })).toBeVisible();
    await panel.getByRole("button", { name: "Clear messages (2)" }).click();
    await panel.getByRole("button", { name: "Mark 2 messages done?" }).click();
    await expect(panel.getByRole("heading", { name: "Waiting for you (1)" })).toBeVisible();
    expect(calls.slice(0, 2)).toEqual([
      { path: "done", body: { posts: ["w1"] } },
      { path: "done", body: { posts: ["w2", "w3"] } },
    ]);

    // The lead's card to remove a member: who, why, and the approval.
    const remove = panel.getByRole("region", { name: /Remove/ });
    await expect(remove).toContainText("idle since noon");
    await remove.getByRole("button", { name: "Remove it" }).click();
    await expect(panel).toBeHidden();
    expect(calls[2]).toEqual({ path: "proposals/r1", body: { state: "approved" } });

    // The writer asks: its card and the room say blocked, and Answer opens its pane.
    const members = page.getByRole("list", { name: "Members", exact: true });
    await expect(members.getByRole("button", { name: /writer/ })).toContainText("blocked");
    const blocked = page.getByRole("list", { name: "Blocked members" });
    await expect(blocked).toContainText("Which branch?");
    await blocked.getByRole("button", { name: "Answer" }).click();
    const pane = page.getByRole("region", { name: "@writer" });
    await expect(pane).toBeVisible();

    // A running member stops on a second press, in its pane.
    const controls = pane.getByRole("group", { name: "@writer controls" });
    await controls.getByRole("button", { name: "Stop" }).click();
    await expect(controls).toContainText("Stop @writer?");
    await expect(controls.getByRole("button", { name: "Stop" })).toBeFocused();
    await controls.getByRole("button", { name: "Stop" }).click();
    await expect.poll(() => calls.at(-1)?.path).toBe("slots/writer/stop");

    // Members that do not run start again at once; only a member that is not the lead is
    // removed, on a second press.
    const lead = page.getByRole("group", { name: "@lead controls" });
    await expect(lead.getByRole("button")).toHaveText(["Start again"]);
    const editor = page.getByRole("group", { name: "@editor controls" });
    await editor.getByRole("button", { name: "Start again" }).click();
    await expect.poll(() => calls.at(-1)?.path).toBe("slots/editor/relaunch");
    await editor.getByRole("button", { name: "Remove" }).click();
    await expect(editor).toContainText("Remove @editor from the crew?");
    await page.keyboard.press("Escape");
    // Esc gives the focus back to the button that asked.
    await expect(editor.getByRole("button", { name: "Remove" })).toBeFocused();
    await editor.getByRole("button", { name: "Remove" }).click();
    await editor.getByRole("button", { name: "Remove" }).click();
    await expect.poll(() => calls.at(-1)?.path).toBe("slots/editor/remove");
  } finally {
    await removeTerminals(request, [id]);
  }
});

// "New crew…" from ⌘K, with a terminal open in the Deck (its header no longer has "New crew
// here"): the place is picked in the dialog, and the crew's Deck opens once it launches.
// POST /api/crews is a fixture: no agent starts.
test("⌘K New crew launches a crew at the place picked", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await request.post("/api/terminals", {
    headers: { origin, "content-type": "application/json" },
    data: { harness: "shell", location: "app" },
  });
  const id = (await created.json()).terminal.id as string;
  let sent: Record<string, unknown> | null = null;
  try {
    await page.route("**/api/crews", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      sent = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        status: 201,
        json: {
          id: sent.requestId,
          name: sent.name,
          purpose: sent.purpose,
          location: sent.location,
          createdAt: new Date().toISOString(),
          stoppedAt: null,
          status: "launching",
          waiting: 0,
          members: [],
          posts: [],
        },
      });
    });
    await serverMakesDeck(page, () => sent);
    await page.goto(`/terminals?t=${id}`);
    const tile = page.locator(`section[data-terminal-id="${id}"]`);
    await waitReady(tile, id);
    await expect(tile.getByRole("button", { name: "New crew here", exact: true })).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("new crew");
    await page
      .getByRole("dialog", { name: "Search", exact: true })
      .getByRole("option", { name: /New crew…/ })
      .click();
    const dialog = page.getByRole("dialog", { name: "New crew" });
    await dialog.getByLabel("Where").selectOption("app", { timeout: 30_000 });
    await expect(dialog.getByLabel("Where")).toHaveValue("app");
    await dialog.getByLabel("Name").fill("Here crew");
    await dialog.getByLabel("Purpose").fill("Check the guide");
    await dialog.getByRole("button", { name: "Launch crew" }).click();
    await expect(dialog).toBeHidden();
    expect(sent).toMatchObject({ name: "Here crew", location: "app" });
    await expect(page).toHaveURL(
      new RegExp(`deck=${(sent as unknown as { requestId: string }).requestId}`),
    );
  } finally {
    await removeTerminals(request, [id]);
  }
});
