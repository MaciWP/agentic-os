import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { PainReading } from "../../../shared/observe/pain.ts";
import { observeDbs } from "./dbs.ts";
import {
  a5Reading,
  checkOutcomes,
  checkReadings,
  criticRounds,
  d3Reading,
  pains,
  workFailures,
} from "./work.ts";

const NOW = Date.parse("2026-12-05T16:00:00.000Z");
const H = 3_600_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const msg = (status: string, at: number, to = "a1") =>
  ({ to, status, createdAt: ago(at), project: "p1" }) as never;
const res = (status: string, at: number, owner = "t1") =>
  ({ owner, status, createdAt: ago(at), project: owner === "t2" ? "p2" : "p1" }) as never;

describe("workFailures", () => {
  test("counts failed and uncertain messages of the last 24 h only", () => {
    const f = workFailures(
      [
        msg("failed", 1 * H),
        msg("uncertain", 23 * H, "a2"),
        msg("failed", 25 * H), // older than the window
        msg("delivered", 1 * H),
        msg("failed", -1 * H), // after the cut
      ],
      [],
      NOW,
    );
    expect(f.messages).toEqual({ count: 2, oldestMs: 23 * H, recipients: 2 });
  });

  test("counts every orphaned reservation, whatever its age", () => {
    const f = workFailures(
      [],
      [res("orphaned", 40 * 24 * H), res("orphaned", H, "t2"), res("active", H)],
      NOW,
    );
    expect(f.orphans).toEqual({ count: 2, oldestMs: 40 * 24 * H, owners: 2 });
    expect(f.byProject).toEqual([
      { project: "p1", value: 1 },
      { project: "p2", value: 1 },
    ]);
  });
});

describe("a5Reading", () => {
  test("nothing failed reads ok, live, with no history", () => {
    const r = PainReading.parse(a5Reading(workFailures([], [], NOW), NOW));
    expect(r).toMatchObject({
      id: "A5",
      kind: "live",
      value: 0,
      verdict: "ok",
      since: null,
      series: [],
    });
    expect(r.at).toBe(new Date(NOW).toISOString());
  });

  test("an orphan reads bad and names its release", () => {
    const r = a5Reading(workFailures([msg("failed", H)], [res("orphaned", 3 * 24 * H)], NOW), NOW);
    expect(r.value).toBe(2);
    expect(r.verdict).toBe("bad");
    expect(r.action).toContain("Release");
    expect(r.coverage).toContain("oldest 3 d");
  });
});

describe("pains", () => {
  test("reads the coordination tables and ignores the rows it does not count", async () => {
    const app = new Database(":memory:");
    app.exec(`CREATE TABLE coordination_records (id TEXT PRIMARY KEY, kind TEXT, request_key TEXT, request_body TEXT, body TEXT);
      CREATE TABLE coordination_reservations (id TEXT PRIMARY KEY, path TEXT, body TEXT);
      CREATE TABLE terminal_sessions (id TEXT PRIMARY KEY, cwd TEXT);
      CREATE TABLE agent_events (harness TEXT, id TEXT, kind TEXT, session_id TEXT, place_id INTEGER, agent TEXT, name TEXT, detail TEXT, ms INTEGER, at TEXT, size INTEGER);
      INSERT INTO terminal_sessions VALUES ('a1', '/repo/one');`);
    const put = (t: string, id: string, body: object, kind = "message") =>
      t === "r"
        ? app.run("INSERT INTO coordination_records VALUES (?,?,?,?,?)", [
            id,
            kind,
            id,
            "{}",
            JSON.stringify(body),
          ])
        : app.run("INSERT INTO coordination_reservations VALUES (?,?,?)", [
            id,
            id,
            JSON.stringify(body),
          ]);
    put("r", "m0", { to: "x@pc", status: "failed", createdAt: ago(H) });
    put("r", "m1", { to: "a1", status: "failed", createdAt: ago(H), text: "x", extra: 1 });
    put("r", "m2", { to: "a1", status: "delivered", createdAt: ago(H) });
    put("s", "r1", {
      owner: "t1",
      status: "orphaned",
      createdAt: ago(48 * H),
      path: "/x",
      root: "/repo/one",
    });
    const ev = (
      session: string,
      kind: string,
      name: string,
      at: number,
      harness = "claude",
      detail = "",
    ) =>
      app.run(
        "INSERT INTO agent_events (harness, id, kind, session_id, place_id, agent, name, detail, at) VALUES (?,?,?,?,?,?,?,?,?)",
        [harness, `${session}${name}${at}`, kind, session, 1, "", name, detail, ago(at)],
      );
    ev("s1", "tool", "Edit", H);
    ev("s1", "subagent", "critic", 2 * H);
    ev("s1", "subagent", "critic", 3 * H);
    ev("s2", "tool", "Edit", H, "codex");
    ev("s3", "tool", "Bash", 5 * H, "claude", "check-fail:test");
    ev("s3", "tool", "Read", 4 * H);
    ev("s3", "tool", "Bash", 3.5 * H, "claude", "check:test");
    ev("s4", "tool", "Bash", 3 * H, "codex", "check-fail:test");
    const [r, d3, d1, d2] = await pains(
      observeDbs({
        app,
        telemetry: null,
        projectOf: (cwd: string) => cwd.split("/").pop() ?? "",
        placeProject: new Map([[1, "one"]]),
      }),
      { since: NOW - 7 * 24 * H, until: NOW, now: NOW },
    );
    expect(r?.value).toBe(3);
    expect(r?.byProject).toEqual([
      { project: "one", value: 2, previous: null },
      { project: "other", value: 1, previous: null },
    ]);
    expect(d3).toMatchObject({ id: "D3", value: 2, harnesses: ["claude"] });
    expect(d3?.byProject).toEqual([{ project: "one", value: 2, previous: null }]);
    expect(d1).toMatchObject({ id: "D1", value: 50, unit: "%", harnesses: ["claude"] });
    expect(d2).toMatchObject({ id: "D2", value: 2 });
    for (const x of [r, d3, d1, d2]) PainReading.parse(x);
  });
});

describe("D3 critic rounds per change", () => {
  const e = (session: string, name: string, at: number) => ({
    session_id: session,
    place_id: 1,
    name,
    at: ago(at),
    project: session === "s3" ? "two" : "one",
  });
  const W = { since: NOW - 7 * 24 * H, until: NOW, now: NOW };

  test("counts critics over sessions that edited, inside the cut only", () => {
    const r = criticRounds(
      [
        e("s1", "Edit", H),
        e("s1", "critic", H),
        e("s2", "Write", H),
        e("s1", "critic", 8 * 24 * H),
      ],
      { from: W.since, to: W.until },
    );
    expect(r).toEqual({ critics: 1, edited: 2, perChange: 0.5 });
  });

  test("no edited session reads null, never zero", () => {
    expect(
      criticRounds([e("s1", "critic", H)], { from: W.since, to: W.until }).perChange,
    ).toBeNull();
  });

  test("reads per week with the week before, per project", () => {
    const r = PainReading.parse(
      d3Reading(
        [
          e("s1", "Edit", H),
          e("s1", "critic", H),
          e("s1", "critic", 2 * H),
          e("s3", "Edit", H),
          e("s0", "Edit", 8 * 24 * H),
          e("s0", "critic", 8 * 24 * H),
        ],
        W,
      ),
    );
    expect(r.value).toBe(1);
    expect(r.previous).toBe(1);
    expect(r.series).toHaveLength(5);
    // s0 worked in "one" only the week before: it counts there, not in this week's figure.
    expect(r.byProject).toEqual([
      { project: "one", value: 2, previous: 1 },
      { project: "two", value: 0, previous: null },
    ]);
  });
});

describe("D1 and D2 from check tags", () => {
  const W = { since: NOW - 7 * 24 * H, until: NOW, now: NOW };
  const CUT = { from: W.since, to: NOW };
  const tool = (session: string, detail: string, at: number, project = "one", agent = "") => ({
    session_id: session,
    agent,
    place_id: 1,
    detail,
    at: ago(at),
    project,
  });

  test("counts runs, failures, re-runs, never green and calls to green per session", () => {
    const k = checkOutcomes(
      [
        tool("s1", "check-fail:test", 10 * H),
        tool("s1", "", 9 * H),
        tool("s1", "check-fail:test", 8 * H),
        tool("s1", "check-denied:lint", 7 * H), // never ran
        tool("s1", "check:test", 6 * H), // green 4 calls after the first failure
        tool("s2", "check-fail:types", 5 * H), // never green
        tool("s2", "check:test", 4 * H), // another kind does not close it
        tool("s3", "check:lint", 30 * 24 * H), // outside the cut
        tool("s1", "check:types", 9.5 * H, "one", "sub"), // a subagent: its own sequence
      ],
      CUT,
    );
    expect(k).toEqual({
      runs: 6,
      failed: 3,
      rerun: 2,
      neverGreen: 1,
      failedShare: 50,
      callsToGreen: 4,
    });
  });

  test("no run reads null, never zero", () => {
    expect(checkOutcomes([tool("s1", "", H)], CUT)).toMatchObject({
      failedShare: null,
      callsToGreen: null,
    });
  });

  test("weeks before the first tag are no data, and a partial week is not comparable", () => {
    const [d1, d2] = checkReadings(
      [tool("s1", "check-fail:e2e", 2 * H), tool("s1", "check:e2e", H, "two")],
      NOW - 3 * H,
      W,
    );
    expect(d1?.series.slice(0, 4).every((p) => p.value === null)).toBe(true);
    expect(d1).toMatchObject({ value: 50, previous: null, verdict: "unknown" });
    expect(d1?.notComparable).toContain("check tags start");
    expect(d2?.value).toBe(1);
    // A cut that ends before the first tag has no figure and says when it is due.
    const [early] = checkReadings([], NOW + 3 * H, W);
    expect(early).toMatchObject({ value: null });
    expect(early?.notComparable).toBe(
      `counting since ${ago(-3 * H)}; first figure due ${ago(-3 * H)}`,
    );
    // The session moved to "two" after its first check: it stays whole under "one".
    expect(d2?.byProject).toEqual([{ project: "one", value: 1, previous: null }]);
  });

  test("no tag at all reads no data everywhere", () => {
    const [d1] = checkReadings([], null, W);
    expect(d1?.value).toBeNull();
    expect(d1?.notComparable).toBe("no tagged check yet; first figure due at the first tagged run");
    expect(d1?.coverage).toContain("No tagged check yet.");
  });
});
