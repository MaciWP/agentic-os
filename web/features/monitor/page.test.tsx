import { describe, expect, test } from "bun:test";
import type { AgentsSnapshot } from "../../../server/features/monitor/monitor.ts";
import { failQuery, renderWith } from "../../test-render.tsx";
import { projects } from "../projects/test-fixtures.ts";
import { writeMembership } from "../terminals/decks.ts";
import type { TerminalInfo } from "../terminals/queries.ts";
import { terminal } from "../terminals/test-fixtures.ts";
import { AgentsPage, type AgentsSearch } from "./page.tsx";
import { STATE_NOTE } from "./parts.tsx";
import {
  activityOptions,
  agentState,
  agentsOptions,
  boardState,
  countAgents,
  cpuText,
  duration,
  memText,
  sortAgents,
} from "./queries.ts";

const snapshot = (over: Partial<AgentsSnapshot> = {}): AgentsSnapshot => ({
  app: [],
  outside: [],
  missing: [],
  ...over,
});

const render = (
  search: AgentsSearch,
  terminals: TerminalInfo[],
  agents: AgentsSnapshot | undefined = snapshot(),
) =>
  renderWith(<AgentsPage search={search} />, [
    [["projects"], projects()],
    [["terminals"], { terminals, locations: [] }],
    ...(agents ? [[["agents"], agents] as [unknown[], unknown]] : []),
  ]);

// A terminal's card or lane: the list items that carry its Ver link, in either view.
// A terminal's table row (by state) or lane (lanes): the ones that carry its View link.
const rows = (html: string) =>
  [...html.matchAll(/<(li|tr)[\s>][\s\S]*?<\/\1>/g)]
    .map((m) => m[0])
    .filter((row) => row.includes('aria-label="View '));

describe("agent state", () => {
  test("an ended terminal says how it ended, never that it waits", () => {
    expect(agentState(terminal({ state: "exited", activity: "idle" }), "idle")).toMatchObject({
      bucket: "ended",
      label: "closed",
    });
    expect(agentState(terminal({ state: "lost" }), null)).toMatchObject({
      bucket: "failed",
      label: "lost",
    });
    expect(agentState(terminal({ state: "failed" }), null).bucket).toBe("failed");
  });

  test("Claude's own word wins over its output", () => {
    const busy = terminal({ activity: "busy" });
    expect(agentState(busy, "waiting")).toMatchObject({
      bucket: "waiting",
      label: "waiting on you",
    });
    expect(agentState(terminal({ activity: "idle" }), "busy")).toMatchObject({
      bucket: "working",
      label: "working",
    });
    // A word never seen leaves it to the output.
    expect(agentState(busy, "shell").bucket).toBe("working");
  });

  test("without a word the output decides, and an untracked harness has no data", () => {
    expect(agentState(terminal({ harness: "shell", activity: "busy" }), null).bucket).toBe(
      "working",
    );
    expect(agentState(terminal({ harness: "shell", activity: "idle" }), null)).toMatchObject({
      bucket: "waiting",
      label: "waiting",
    });
    expect(agentState(terminal({ harness: "grok", activity: null }), null)).toMatchObject({
      bucket: "unknown",
      label: "no activity data",
    });
  });
});

describe("board state", () => {
  const none = new Set<string>();
  const claude = (over: Partial<TerminalInfo>) => terminal({ harness: "claude", ...over });

  test("a question waits on you, read or not; a turn waits only until looked at", () => {
    const asks = claude({
      id: "q",
      agent: { sessionId: "s1", state: "needs_you", asks: "question" },
    });
    expect(boardState(asks, null, none)).toMatchObject({ bucket: "waiting", label: "question" });
    const done = claude({ id: "d", agent: { sessionId: "s1", state: "needs_you" } });
    expect(boardState(done, null, new Set(["d"]))).toMatchObject({
      bucket: "waiting",
      label: "done",
    });
    expect(boardState(done, null, none)).toMatchObject({ bucket: "idle", label: "idle" });
  });

  test("a permission waits on you even mid-turn", () => {
    const permit = claude({ agent: { sessionId: "s1", state: "working", asks: "permission" } });
    expect(boardState(permit, null, none)).toMatchObject({
      bucket: "waiting",
      label: "asks permission",
    });
  });

  test("Claude's own waiting word waits; its idle word and a quiet shell are idle", () => {
    expect(boardState(terminal({}), "waiting", none).bucket).toBe("waiting");
    expect(boardState(terminal({}), "idle", none).bucket).toBe("idle");
    const shell = terminal({ id: "s", harness: "shell", activity: "idle" });
    expect(boardState(shell, null, none)).toMatchObject({ bucket: "idle", label: "idle" });
    // A shell nobody looked at since it went quiet still waits, as the Deck says.
    expect(boardState(shell, null, new Set(["s"])).bucket).toBe("waiting");
  });

  test("an ended or broken terminal keeps how it ended", () => {
    expect(boardState(terminal({ state: "exited" }), "idle", new Set(["t"])).bucket).toBe("ended");
    expect(boardState(terminal({ state: "lost" }), null, none).bucket).toBe("failed");
  });
});

describe("agent order and counts", () => {
  const list = [
    terminal({ id: "ended", state: "exited", startedAt: "2026-10-02T12:00:00Z" }),
    terminal({ id: "idle-old", activity: "idle", startedAt: "2026-10-02T08:00:00Z" }),
    terminal({ id: "busy", activity: "busy", startedAt: "2026-10-02T07:00:00Z" }),
    terminal({ id: "idle-new", activity: "idle", startedAt: "2026-10-02T09:00:00Z" }),
    terminal({ id: "lost", state: "lost" }),
    terminal({ id: "grok", harness: "grok", activity: null }),
  ];

  test("working first, then waiting, idle, unknown, failed and ended; the newest first in each", () => {
    expect(sortAgents(list, () => null, new Set(["idle-old"])).map((t) => t.id)).toEqual([
      "busy",
      "idle-old",
      "idle-new",
      "grok",
      "lost",
      "ended",
    ]);
  });

  test("ties keep one order whatever the input order", () => {
    const twins = [terminal({ id: "b" }), terminal({ id: "a" })];
    const ids = (l: TerminalInfo[]) => sortAgents(l, () => null, new Set()).map((t) => t.id);
    expect(ids(twins)).toEqual(["a", "b"]);
    expect(ids([...twins].reverse())).toEqual(["a", "b"]);
  });

  test("Claude's word and a look move a terminal between buckets", () => {
    const status = (t: TerminalInfo) => (t.id === "idle-old" ? "busy" : null);
    expect(countAgents(list, status, new Set(["idle-new"]))).toEqual({
      working: 2,
      waiting: 1,
      idle: 0,
      unknown: 1,
      failed: 1,
      ended: 1,
    });
  });

  test("durations, CPU and memory read the English way", () => {
    expect([45_000, 12 * 60_000, (2 * 60 + 5) * 60_000, -5].map(duration)).toEqual([
      "45 s",
      "12 min",
      "2 h 5 min",
      "0 s",
    ]);
    expect(cpuText(12.5)).toBe("12.5 % CPU");
    expect(memText(300_000)).toBe("293 MB");
    expect(memText(1_572_864)).toBe("1.5 GB");
  });
});

describe("agents page", () => {
  const sh = terminal({
    id: "sh",
    harness: "shell",
    location: "repo:alpha",
    cwd: "/src/alpha",
    activity: "busy",
    lastOutputAt: "2026-10-02T10:00:00Z",
  });
  const cl = terminal({
    id: "cl",
    harness: "claude",
    location: "wt:alpha:fix",
    cwd: "/wt/alpha/fix",
  });
  const done = terminal({
    id: "done",
    harness: "codex",
    state: "exited",
    endedAt: "2026-10-01T08:12:00Z",
  });

  test("rows show state, place, usage, the shell's last line and the right actions", async () => {
    const html = await render(
      {},
      [done, cl, sh],
      snapshot({
        app: [
          {
            id: "sh",
            cpu: 40.5,
            rssKb: 5000,
            lastLine: "building 3/9",
            status: null,
            lastOutputAt: null,
          },
          {
            id: "cl",
            cpu: 15,
            rssKb: 320_000,
            lastLine: null,
            status: "waiting",
            lastOutputAt: null,
          },
        ],
      }),
    );
    // One table, the ones that ask first, then the working; the closed fold below.
    const [second, first, third] = rows(html);
    expect(first).toContain("Shell");
    expect(first).toContain("working");
    expect(first).toContain("40.5 % CPU");
    expect(first).toContain("building 3/9");
    expect(html).toContain(">Last output</th>");
    // Stop sits in the row's "More" menu; an ended row keeps Remove in sight.
    expect(first).toContain('aria-label="More actions for Shell in src/alpha"');
    expect(first).not.toContain('aria-label="Stop ');
    expect(second).toContain("waiting on you");
    expect(second).toContain("313 MB");
    expect(third).toContain("closed");
    expect(third).toContain("ran 12 min");
    expect(third).toContain('aria-label="Remove Codex in work/repo"');
    expect(third).not.toContain("CPU");
    expect(html).toContain("1 working · 1 question · 1 closed · 0 failed");
  });

  test("a terminal the snapshot has not reached yet shows a dash, not zero", async () => {
    const [row] = rows(await render({}, [sh], snapshot()));
    expect(row).toMatch(/>— · running /);
    expect(row).not.toContain("CPU");
  });

  test("View opens the tree node in the Deck with the terminal as a tile; a terminal whose place is gone opens under the app", async () => {
    const orphan = terminal({ id: "orphan", location: "wt:alpha:gone", cwd: "/wt/alpha/gone" });
    const html = await render({}, [cl, orphan]);
    expect(html).toContain('href="/terminals?deck=deck-1&amp;t=cl&amp;node=wt%3Aalpha%3Afix"');
    expect(html).toContain('href="/terminals?deck=deck-1&amp;t=orphan&amp;node=app"');
  });

  test("the filters narrow the list and say how many are left", async () => {
    const byHarness = await render({ h: "shell" }, [sh, cl, done]);
    expect(rows(byHarness)).toHaveLength(1);
    expect(byHarness).toContain("1 of 3");
    const byProject = await render({ p: "wt:alpha:fix" }, [sh, cl, done]);
    expect(rows(byProject)).toHaveLength(1);
    expect(rows(byProject)[0]).toContain("Claude");
    const none = await render({ h: "grok" }, [sh]);
    expect(none).toContain("No terminal matches the filter.");
  });

  test("a full grid disables the button for a terminal not already in it", async () => {
    const grid = (ids: string[]) =>
      writeMembership(() => ({
        version: 1,
        activeId: "deck-1",
        decks: [{ id: "deck-1", name: "Deck 1", ids, layout: null }],
      }));
    try {
      grid(["1", "2", "3", "4", "5", "6"]);
      const html = await render({}, [sh]);
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*title="The grid already has 6 terminals"/);
      grid(["1", "2", "3", "4", "5", "sh"]);
      expect(await render({}, [sh])).not.toContain('disabled=""');
    } finally {
      grid([]);
    }
  });

  test("the header counts only terminals it has read, and a failed project read is said", async () => {
    const counts = /\d+ working/;
    const loading = await renderWith(<AgentsPage search={{}} />, [[["projects"], projects()]]);
    expect(loading).not.toMatch(counts);
    const failed = await renderWith(
      <AgentsPage search={{}} />,
      [[["projects"], projects()]],
      failQuery(["terminals"], undefined, "host down"),
    );
    expect(failed).not.toMatch(counts);
    expect(failed).toContain("host down");
    // Without the projects no terminal has a place: a project filter cannot say "none match".
    const noPlaces = await renderWith(
      <AgentsPage search={{ p: "wt:alpha:fix" }} />,
      [[["terminals"], { terminals: [sh, cl], locations: [] }]],
      failQuery(["projects"], undefined, "envs slow"),
    );
    expect(noPlaces).not.toContain("No terminal matches the filter.");
    expect(noPlaces).toContain("Failed: projects, so the project filter is off (envs slow)");
    // Projects still loading: no place is known yet, so nothing can be said not to match.
    const placing = await renderWith(<AgentsPage search={{ p: "wt:alpha:fix" }} />, [
      [["terminals"], { terminals: [sh, cl], locations: [] }],
    ]);
    expect(placing).not.toContain("No terminal matches the filter.");
  });

  test("a failed snapshot keeps the rows and says what is missing", async () => {
    const html = await renderWith(
      <AgentsPage search={{}} />,
      [
        [["projects"], projects()],
        [["terminals"], { terminals: [sh], locations: [] }],
      ],
      (client) => {
        client
          .getQueryCache()
          .build(client, { queryKey: ["agents"] })
          .setState({
            status: "error",
            error: new Error("ps failed"),
            fetchStatus: "idle",
          });
      },
    );
    expect(rows(html)).toHaveLength(1);
    expect(html).toContain("Failed: usage and last state (ps failed)");
  });

  test("sessions outside the app show their usage and who has no data", async () => {
    const html = await render(
      {},
      [],
      snapshot({
        outside: [
          {
            harness: "claude",
            id: "s-1",
            cwd: "/src/other",
            name: null,
            pid: 601,
            state: "active",
            status: "busy",
            startedAt: null,
            updatedAt: null,
            cpu: 1,
            rssKb: 1024,
          } as AgentsSnapshot["outside"][number],
        ],
        missing: ["grok"],
      }),
    );
    expect(html).toContain("No terminal open in the app.");
    expect(html).toContain("src/other</span>");
    expect(html).toContain(">1 % CPU · 1 MB</span>");
    expect(html).toContain("No data for Grok.");
  });
});

describe("agents page views and activity", () => {
  const cl = terminal({
    id: "cl",
    harness: "claude",
    location: "wt:alpha:fix",
    cwd: "/wt/alpha/fix",
    activity: "busy",
  });
  const sh = terminal({ id: "sh", harness: "shell", location: "repo:alpha", cwd: "/src/alpha" });
  const bars = Array.from({ length: 24 }, (_, i) => (i === 23 ? 2 : i === 0 ? 1 : 0));
  const activity = { to: "2026-10-06T10:00:00.000Z", slotMs: 300_000, calls: { cl: bars } };
  const page = (search: AgentsSearch, extra: [unknown[], unknown][] = []) =>
    renderWith(<AgentsPage search={search} />, [
      [["projects"], projects()],
      [["terminals"], { terminals: [cl, sh], locations: [] }],
      [["agents"], snapshot()],
      ...extra,
    ]);

  test("by state is the default view, and the toggle says which one is on", async () => {
    const html = await page({});
    expect(html).toMatch(/aria-pressed="true"[^>]*>By state</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>Lanes</);
    expect(html).toContain('aria-label="Asking, working and done unread"');
    expect(html).toMatch(/<details aria-label="Closed"(?! open)/);
    const lanes = await page({ v: "lanes" });
    expect(lanes).toMatch(/aria-pressed="true"[^>]*>Lanes</);
    expect(lanes).not.toContain('aria-label="Asking, working and done unread"');
  });

  test("the lanes carry the same rows, facts and actions as the board", async () => {
    const html = await page({ v: "lanes" });
    const lanes = rows(html);
    expect(lanes).toHaveLength(2);
    expect(lanes[0]).toContain("working");
    expect(lanes[0]).toContain('aria-label="Stop Claude in alpha/fix"');
    expect(html).toContain("now");
  });

  test("an agent with model calls shows its bars and their count; one without shows its span", async () => {
    const html = await page({}, [[["agents-activity"], activity]]);
    const [claude] = rows(html).filter((r) => r.includes("Claude"));
    const [shell] = rows(html).filter((r) => r.includes("Shell"));
    // The Calls figure holds the count; a shell (folded idle table row) has none, and its strip draws its span.
    expect(claude).toContain('tabular-nums">3</span>');
    expect(shell).toContain('tabular-nums">—</td>');
    expect(shell).toContain("linear-gradient");
    expect(html).not.toContain("Failed: ");
  });

  test("a failed activity read says so and the strips fall back to the span, never to zero", async () => {
    const html = await renderWith(
      <AgentsPage search={{}} />,
      [
        [["projects"], projects()],
        [["terminals"], { terminals: [cl], locations: [] }],
        [["agents"], snapshot()],
      ],
      (client) => {
        client
          .getQueryCache()
          .build(client, { queryKey: ["agents-activity"] })
          .setState({ status: "error", error: new Error("ingest failed"), fetchStatus: "idle" });
      },
    );
    expect(html).toContain(
      "Failed: model calls, so each strip shows only when it wrote (ingest failed)",
    );
    expect(rows(html)[0]).toContain('tabular-nums">—</span>');
    expect(rows(html)[0]).toContain("linear-gradient");
  });

  test("every failed source is named on one error line, and the state note sits behind its icon", async () => {
    const html = await renderWith(
      <AgentsPage search={{}} />,
      [
        [["projects"], projects()],
        [["terminals"], { terminals: [cl], locations: [] }],
      ],
      (client) => {
        for (const [key, message] of [
          ["agents", "ps failed"],
          ["agents-activity", "ingest failed"],
        ] as const)
          client
            .getQueryCache()
            .build(client, { queryKey: [key] })
            .setState({ status: "error", error: new Error(message), fetchStatus: "idle" });
      },
    );
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html).toMatch(
      /Failed: usage and last state \(ps failed\) · model calls, .*\(ingest failed\)/,
    );
    expect(html).toContain(`aria-label="${STATE_NOTE}"`);
  });
});

// The interval while reads answer, then while they fail.
const pace = (every: unknown) =>
  ["success", "error"].map((status) =>
    (every as (q: { state: { status: string } }) => number)({ state: { status } }),
  );

test("the model calls are read every 30 s and keep TanStack's pause while hidden", () => {
  expect(pace(activityOptions.refetchInterval)).toEqual([30_000, 180_000]);
  expect(activityOptions).not.toHaveProperty("refetchIntervalInBackground");
});

// Bun has no `window`, so TanStack runs as on a server and never starts the interval: the
// pause while the tab is hidden is proven by the e2e (0 requests on a hidden page). Here only
// that nothing turns it off.
test("the snapshot is read every 5 s and keeps TanStack's pause while hidden", () => {
  expect(pace(agentsOptions.refetchInterval)).toEqual([5000, 30_000]);
  expect(agentsOptions).not.toHaveProperty("refetchIntervalInBackground");
});
