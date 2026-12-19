import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PainReading } from "../../../shared/observe/pain.ts";
import {
  cardSpans,
  crewIdle,
  GOLD_FILE,
  pains,
  postMatches,
  precisionOf,
  projectOfLocation,
  type Seat,
} from "./crews.ts";
import { observeDbs } from "./dbs.ts";

const M = 60_000;
const T0 = Date.parse("2026-12-05T10:00:00.000Z");
const at = (min: number) => T0 + min * M;
const iso = (min: number) => new Date(at(min)).toISOString();
const CUT = { from: at(0), to: at(600) };

const seats: Seat[] = [
  { role: "lead", lead: true, sessions: ["s-lead"] },
  { role: "a", lead: false, sessions: ["s-a"] },
  { role: "b", lead: false, sessions: ["s-b"] },
];
const turn = (sessionId: string, from: number, to: number | null) => ({
  sessionId,
  startedAt: at(from),
  endedAt: to === null ? null : at(to),
});

describe("crewIdle", () => {
  test("counts idle members per active minute and whether the lead was busy", () => {
    // Minutes 0-3 active: the lead all four, member a minutes 0-1, member b never.
    const r = crewIdle(seats, [turn("s-lead", 0, 4), turn("s-a", 0, 2)], [], CUT);
    expect(r).toEqual({
      activeMinutes: 4,
      memberMinutes: 8,
      idleMemberMinutes: 6,
      halfIdleMinutes: 4,
      halfIdleLeadBusy: 4,
    });
  });

  test("a minute with members idle and the lead idle too is not the lead's", () => {
    // The lead works minutes 0-1, member a minutes 2-3: half the members idle in all four.
    const r = crewIdle(seats, [turn("s-lead", 0, 2), turn("s-a", 2, 4)], [], CUT);
    expect([r.halfIdleMinutes, r.halfIdleLeadBusy]).toEqual([4, 2]);
  });

  test("leaves out the minutes a card waits on the user", () => {
    const r = crewIdle(seats, [turn("s-lead", 0, 4)], [{ from: at(2), to: at(4) }], CUT);
    expect(r.activeMinutes).toBe(2);
  });

  test("counts a turn for 30 minutes at most", () => {
    const r = crewIdle(seats, [turn("s-a", 0, 300)], [], CUT);
    expect(r.activeMinutes).toBe(30);
  });

  test("an open turn runs to the cut, never past it", () => {
    const r = crewIdle(seats, [turn("s-a", 590, null)], [], CUT);
    expect(r.activeMinutes).toBe(10);
  });

  test("a crew with no members has nothing to measure", () => {
    expect(crewIdle([seats[0] as Seat], [turn("s-lead", 0, 4)], [], CUT).memberMinutes).toBe(0);
  });
});

const post = (id: string, from: string, min: number, text: string, replyTo?: string) => ({
  id,
  from,
  kind: "post" as const,
  text,
  createdAt: iso(min),
  replyTo,
});

describe("postMatches", () => {
  test("finds posts about a turn for a shared resource", () => {
    const m = postMatches(
      [post("p1", "t-a", 1, "@lead **e2e slot?**"), post("p2", "t-a", 2, "@lead **Done.**")],
      CUT,
    );
    expect(m).toEqual({ posts: 2, turn: ["p1"], crossed: [] });
  });

  test("a crossing cites the author's own report written before the ask", () => {
    const posts = [
      post("aaaaaaaa-1", "t-a", 1, "@lead **W2 done.**"),
      post("bbbbbbbb-1", "t-lead", 2, "@a **Is W2 done?**"),
      post("cccccccc-1", "t-a", 3, "@lead **Already done, see aaaaaaaa.**", "bbbbbbbb-1"),
    ];
    expect(postMatches(posts, CUT).crossed).toEqual(["cccccccc-1"]);
  });

  test("no crossing when the cited post is someone else's, or newer than the ask", () => {
    const posts = [
      post("aaaaaaaa-1", "t-b", 1, "@lead **W2 done.**"),
      post("bbbbbbbb-1", "t-lead", 2, "@a **Is W2 done?**"),
      post("dddddddd-1", "t-a", 3, "@lead **W2 done.**"),
      post("cccccccc-1", "t-a", 4, "@lead **Already done: aaaaaaaa, dddddddd.**", "bbbbbbbb-1"),
    ];
    expect(postMatches(posts, CUT).crossed).toEqual([]);
  });

  test("no crossing without the words that say it was already done", () => {
    const posts = [
      post("aaaaaaaa-1", "t-a", 1, "@lead **W2 done.**"),
      post("bbbbbbbb-1", "t-lead", 2, "@a **Is W2 done?**"),
      post("cccccccc-1", "t-a", 3, "@lead **See aaaaaaaa.**", "bbbbbbbb-1"),
    ];
    expect(postMatches(posts, CUT).crossed).toEqual([]);
  });

  test("reads only posts inside the cut, and not proposals", () => {
    const m = postMatches(
      [
        post("p1", "t-a", 700, "e2e slot?"),
        { ...post("p2", "t-a", 1, "e2e slot?"), kind: "proposal" as const },
      ],
      CUT,
    );
    expect(m.posts).toBe(0);
  });
});

test("a card waits from its post until its decision, or stays open", () => {
  const card = (min: number, decided: number | null) =>
    ({
      kind: "proposal",
      createdAt: iso(min),
      decision: decided === null ? null : { state: "approved", at: iso(decided), error: null },
    }) as never;
  expect(cardSpans([card(1, 5), card(2, null)])).toEqual([
    { from: at(1), to: at(5) },
    { from: at(2), to: null },
  ]);
});

test("projectOfLocation names a location as /usage does", () => {
  expect(projectOfLocation("env:poc/acme-frontend")).toBe("poc");
  expect(projectOfLocation("repo:agentic-os")).toBe("agentic-os");
});

test("precisionOf reads the labelled sample", () => {
  expect(precisionOf({ a: true, b: true, c: false, d: true })).toBe(
    "precision 75 % on 4 labelled posts",
  );
  expect(precisionOf(undefined)).toBe("precision not measured yet (no labels)");
});

describe("pains", () => {
  const UNTIL = at(600);
  const W = { since: UNTIL - 7 * 24 * 60 * M, until: UNTIL, now: UNTIL };

  function dbs(dataDir?: string) {
    const app = new Database(":memory:");
    app.exec("CREATE TABLE crews (id TEXT, request_key TEXT, request_body TEXT, body TEXT)");
    app.exec(
      "CREATE TABLE room_posts (id TEXT, crew_id TEXT, request_key TEXT, request_body TEXT, body TEXT, created_at TEXT)",
    );
    app.exec(
      "CREATE TABLE agent_spans (harness TEXT, id TEXT, session_id TEXT, agent_id TEXT, kind TEXT, place_id INTEGER, started_at TEXT, ended_at TEXT, outcome TEXT, starter TEXT, n1 INTEGER, n2 INTEGER)",
    );
    app.exec("CREATE TABLE agent_places (id INTEGER PRIMARY KEY, cwd TEXT, branch TEXT)");
    const slot = (role: string, sessions: string[]) => ({
      role,
      harness: "claude",
      launchRequestId: crypto.randomUUID(),
      terminalId: `t-${role}`,
      state: "launched",
      error: null,
      prompt: "",
      sessions,
    });
    const crew = {
      id: "c1",
      name: "Crew",
      purpose: "p",
      location: "repo:agentic-os",
      slots: [slot("lead", ["s-lead"]), slot("a", ["s-a"]), slot("b", ["s-b"])],
      createdAt: iso(0),
      stoppedAt: null,
    };
    app.run("INSERT INTO crews VALUES (?,?,?,?)", ["c1", "k", "{}", JSON.stringify(crew)]);
    const room = (id: string, min: number, text: string) =>
      app.run("INSERT INTO room_posts VALUES (?,?,?,?,?,?)", [
        id,
        "c1",
        id,
        "{}",
        JSON.stringify({
          id,
          crew: "c1",
          from: "t-a",
          fromRole: "a",
          kind: "post",
          text,
          recipients: [],
          messageIds: [],
          createdAt: iso(min),
        }),
        iso(min),
      ]);
    room("p1", 1, "@lead **e2e slot?**");
    room("p2", 2, "@lead **Done.**");
    room("p3", 700, "@lead **e2e slot?**"); // after the cut
    const span = (session: string, from: number, to: number) =>
      app.run("INSERT INTO agent_spans VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", [
        "claude",
        crypto.randomUUID(),
        session,
        "",
        "turn",
        null,
        iso(from),
        iso(to),
        "done",
        "user",
        0,
        null,
      ]);
    span("s-lead", 0, 4);
    span("s-a", 0, 2);
    return observeDbs({
      app,
      telemetry: null,
      projectOf: (c: string) => c,
      placeProject: new Map(),
      dataDir,
    });
  }

  test("reads D9 to D12 from the crews, their rooms and their turns", async () => {
    const out = (await pains(dbs(), W)).map((r) => PainReading.parse(r));
    expect(out.map((r) => [r.id, r.value])).toEqual([
      ["D9", 75],
      ["D10", 100],
      ["D11", 50],
      ["D12", 0],
    ]);
    expect(out[0]?.byProject).toEqual([{ project: "agentic-os", value: 75, previous: null }]);
    expect(out[2]?.coverage).toContain("precision not measured yet");
  });

  test("names the precision of the labelled sample", async () => {
    const dir = mkdtempSync(join(tmpdir(), "crew-gold-"));
    try {
      mkdirSync(join(dir, "observe"));
      writeFileSync(
        join(dir, GOLD_FILE),
        JSON.stringify({ turn: { p1: true, x: false }, crossed: {} }),
      );
      const out = await pains(dbs(dir), W);
      expect(out[2]?.coverage).toContain("precision 50 % on 2 labelled posts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
