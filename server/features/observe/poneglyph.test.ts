import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PainReading } from "../../../shared/observe/pain.ts";
import { observeDbs } from "./dbs.ts";
import { dbPains as pains, poneglyphPains } from "./poneglyph.ts";

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();
const until = Date.parse("2026-12-05T15:00:00.000Z");
const w = { since: until - 7 * DAY, until, now: until + 60_000 };

function db() {
  const d = new Database(":memory:");
  d.exec(`CREATE TABLE agent_events (harness TEXT, id TEXT, kind TEXT, agent TEXT DEFAULT '', place_id INTEGER, session_id TEXT DEFAULT '',
    name TEXT, detail TEXT DEFAULT '', ms INTEGER, at TEXT)`);
  return d;
}

let n = 0;
function add(d: Database, at: number, row: Partial<Record<string, string | number>>) {
  const r = {
    harness: "claude",
    id: `e${n++}`,
    kind: "turn",
    agent: "",
    name: "x",
    detail: "",
    ms: null,
    place_id: 1,
    ...row,
  };
  d.query(
    "INSERT INTO agent_events (harness, id, kind, agent, place_id, name, detail, ms, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    r.harness,
    r.id,
    r.kind,
    r.agent,
    r.place_id,
    r.name,
    r.detail,
    r.ms,
    new Date(at).toISOString(),
  );
}
// A later, ungraded prompt in the same session: it closes every turn before it.
const close = (d: Database) => add(d, until - 1000, { kind: "turn", detail: "" });
const turn = (d: Database, at: number, rules: Record<string, 0 | 1>, agent = "") =>
  add(d, at, { kind: "turn", detail: JSON.stringify(rules), agent });

const dbs = (d: Database) =>
  observeDbs({
    app: d,
    telemetry: null,
    projectOf: (cwd: string) => cwd,
    placeProject: new Map([
      [1, "alpha"],
      [2, "beta"],
    ]),
  });
const byId = (d: Database) => new Map(pains(dbs(d), w).map((p) => [p.id, p]));

describe("poneglyph pains", () => {
  test("every reading parses as the contract", () => {
    for (const p of pains(dbs(db()), w)) expect(PainReading.parse(p)).toEqual(p);
  });

  test("an empty window is unknown, never zero", () => {
    const p = byId(db());
    for (const id of ["B1", "B4", "B5"]) {
      expect(p.get(id)?.value).toBeNull();
      expect(p.get(id)?.verdict).toBe("unknown");
    }
  });

  test("B1 counts CLAUDE.md rules only, main agent, inside the cut, and names the worst rule", () => {
    const d = db();
    for (let i = 0; i < 10; i++)
      turn(d, until - DAY, { "C-MODEL": i < 2 ? 1 : 0, "C-STOP": 1, "S-BOLD": 0 });
    turn(d, until - DAY, { "C-STOP": 0 }, "Explore"); // subagent: out
    turn(d, until + 1, { "C-STOP": 0 }); // after the cut: out
    turn(d, w.since, { "C-STOP": 0 }); // on the start edge: previous window
    add(d, until - DAY, { kind: "turn", detail: "" }); // not graded: out
    close(d);
    const b1 = byId(d).get("B1");
    expect(b1?.value).toBe(60); // (2 + 10) / 20
    expect(b1?.previous).toBe(0);
    expect(b1?.verdict).toBe("bad");
    expect(b1?.action).toContain("C-MODEL");
    expect(b1?.series.at(-1)).toEqual({ weekStart: new Date(w.since).toISOString(), value: 60 });
    expect(b1?.series).toHaveLength(5);
  });

  test("a turn still open at the cut does not count: its judgement can still change", () => {
    const d = db();
    turn(d, until - 2 * DAY, { "C-STOP": 1 });
    turn(d, until - DAY, { "C-STOP": 0 }); // the session's last prompt before the cut
    turn(d, until + 1, { "C-STOP": 1 }); // its next prompt, after the cut
    expect(byId(d).get("B1")?.value).toBe(100);
  });

  test("B4 passes a turn only when ROBIN, es-ES and tics all hold", () => {
    const d = db();
    turn(d, until - DAY, { "S-ROBIN": 1, "S-ESES": 1, "S-TICS": 1 });
    turn(d, until - DAY, { "S-ROBIN": 0, "S-ESES": 1, "S-TICS": 1 });
    turn(d, until - DAY, { "C-STOP": 1 }); // no style marker: not graded
    close(d);
    expect(byId(d).get("B4")?.value).toBe(50);
  });

  test("B4 splits by project, largest first, with the window before", () => {
    const d = db();
    const ok = JSON.stringify({ "S-ROBIN": 1, "S-ESES": 1, "S-TICS": 1 });
    const bad = JSON.stringify({ "S-ROBIN": 0, "S-ESES": 1, "S-TICS": 1 });
    add(d, until - DAY, { kind: "turn", detail: ok, place_id: 2 });
    add(d, until - DAY, { kind: "turn", detail: bad, place_id: 2 });
    add(d, until - DAY, { kind: "turn", detail: ok, place_id: 1 });
    add(d, until - 8 * DAY, { kind: "turn", detail: bad, place_id: 1 });
    close(d);
    expect(byId(d).get("B4")?.byProject).toEqual([
      { project: "beta", value: 50, previous: null },
      { project: "alpha", value: 100, previous: 0 },
    ]);
    expect(byId(d).get("B5")?.byProject).toBeNull();
    expect(byId(d).get("B4")?.coverage).toContain(
      "per project (the base of each share): beta 2, alpha 1",
    );
  });

  test("B5 takes timeouts from transcript lines and errors from the run log, never double", () => {
    const d = db();
    // Run-log ids carry the run's time first, as hook-runs.ts writes them.
    const runId = (k: string) => `run:${new Date(until - DAY).toISOString()}:s:${k}`;
    const hook = (id: string, name: string, detail: string, ms = 10) =>
      add(d, until - DAY, { kind: "hook", id, name, detail, ms });
    hook(runId("a"), "critic-bash-guard.ts", "block");
    hook("tx:a", "PreToolUse:Bash", "block"); // the same block seen in the transcript
    hook(runId("b"), "turn-nudges.ts", "error");
    hook("tx:b", "security-gate.ts", "timeout");
    hook("tx:c", "security-gate.ts", "timeout");
    hook(runId("c"), "security-gate.ts", "ok", 3_600_000);
    const b5 = byId(d).get("B5");
    expect(b5?.value).toBe(3);
    expect(b5?.verdict).toBe("watch");
    expect(b5?.action).toContain("security-gate.ts: 2 timeouts");
    expect(b5?.coverage).toContain("3 logged runs");
    expect(b5?.coverage).toContain("1 blocks");
  });

  test("B5 points at the host when no hook holds half of the timeouts", () => {
    const d = db();
    for (const [i, name] of ["a.ts", "a.ts", "b.ts", "c.ts", "d.ts"].entries())
      add(d, until - DAY, { kind: "hook", id: `tx:${i}`, name, detail: "timeout" });
    expect(byId(d).get("B5")?.action).toBe(
      "Check host load first (C1, C6): 4 hooks timed out, the most a.ts: 2 timeouts of 5",
    );
  });

  test("file pains: no logs is unknown, and B9 counts notes naming missing repo files", async () => {
    const d = db();
    d.exec(`CREATE TABLE agent_places (id INTEGER, cwd TEXT, branch TEXT);
      CREATE TABLE agent_usage (harness TEXT, session_id TEXT, place_id INTEGER, agent TEXT, at TEXT);
      CREATE TABLE effort_judge_runs (id TEXT, span_from TEXT, span_to TEXT, trigger TEXT,
        state TEXT, turns INTEGER, judged INTEGER, unmatched INTEGER, usd REAL, verdicts TEXT,
        error TEXT, started_at TEXT, finished_at TEXT);`);
    const home = mkdtempSync(join(tmpdir(), "observe-poneglyph-"));
    const repo = join(home, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(join(repo, "server"), { recursive: true });
    writeFileSync(join(repo, "server", "here.ts"), "");
    d.query("INSERT INTO agent_places VALUES (1, ?, 'main')").run(repo);
    const memory = join(home, ".claude", "projects", repo.replace(/[/.]/g, "-"), "memory");
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(memory, "MEMORY.md"), "- [a](a.md)\n- [b](b.md)\n");
    writeFileSync(join(memory, "a.md"), "see `server/here.ts:3`");
    writeFileSync(join(memory, "b.md"), "see `server/gone.ts` and `server/here.ts`");
    const all = await poneglyphPains(home)(
      { ...dbs(d), projectOf: () => "repo" },
      { ...w, now: Date.now() },
    );
    for (const p of all) expect(PainReading.parse(p)).toEqual(p);
    const by = new Map(all.map((p) => [p.id, p]));
    expect([...by.keys()]).toEqual(["B1", "B4", "B5", "B2", "B6", "B9"]);
    expect(by.get("B2")?.value).toBeNull();
    expect(by.get("B6")?.verdict).toBe("unknown");
    expect(by.get("B6")?.action).toContain("does not exist");
    // A week judged after the cut does not count; one older than 14 days is "judge behind".
    const run = d.query(
      "INSERT INTO effort_judge_runs (id, span_from, span_to, trigger, state, turns, judged, unmatched, usd, verdicts, error, started_at, finished_at) VALUES (?, ?, ?, 'auto', 'done', 0, 0, 0, 0, '[]', NULL, ?, ?)",
    );
    run.run(
      "old",
      iso(until - 22 * DAY),
      iso(until - 15 * DAY),
      iso(until - 15 * DAY),
      iso(until - 15 * DAY),
    );
    run.run("late", iso(until - 7 * DAY), iso(until), iso(until + 1000), iso(until + 2000));
    const b6 = (await poneglyphPains(home)({ ...dbs(d), projectOf: () => "repo" }, w)).find(
      (p) => p.id === "B6",
    );
    expect(b6?.since).toBe(iso(until - 22 * DAY));
    expect(b6?.verdict).toBe("unknown");
    expect(b6?.action).toContain(
      `Judge behind: its newest finished week ends ${iso(until - 15 * DAY).slice(5, 10)}`,
    );
    expect(b6?.coverage).toContain(`judged ${iso(until - 15 * DAY).slice(5, 10)}`);
    const b9 = by.get("B9");
    expect(b9?.kind).toBe("live");
    expect(b9?.value).toBe(1);
    expect(b9?.byProject).toEqual([{ project: "repo", value: 1, previous: null }]);
    expect(b9?.coverage).toContain("2 notes in 1 project memories");
  });
});
