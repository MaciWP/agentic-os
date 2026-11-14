import { describe, expect, test } from "bun:test";
import type { Ticket } from "../../../server/features/jira/issues.ts";
import { renderWith } from "../../test-render.tsx";
import { pr, ticket } from "../home/test-fixtures.ts";
import { type Kickoff, KickoffButton, kickoffText } from "../kickoff/kickoff.tsx";
import { projects } from "../projects/test-fixtures.ts";
import { readAges } from "./age.ts";
import { AgeMap } from "./age-map.tsx";
import {
  Board,
  type BoardFacts,
  BoardSwitch,
  boardColumns,
  type Column,
  shownBy,
  WhoFilter,
} from "./board.tsx";
import type { TicketRow } from "./groups.ts";
import { TicketsPage } from "./page.tsx";
import { type ReviewStep, runSteps, type StepState } from "./queries.ts";
import { Review } from "./review.tsx";

const ana = { accountId: "u-ana", displayName: "Ana Ruiz" };
const bea = { accountId: "u-bea", displayName: "Bea Soto" };
const me = { accountId: "u-me", displayName: "Me Myself" };

// Status ids, so board columns match the way Jira's do.
const STATUS_IDS: Record<string, string> = {
  "Tasks to do": "20003",
  QUÉ: "20002",
  "En curso": "3",
  "Pull Request": "20004",
  "In Product Review": "20005",
};
const row = (key: string, status: string, over: Partial<TicketRow> = {}): TicketRow => ({
  ...ticket(key, "indeterminate"),
  status: { id: STATUS_IDS[status] ?? "0", name: status, category: "indeterminate" },
  summary: `Summary of ${key}`,
  ...over,
});
const full = (r: TicketRow): Ticket => ({
  ...r,
  descriptionAdf: null,
  descriptionMd: "",
  acceptanceCriteria: [],
});

const facts = (over: Partial<BoardFacts> = {}): BoardFacts => ({
  isMine: (t) => t.assignee?.accountId === me.accountId,
  prsOf: () => [],
  envOf: () => null,
  ...over,
});

// The cards: each list item with its ticket's link.
const cards = (html: string) =>
  html
    .split("<li")
    .slice(1)
    .filter((s) => s.includes("data-ticket="));
const card = (html: string, key: string) =>
  cards(html).find((c) => c.includes(`data-ticket="${key}"`)) ?? "";
// The filter chips as "label count", a pressed one marked "*".
const chips = (html: string) =>
  [...html.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>(.*?)<\/button>/g)].map((m) => {
    const label = /class="truncate">([^<]*)</.exec(m[2] ?? "")?.[1] ?? "";
    const count = /tabular-nums">([^<]*)</.exec(m[2] ?? "")?.[1];
    return `${m[1] === "true" ? "*" : ""}${label}${count === undefined ? "" : ` ${count}`}`;
  });

describe("whose tickets", () => {
  test("all, nobody's, or one person's", () => {
    const a = row("ABC-1", "QUÉ", { assignee: ana });
    const none = row("ABC-2", "QUÉ");
    expect([a, none].filter((t) => shownBy("all", t)).map((t) => t.key)).toEqual([
      "ABC-1",
      "ABC-2",
    ]);
    expect([a, none].filter((t) => shownBy("none", t)).map((t) => t.key)).toEqual(["ABC-2"]);
    expect([a, none].filter((t) => shownBy("u-ana", t)).map((t) => t.key)).toEqual(["ABC-1"]);
  });
});

describe("Review it myself steps", () => {
  const step = (id: string, send: () => Promise<unknown>): ReviewStep => ({ id, label: id, send });

  test("a failed Jira write neither stops the PRs nor is undone; each step reports alone", async () => {
    const calls: string[] = [];
    const seen: [string, StepState][] = [];
    await runSteps(
      [
        step("jira", async () => {
          calls.push("jira");
          throw new Error("Jira 503");
        }),
        step("api#4", async () => {
          calls.push("api#4");
        }),
        step("web#9", async () => {
          calls.push("web#9");
          throw new Error("GitHub 422");
        }),
      ],
      (id, s) => seen.push([id, s]),
    );
    expect(calls).toEqual(["jira", "api#4", "web#9"]);
    const last = Object.fromEntries(seen);
    expect(last.jira).toEqual({ state: "failed", error: "Jira 503" });
    expect(last["api#4"]).toEqual({ state: "ok" });
    expect(last["web#9"]).toEqual({ state: "failed", error: "GitHub 422" });
  });

  test("Jira goes first, before any PR is asked", async () => {
    const calls: string[] = [];
    let release = () => {};
    const jira = new Promise<void>((r) => {
      release = r;
    });
    const done = runSteps(
      [
        step("api#4", async () => calls.push("api#4")),
        step("jira", async () => {
          calls.push("jira");
          await jira;
        }),
      ],
      () => {},
    );
    await Bun.sleep(1);
    expect(calls).toEqual(["jira"]);
    release();
    await done;
    expect(calls).toEqual(["jira", "api#4"]);
  });
});

describe("Flow board", () => {
  const board = (
    tickets: TicketRow[],
    f = facts(),
    picked?: string,
    columns: Column[] | null = null,
  ) =>
    renderWith(
      <Board
        tickets={tickets}
        columns={columns}
        picked={picked}
        search={{ w: "all", b: "sprint" }}
        facts={f}
      />,
    );
  const titles = (html: string) =>
    [...html.matchAll(/<section aria-label="([^"]+)"/g)].map((m) => m[1]);

  test("a board's columns in its order, the empty ones on one line; a row of a shared column names its status", async () => {
    const columns = [
      { name: "TO DO", statuses: ["20003", "20002"] },
      { name: "PULL REQUEST", statuses: ["20004"] },
      { name: "PRODUCT REVIEW", statuses: ["20005"] },
    ];
    const tickets = [
      row("ABC-2", "Pull Request"),
      row("ABC-1", "QUÉ"),
      row("ABC-3", "Tasks to do"),
      row("ABC-9", "Rejected"),
    ];
    expect(
      boardColumns(columns, tickets).map((c) => [c.name, c.tickets.map((t) => t.key)]),
    ).toEqual([
      ["TO DO", ["ABC-1", "ABC-3"]],
      ["PULL REQUEST", ["ABC-2"]],
      ["PRODUCT REVIEW", []],
    ]);
    const html = await board(tickets, facts(), undefined, columns);
    expect(titles(html)).toEqual(["TO DO", "PULL REQUEST"]);
    expect(html).toContain(">Empty: PRODUCT REVIEW</p>");
    expect(card(html, "ABC-1")).toContain(">QUÉ<");
    expect(card(html, "ABC-2")).not.toContain(">Pull Request<");
    expect(card(html, "ABC-9")).toBe("");
  });

  test("the board switch keeps whose tickets, and shows nothing for a single board", async () => {
    const two = [
      { id: "sprint", name: "Sprint" },
      { id: "refinement", name: "Refinement" },
    ];
    const html = await renderWith(
      <BoardSwitch boards={two} shown="sprint" who="all" ticketKey={undefined} />,
    );
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*?Sprint/);
    expect(html).toMatch(/aria-pressed="false"[^>]*>.*?Refinement/);
    const one = await renderWith(
      <BoardSwitch
        boards={[two[0] ?? { id: "", name: "" }]}
        shown="sprint"
        who={undefined}
        ticketKey={undefined}
      />,
    );
    expect(one).not.toContain('aria-label="Board"');
  });

  test("without board columns, one column per status in the workflow's order; a teammate's card names its owner", async () => {
    const html = await board([
      row("ABC-3", "Release Ready", { assignee: ana }),
      row("ABC-1", "QUÉ", { assignee: me }),
      row("ABC-2", "En curso"),
    ]);
    expect(titles(html)).toEqual(["QUÉ", "En curso", "Release Ready"]);
    expect(card(html, "ABC-3")).toContain("Ana Ruiz");
    expect(card(html, "ABC-1")).not.toContain("Me Myself");
    expect(card(html, "ABC-2")).toContain("Unassigned");
    expect(card(html, "ABC-3")).toContain('href="/tickets/ABC-3?w=all&amp;b=sprint"');
  });

  test("a ready PR with nobody reviewing warns; a draft, an env or the date say what they are", async () => {
    const prs = {
      "ABC-1": [{ ...pr(4, "open"), title: "ABC-1 export" }],
      "ABC-2": [{ ...pr(7, "open"), title: "ABC-2 wip", draft: true }],
      "ABC-3": [{ ...pr(8, "open"), title: "ABC-3 done" }],
    } as Record<string, ReturnType<typeof pr>[]>;
    const html = await board(
      [
        row("ABC-1", "QUÉ"),
        row("ABC-2", "QUÉ"),
        row("ABC-3", "QUÉ", { reviewers: [bea] }),
        row("ABC-4", "QUÉ"),
      ],
      facts({ prsOf: (k) => prs[k] ?? [], envOf: (k) => (k === "ABC-4" ? "abc-4" : null) }),
      "ABC-2",
    );
    expect(card(html, "ABC-1")).toMatch(/text-warn[^>]*>no reviewer</);
    expect(card(html, "ABC-2")).toContain(">#7 · draft<");
    expect(card(html, "ABC-2")).toContain('aria-current="page"');
    expect(card(html, "ABC-3")).toContain(">#8<");
    expect(card(html, "ABC-4")).toContain(">abc-4<");
  });

  test("the filter lists the people by name; without the board only “Mine” is left", async () => {
    const team = [
      row("ABC-1", "QUÉ", { assignee: bea }),
      row("ABC-2", "QUÉ", { assignee: ana }),
      row("ABC-3", "QUÉ", { assignee: ana }),
      row("ABC-4", "QUÉ", { assignee: me }),
      row("ABC-5", "QUÉ"),
    ];
    const ok = await renderWith(
      <WhoFilter
        who="u-ana"
        board={undefined}
        mine={1}
        team={{ state: "ok", tickets: team, isMine: facts().isMine }}
        ticketKey={undefined}
      />,
    );
    expect(chips(ok)).toEqual(["Mine 1", "Whole team 5", "*Ana 2", "Bea 1", "Unassigned 1"]);
    expect(ok).toContain('role="toolbar" aria-label="Whose"');
    expect(ok).toContain('title="Ana Ruiz"');

    // A link's filter the board no longer offers stays named and pressed.
    const gone = await renderWith(
      <WhoFilter
        who="u-gone"
        board={undefined}
        mine={1}
        team={{ state: "ok", tickets: team, isMine: facts().isMine }}
        ticketKey={undefined}
      />,
    );
    expect(chips(gone).at(-1)).toBe("*Someone not on this board 0");

    // Without the board (off or failed) only “Mine” is left; the page says why below.
    const off = await renderWith(
      <WhoFilter
        who={undefined}
        board={undefined}
        mine={null}
        team={{ state: "off" }}
        ticketKey={undefined}
      />,
    );
    expect(chips(off)).toEqual(["*Mine"]);
    expect(off).not.toContain("Whole team");
  });
});

describe("Review", () => {
  test("a teammate's ticket offers “Review it myself” and names who reviews it already", async () => {
    const t = full(row("ABC-1", "In Product Review", { assignee: ana, reviewers: [bea] }));
    const html = await renderWith(
      <Review t={t} me={me.accountId} prs={[{ ...pr(4, "open"), title: "ABC-1" }]} prGap={null} />,
    );
    expect(html).toContain("Ana Ruiz");
    expect(html).toContain(">Bea Soto<");
    expect(html).toContain(">Review it myself<");
    expect(html).toContain("acme/api#4 ↗");
  });

  test("already a reviewer in Jira, asked on one PR and author of the other: nothing to take", async () => {
    const t = full(row("ABC-1", "In Product Review", { assignee: ana, reviewers: [me, bea] }));
    const html = await renderWith(
      <Review
        t={t}
        me={me.accountId}
        prs={[
          { ...pr(4, "review"), title: "ABC-1" },
          { ...pr(5, "mine"), title: "ABC-1 tests" },
        ]}
        prGap={null}
      />,
    );
    expect(html).toContain(">You, Bea Soto<");
    expect(html).toContain("already asked of you");
    expect(html).toContain("it is yours");
    expect(html).not.toContain(">Review it myself<");
    expect(html).toContain("You already review this ticket");
  });

  test("nobody reviewing is a warning, not an empty cell", async () => {
    const t = full(row("ABC-1", "QUÉ", { assignee: ana }));
    const html = await renderWith(<Review t={t} me={null} prs={[]} prGap={null} />);
    expect(html).toMatch(/text-warn[^>]*>Nobody yet</);
    expect(html).toContain("No open PR names the ticket");
  });

  test("PRs still loading: “Review it myself” waits, so it never sends Jira alone by mistake", async () => {
    const t = full(row("ABC-1", "QUÉ", { assignee: ana }));
    const html = await renderWith(<Review t={t} me={me.accountId} prs={[]} prGap="loading" />);
    expect(html).toContain("Loading PRs…");
    expect(html).not.toContain("No open PR");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Review it myself</);
  });

  test("an unread GitHub is said in the PR row, never shown as a ticket without PRs", async () => {
    const t = full(row("ABC-1", "QUÉ", { assignee: ana }));
    const html = await renderWith(
      <Review t={t} me={me.accountId} prs={[]} prGap="GitHub 502 on acme/api" />,
    );
    expect(html).toMatch(/text-warn[^>]*>Not all PRs could be read: GitHub 502 on acme\/api</);
    expect(html).not.toContain("No open PR");
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Review it myself</);

    const off = await renderWith(<Review t={t} me={me.accountId} prs={[]} prGap="off" />);
    expect(off).toContain("GitHub is not configured");
    expect(off).not.toContain("Not all PRs could be read");
  });
});

describe("Tickets page", () => {
  const mine = [row("ABC-1", "QUÉ", { assignee: me }), row("ABC-7", "BORRADOR", { assignee: me })];
  const onBoard = [mine[0] as TicketRow, row("ABC-2", "En curso", { assignee: ana })];
  const sprint = {
    board: {
      id: "sprint",
      name: "Sprint",
      columns: [
        { name: "TO DO", statuses: ["20002"] },
        { name: "IN PROGRESS", statuses: ["3"] },
      ],
    },
    boards: [
      { id: "sprint", name: "Sprint" },
      { id: "refinement", name: "Refinement" },
    ],
    jql: "j",
    tickets: onBoard,
    me: me.accountId,
  };
  const ages = {
    ages: {
      "ABC-1": { since: "2026-10-01T08:00:00.000Z", from: "status" },
      "ABC-2": { since: "2026-09-01T08:00:00.000Z", from: "created" },
    },
  };
  // The ages' query key: the board's tickets and their `updated`.
  const shape = onBoard.map((t) => `${t.key}@${t.updated}`).join(",");
  const page = (extra: [unknown[], unknown][] = [], withAges = true) =>
    renderWith(<TicketsPage />, [
      [["tickets"], { jql: "j", tickets: mine }],
      [["tickets", "board", ""], sprint],
      ...(withAges ? [[["tickets", "board-ages", "", shape], ages] as [unknown[], unknown]] : []),
      [["projects"], projects()],
      ...extra,
    ]);

  test("shows the first board, only the user's own tickets on it, with the team one click away", async () => {
    const html = await page([[["prs"], { prs: [], errors: [], repos: [] }]]);
    expect(html).toContain(">Tickets</h1>");
    // ABC-7 is the user's too, but not on this board.
    expect(cards(html).map((c) => /data-ticket="([^"]+)"/.exec(c)?.[1])).toEqual(["ABC-1"]);
    expect(chips(html)).toEqual(["*Sprint", "Refinement", "*Mine 1", "Whole team 2", "Ana 1"]);
    expect(html).toContain('role="toolbar" aria-label="Board"');
    // The map plots ABC-1 as a link; ABC-2, outside the filter, is faint context only.
    expect(html.match(/data-dot=""/g)).toHaveLength(1);
    expect(html).toMatch(/aria-label="ABC-1, TO DO, \d+ days in column, yours"/);
    expect(html).not.toContain('data-ticket="ABC-2"');
    expect(html).toContain("Empty: IN PROGRESS");
    expect(html).not.toContain('role="alert"');
  });

  test("the board paints before its ages: the map stands without dots and says it reads them", async () => {
    const html = await page([[["prs"], { prs: [], errors: [], repos: [] }]], false);
    expect(cards(html).map((c) => /data-ticket="([^"]+)"/.exec(c)?.[1])).toEqual(["ABC-1"]);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Reading each ticket&#x27;s history in Jira…");
    expect(html).not.toContain("data-dot");
    expect(html).not.toContain("not read");
  });

  test("a GitHub failure is said on the page, never shown as tickets without PRs", async () => {
    const html = await page([
      [
        ["prs"],
        { prs: [], errors: ["gh's active account is x; run gh auth switch --user me"], repos: [] },
      ],
    ]);
    expect(html).toContain('role="alert"');
    expect(html).toContain("No GitHub PRs on the rows: gh&#x27;s active account is x");
  });
});

describe("Kickoff", () => {
  const kickoff = (over: Partial<Kickoff> = {}): Kickoff => ({
    key: "ABC-1",
    mode: "start",
    step: "env",
    state: "running",
    error: null,
    warning: null,
    job: null,
    terminal: null,
    reused: false,
    sent: false,
    startedAt: "2026-10-07T10:00:00Z",
    endedAt: null,
    ...over,
  });

  test("a card says a kickoff runs or failed, before its PR or env", async () => {
    const runs: Record<string, Kickoff> = {
      "ABC-1": kickoff(),
      "ABC-2": kickoff({ key: "ABC-2", state: "failed", step: "services", error: "boom" }),
      "ABC-3": kickoff({ key: "ABC-3", state: "ok", terminal: "t1" }),
    };
    const html = await renderWith(
      <Board
        tickets={[row("ABC-1", "QUÉ"), row("ABC-2", "QUÉ"), row("ABC-3", "QUÉ")]}
        columns={null}
        picked={undefined}
        search={{ w: "all" }}
        facts={facts({ envOf: () => "env-x", kickoffOf: (k) => runs[k] })}
      />,
    );
    expect(card(html, "ABC-1")).toContain(">starting…<");
    expect(card(html, "ABC-2")).toMatch(/text-warn[^>]*>start failed</);
    expect(card(html, "ABC-2")).toContain("Failed while starting the services: boom");
    // A kickoff that went well leaves the card as it was.
    expect(card(html, "ABC-3")).toContain(">env-x<");
  });

  test("“Start ticket” shows the failed step with its reason, and offers to try again", async () => {
    const html = await renderWith(<KickoffButton ticketKey="ABC-1" mode="start" />, [
      [["kickoff"], { kickoffs: [kickoff({ state: "failed", error: "create failed" })] }],
      [["envjobs"], { jobs: [] }],
    ]);
    expect(html).toMatch(/<button[^>]*>Start ticket<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Start ticket/);
    expect(html).toMatch(/role="alert"[^>]*>Failed while preparing the environment: create failed/);
  });

  test("while it runs the button waits, and the step links to Claude once it is there", async () => {
    const html = await renderWith(<KickoffButton ticketKey="ABC-1" mode="start" />, [
      [["kickoff"], { kickoffs: [kickoff({ step: "jira", terminal: "t1" })] }],
      [["envjobs"], { jobs: [] }],
    ]);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Start ticket<\/button>/);
    expect(html).toContain("moving the ticket in Jira…");
    expect(html).toContain("Open in the Deck");
  });

  test("a review clicked again says whether the open Claude got something new", () => {
    const done = { state: "ok" as const, mode: "review" as const, reused: true, terminal: "t1" };
    expect(kickoffText(kickoff({ ...done, sent: true }))).toBe(
      "I passed Claude what is new in the PRs.",
    );
    expect(kickoffText(kickoff(done))).toBe("Nothing new in the PRs since the last round.");
    expect(kickoffText(kickoff({ ...done, mode: "start" }))).toBe(
      "Claude was already working on this ticket.",
    );
  });

  test("“Review ticket” offers each PR checked when there are several", async () => {
    const html = await renderWith(
      <KickoffButton ticketKey="ABC-1" mode="review" pulls={[pr(4, "open"), pr(5, "review")]} />,
      [
        [["kickoff"], { kickoffs: [] }],
        [["envjobs"], { jobs: [] }],
      ],
    );
    expect(html).toContain("PRs it reviews");
    expect(html.match(/type="checkbox"[^>]*checked/g)).toHaveLength(2);
    expect(html).toMatch(/<button[^>]*>Review ticket<\/button>/);
  });
});

describe("Age map", () => {
  const NOW = Date.parse("2026-10-26T12:00:00Z");
  const map = (
    ages: Parameters<typeof AgeMap>[0]["ages"],
    shown = ["ABC-1", "ABC-2", "ABC-3"],
    agentsOf: (k: string) => ("claude" | "codex")[] = () => [],
  ) =>
    renderWith(
      <AgeMap
        columns={[
          {
            name: "IN PROGRESS",
            tickets: [
              row("ABC-1", "En curso", { assignee: me }),
              row("ABC-2", "En curso", { assignee: ana }),
              row("ABC-3", "En curso"),
            ],
          },
        ]}
        shown={new Set(shown)}
        ages={ages}
        isMine={facts().isMine}
        agentsOf={agentsOf}
        picked={undefined}
        search={{ w: "all" }}
        now={NOW}
        onRetry={() => {}}
      />,
    );
  const label = (html: string, key: string) =>
    new RegExp(`data-ticket="${key}"[^>]*aria-label="([^"]+)"`).exec(html)?.[1];

  test("each dot says whose it is, its column and its days; an agent on it rings it", async () => {
    const html = await map(
      {
        "ABC-1": { since: "2026-10-22T09:00:00Z", from: "status" },
        "ABC-2": { since: "2026-08-27T09:00:00Z", from: "created" },
        "ABC-3": { since: "2026-10-26T09:00:00Z", from: "status" },
      },
      undefined,
      (k) => (k === "ABC-2" ? ["claude", "codex"] : []),
    );
    expect(label(html, "ABC-1")).toBe("ABC-1, IN PROGRESS, 4 days in column, yours");
    expect(label(html, "ABC-2")).toBe(
      "ABC-2, IN PROGRESS, 60 days since created, Ana Ruiz, Claude and Codex on it",
    );
    expect(label(html, "ABC-3")).toBe("ABC-3, IN PROGRESS, in column since today, unassigned");
    expect(html).toMatch(/data-ticket="ABC-2"[^>]*data-harness="claude"/);
    expect(html).toContain('href="/tickets/ABC-1?w=all"');
    expect(html).not.toContain('role="alert"');
  });

  test("a changelog not read is an error naming the ticket, never a dot at zero", async () => {
    const html = await map({
      "ABC-1": { since: "2026-10-22T09:00:00Z", from: "status" },
      "ABC-2": { error: "Jira 503" },
    });
    // ABC-3 has no age at all: named too, never dropped in silence.
    expect(html).toContain(
      "Days in column not read for ABC-2, ABC-3: Jira 503 · no age in the server&#x27;s answer",
    );
    expect(html).toContain('data-ticket="ABC-1"');
    expect(html).not.toContain('data-ticket="ABC-2"');
    expect(html).not.toContain('data-ticket="ABC-3"');
    const none = await map(new Error("Not Found"));
    expect(none).toContain("Days in column not read: Not Found");
    expect(none).not.toContain("data-dot");
  });

  test("ages of the board before: a ticket they lack is on its way, not failed", async () => {
    const html = await renderWith(
      <AgeMap
        columns={[
          { name: "IN PROGRESS", tickets: [row("ABC-1", "En curso"), row("ABC-9", "En curso")] },
        ]}
        shown={new Set(["ABC-1", "ABC-9"])}
        ages={{ "ABC-1": { since: "2026-10-22T09:00:00Z", from: "status" } }}
        coming
        isMine={facts().isMine}
        agentsOf={() => []}
        picked={undefined}
        search={{ w: "all" }}
        now={Date.parse("2026-10-26T12:00:00Z")}
        onRetry={() => {}}
      />,
    );
    expect(html).toContain('data-ticket="ABC-1"');
    expect(html).not.toContain("not read");
    expect(html).toContain('aria-busy="true"');
  });

  test("tickets outside the filter are faint context, not links", async () => {
    const html = await map(
      {
        "ABC-1": { since: "2026-10-22T09:00:00Z", from: "status" },
        "ABC-2": { since: "2026-10-20T09:00:00Z", from: "status" },
      },
      ["ABC-1"],
    );
    expect(html.match(/data-dot=""/g)).toHaveLength(1);
    expect(html).not.toContain('data-ticket="ABC-2"');
    expect(html).toContain('aria-hidden="true" class="absolute size-1.5');
  });

  test("the board's ages are read with zod", () => {
    expect(readAges({ "ABC-1": { since: "2026-10-22T09:00:00Z", from: "status" } })).toEqual({
      "ABC-1": { since: "2026-10-22T09:00:00Z", from: "status" },
    });
    expect(readAges({ "ABC-1": { since: 3 } })).toBeInstanceOf(Error);
    expect(readAges(undefined)).toBeInstanceOf(Error);
  });
});

describe("Rows", () => {
  test("“Start” only where the panel offers it, and each row says its days in column", async () => {
    const NOW = Date.parse("2026-10-26T12:00:00Z");
    const html = await renderWith(
      <Board
        tickets={[row("ABC-1", "QUÉ", { assignee: me }), row("ABC-2", "QUÉ", { assignee: ana })]}
        columns={null}
        picked={undefined}
        search={{}}
        facts={facts({
          canStart: (t) => t.assignee?.accountId === me.accountId,
          ageOf: (k) =>
            k === "ABC-1"
              ? { since: "2026-10-22T09:00:00Z", from: "status" }
              : { since: "2026-10-25T09:00:00Z", from: "created" },
          now: NOW,
        })}
      />,
    );
    expect(card(html, "ABC-1")).toContain('aria-label="Start ABC-1"');
    expect(card(html, "ABC-2")).not.toContain("Start ABC-2");
    expect(card(html, "ABC-1")).toContain(">4 days in column<");
    expect(card(html, "ABC-2")).toContain(">1 day since created<");
  });

  test("a row whose age was not read says so, with Jira's error in its title", async () => {
    const html = await renderWith(
      <Board
        tickets={[row("ABC-1", "QUÉ", { assignee: me })]}
        columns={null}
        picked={undefined}
        search={{}}
        facts={facts({ ageOf: () => ({ error: "Jira 503" }) })}
      />,
    );
    expect(card(html, "ABC-1")).toContain('title="Days in column not read: Jira 503"');
    expect(card(html, "ABC-1")).toContain(">not read<");
  });
});
