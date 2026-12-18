import { describe, expect, test } from "bun:test";
import { renderWith } from "../../test-render.tsx";
import { reachOf, splitImages, withImages } from "./composer.tsx";
import { RoomView } from "./room-tile.tsx";

const slot = (role: string, terminalId: string | null, state = "launched") => ({
  role,
  harness: "claude",
  launchRequestId: crypto.randomUUID(),
  terminalId,
  state,
  error: null,
  prompt: "p",
  terminalState: terminalId ? "running" : null,
  asks: false,
  sessions: [],
});
const crew = (over: Record<string, unknown> = {}) => ({
  id: "c1",
  name: "Docs crew",
  purpose: "Rewrite the guide",
  location: "app",
  createdAt: "2026-11-17T08:00:00.000Z",
  stoppedAt: null,
  status: "partial",
  waiting: 0,
  members: [
    slot("lead", "t1"),
    { ...slot("writer", null, "uncertain"), error: "host restarted during the launch" },
  ],
  posts: [
    {
      id: "p1",
      crew: "c1",
      from: "user",
      fromRole: "user",
      kind: "post",
      text: "@writer start with the install",
      recipients: ["t1"],
      messageIds: ["m1"],
      createdAt: "2026-11-17T08:01:00.000Z",
      deliveries: [{ to: "t1", role: "lead", status: "delivered", error: null }],
    },
    {
      id: "p2",
      crew: "c1",
      from: "t1",
      fromRole: "lead",
      kind: "proposal",
      text: "Proposes a new member @tester",
      recipients: [],
      messageIds: [],
      createdAt: "2026-11-17T08:02:00.000Z",
      proposal: {
        kind: "member",
        role: "tester",
        mission: "Run every step",
        why: "untested",
        model: "sonnet",
        effort: "medium",
      },
      prompt: "You are @tester in the crew",
      decision: null,
      deliveries: [],
    },
  ],
  ...over,
});
const render = (c: unknown) =>
  renderWith(<RoomView crew="c1" />, [
    [["coordination", "crew", "c1"], c],
    [["terminals"], { terminals: [], locations: [] }],
  ]);

describe("RoomView", () => {
  test("shows the members, what was said with its marks, and the lead's card to decide", async () => {
    const html = await render(crew());
    expect(html).toContain("Docs crew");
    expect(html).toContain("@writer");
    expect(html).toContain("may have started");
    expect(html).toContain("Retry");
    // The launch problem is text, with the way out for a slot that may have started.
    expect(html).toContain("host restarted during the launch");
    expect(html).toContain("Start again…");
    expect(html).toContain("@writer start with the install");
    expect(html).toContain("Delivered");
    // The card waits in the panel above the chat; the chat keeps one line that leads to it.
    expect(html).toContain("Waiting for you (1)");
    expect(html).toMatch(/New member<span[^>]*>@tester<\/span>/);
    expect(html).toMatch(/proposed <span[^>]*>@tester<\/span>/);
    expect(html).toContain(">waits for you</button>");
    expect(html).toContain("The prompt it would start with");
    expect(html).toContain("Approve and start");
    expect(html).toContain("3 of 20 agents after this");
    // The mission can be edited before approving; Dismiss says what it does.
    expect(html).toContain("Edit the mission");
    expect(html).toContain("? Approve");
    expect(html).toContain("closes silently");
    // The lead's model is shown, and preselected as the matching Claude preset.
    expect(html).toContain("The lead suggests Claude · sonnet · medium");
    expect(html).toMatch(/<option value="claude:sonnet:medium" selected/);
    expect(html).toContain('aria-label="Post in the room"');
  });

  test("a stopped crew keeps its room to read, with no box and no buttons on the cards", async () => {
    const html = await render(crew({ status: "stopped", stoppedAt: "2026-11-17T09:00:00.000Z" }));
    expect(html).toContain("This crew was stopped");
    expect(html).not.toContain('aria-label="Post in the room"');
    expect(html).not.toContain("Approve and start");
    expect(html).not.toContain("Stop crew");
    expect(html).not.toContain("Retry");
    expect(html).not.toContain("Start again");
  });

  test("a decided card says how it ended", async () => {
    const c = crew();
    const posts = c.posts as Record<string, unknown>[];
    posts[1] = {
      ...posts[1],
      decision: { state: "approved", at: "2026-11-17T08:03:00.000Z", error: "crew_full: x" },
    };
    const html = await render(c);
    expect(html).toContain("Approved, did not start: crew_full: x");
    expect(html).not.toContain("Approve and start");
    // Its cause may be gone: the card can be approved again, but not rejected any more.
    expect(html).toContain("Approve again");
    expect(html).not.toContain("Reject");
    // Approved again, it starts from the edit it was approved with.
    posts[1] = {
      ...posts[1],
      decision: { state: "approved", at: "", error: "crew_full: x", mission: "Only the install" },
    };
    expect(await render(c)).toContain("Only the install");
    // Once it ran, its line says it was edited and shows the words on hover.
    posts[1] = {
      ...posts[1],
      decision: { state: "approved", at: "", error: null, mission: "Only the install" },
    };
    expect(await render(c)).toMatch(/title="Only the install"[^>]*>approved, edited</);
  });
  test("each member shows its profile as text, and the lead waiting on cards says so", async () => {
    const c = crew({ waiting: 1 });
    const members = c.members as Record<string, unknown>[];
    members[0] = { ...members[0], model: "opus", effort: "medium" };
    const html = await render(c);
    expect(html).toContain("Claude · opus · medium");
    expect(html).toContain("waits for you");
    expect(await render(crew({ posts: crew().posts.slice(0, 1) }))).not.toContain("waits for you");
  });

  test("a question from the lead offers its options, another answer and Ignore", async () => {
    const c = crew();
    const posts = c.posts as Record<string, unknown>[];
    posts[1] = {
      ...posts[1],
      text: "Asks: Which docs first?",
      proposal: { kind: "ask", question: "Which docs first?", options: ["Install", "API"] },
      prompt: undefined,
    };
    const html = await render(c);
    expect(html).toContain("Which docs first?");
    expect(html).toContain("? Question");
    expect(html).toContain(">Install</span>");
    expect(html).toContain(">API</span>");
    expect(html).toContain('placeholder="Other answer…"');
    expect(html).toContain("Ignore");
    expect(html).not.toContain("Approve and start");
    expect(html).toContain("the lead decides");
    expect(html).not.toContain("Recommended");

    // The lead's pick goes first, marked, and takes the digit 1.
    const ask = posts[1]?.proposal as Record<string, unknown>;
    posts[1] = { ...posts[1], proposal: { ...ask, recommend: 1 } };
    const picked = await render(c);
    expect(picked.indexOf(">API</span>")).toBeLessThan(picked.indexOf(">Install</span>"));
    expect(picked).toContain("Recommended");

    posts[1] = {
      ...posts[1],
      decision: { state: "approved", at: "2026-11-17T08:03:00.000Z", error: null, answer: "API" },
    };
    const answered = await render(c);
    expect(answered).toContain("decided ✓ API");
    expect(answered).not.toContain(">Install</span>");
  });

  test("a replaced card folds to one line, and a post that reached nobody says so", async () => {
    const c = crew();
    const posts = c.posts as Record<string, unknown>[];
    posts[1] = {
      ...posts[1],
      replacedBy: "p9",
      decision: { state: "ignored", at: "2026-11-17T08:03:00.000Z", error: null },
    };
    posts.push({
      id: "p3",
      crew: "c1",
      from: "t1",
      fromRole: "lead",
      kind: "post",
      text: "Thinking about the order",
      recipients: [],
      messageIds: [],
      createdAt: "2026-11-17T08:04:00.000Z",
      deliveries: [],
    });
    const html = await render(c);
    expect(html).toContain("replaced by a newer proposal");
    expect(html).not.toContain("The prompt it would start with");
    expect(html).toContain("Reached nobody");
  });

  test("two member cards waiting offer Approve all; one does not", async () => {
    expect(await render(crew())).not.toContain("Approve all");
    const c = crew();
    const posts = c.posts as Record<string, unknown>[];
    const second = {
      ...posts[1],
      id: "p4",
      proposal: { ...(posts[1]?.proposal as object), role: "editor" },
    };
    posts.push(second);
    const html = await render(c);
    expect(html).toContain("Approve all (2)");
    expect(html).toContain("Waiting for you (2)");
  });
  test("spend shows tokens and cost, subagents by type under Subagents, tokens alone unpriced", async () => {
    const c = crew();
    const members = c.members as Record<string, unknown>[];
    members[0] = { ...members[0], sessions: ["s1"] };
    members[1] = { ...members[1], sessions: ["s2"] };
    const line = (key: string, tokens: number, cost: number | null) => ({
      key,
      calls: 1,
      tokens: { input: tokens, cacheRead: 0, cacheWrite: 0, output: 0 },
      cost,
      unpricedTokens: cost === null ? tokens : 0,
      longCalls: 0,
      saved: null,
    });
    const html = await renderWith(<RoomView crew="c1" />, [
      [["coordination", "crew", "c1"], c],
      [["terminals"], { terminals: [], locations: [] }],
      [
        ["usage", "crew", "c1", "s1,s2"],
        {
          total: line("total", 3000, 1.5),
          sessions: [
            { ...line("s1", 2000, 1.5), agents: [line("", 1500, 1), line("Explore", 500, 0.5)] },
            { ...line("s2", 1000, null), agents: [line("", 1000, null)] },
          ],
        },
      ],
    ]);
    expect(html).toContain("3 k tok. · $1.50");
    expect(html).toContain("2 k tok. · $1.50");
    expect(html).toMatch(/1 k tok\.<\/span>/);
    expect(html).toContain("<summary");
    expect(html).toContain("Explore 500 tok. · $0.50");
  });

  test("Approve all takes only the cards the crew has room for", async () => {
    const c = crew();
    const posts = c.posts as Record<string, unknown>[];
    const card = posts[1] as Record<string, unknown>;
    for (const role of Array.from({ length: 18 }, (_, i) => `extra-${i}`))
      posts.push({ ...card, id: `p-${role}`, proposal: { ...(card.proposal as object), role } });
    const html = await render(c);
    // Two members, 20 agents at most: 18 more fit, of the 19 cards.
    expect(html).toContain("Approve all (18)");
    expect(html).toContain("The crew has room for 18, so the last 1 stay");
  });

  test("the panel lists what waits, one row each, @user posts included", async () => {
    const c = crew();
    const posts = c.posts as Record<string, unknown>[];
    posts.push(
      { ...posts[1], id: "p4", proposal: { ...(posts[1]?.proposal as object), role: "editor" } },
      {
        ...posts[0],
        id: "p5",
        from: "t1",
        fromRole: "lead",
        text: "@user which file first?",
        recipients: [],
        createdAt: "2026-11-17T08:05:00.000Z",
        deliveries: [],
      },
    );
    const html = await render(c);
    expect(html).toContain("Waiting for you (3)");
    expect(html.match(/id="room-wait-/g)).toHaveLength(3);
    expect(html).toContain("wrote to you:");
  });

  test("a post of the user that reached nobody says so", async () => {
    const c = crew();
    const posts = c.posts as Record<string, unknown>[];
    posts[0] = { ...posts[0], text: "@ghost start", recipients: [], deliveries: [] };
    expect(await render(c)).toContain("Reached nobody");
  });

  test("the box says whom a draft reaches, and why a named role gets nothing", () => {
    const c = crew() as unknown as Parameters<typeof reachOf>[0];
    // The writer has no terminal yet, so a draft to everyone reaches the lead alone.
    expect(reachOf(c, "how is it going?")).toEqual({ roles: ["lead"], warnings: [] });
    expect(reachOf(c, "@writer go")).toEqual({
      roles: [],
      warnings: ["@writer has not started yet"],
    });
    expect(reachOf(c, "@tester go, @ghost too").warnings).toEqual([
      "@tester is not a member yet: approve its card above",
      "No member is @ghost",
    ]);
  });

  test("a post carries its images as lines after the text, and ↑ reads them back out", () => {
    const ids = ["note:a.png", "note:b.png"];
    expect(withImages("@lead look", ids)).toBe(
      "@lead look\n![Attached image](/api/images/note:a.png)\n![Attached image](/api/images/note:b.png)",
    );
    expect(withImages("", ["note:a.png"])).toBe("![Attached image](/api/images/note:a.png)");
    expect(splitImages(withImages("@lead look\nsecond line", ids))).toEqual({
      text: "@lead look\nsecond line",
      ids,
    });
    // What the box wrote before the strip: the line inside the text, under another name.
    expect(splitImages("@lead look \n![Pasted image](/api/images/note:a.png)\n")).toEqual({
      text: "@lead look",
      ids: ["note:a.png"],
    });
    // An image named inside a sentence is the text's, not an attachment.
    expect(splitImages("see ![x](/api/images/note:a.png) here").ids).toEqual([]);
  });
});
