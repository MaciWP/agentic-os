import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../server/db.ts";
import { observeDbs, type PainSource } from "../server/features/observe/dbs.ts";
import type { PainReading } from "../shared/observe/pain.ts";
import {
  forProject,
  harnessLabel,
  LINE_MAX,
  pains,
  projectName,
  render,
  runPains,
} from "./aos-pains.ts";

const NOW = Date.parse("2026-12-05T16:00:00Z");

function app(lastAt: string | null) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE agent_usage (at TEXT NOT NULL)");
  if (lastAt) db.query("INSERT INTO agent_usage VALUES (?)").run(lastAt);
  return observeDbs({
    app: db,
    telemetry: null,
    projectOf: (cwd: string) => `p:${cwd}`,
    placeProject: new Map(),
    backfill: null,
  });
}

const reading = (over: Partial<PainReading>): PainReading => ({
  id: "A1",
  title: "Quota",
  kind: "historical",
  // The cut when nothing was ingested: NOW.
  at: "2026-12-05T16:00:00.000Z",
  since: "2026-11-28T16:00:00.000Z",
  value: 13,
  unit: "%",
  previous: 86,
  better: "lower",
  series: [],
  verdict: "ok",
  action: "Pause the agent that burns most",
  coverage: "all sessions",
  harnesses: ["claude"],
  byProject: null,
  ...over,
});

describe("aos pains", () => {
  test("the cut defaults to the last ingest, and the window ends there", async () => {
    let seen: { since: number; until: number } | undefined;
    const source: PainSource = (_dbs, w) => {
      seen = w;
      return [];
    };
    const r = await pains({}, app("2026-12-05T15:30:00.000Z"), NOW, [source]);
    expect(r.until).toBe("2026-12-05T15:30:00.000Z");
    expect(r.since).toBe("2026-11-28T15:30:00.000Z");
    expect(seen?.until).toBe(Date.parse(r.until));
    expect(r.cursor).toEqual({
      usageToUntil: { rows: 1, lastRowid: 1 },
      telemetryToUntil: null,
    });
  });

  test("--until and --since set the window; no ingest means now", async () => {
    const r = await pains({ until: "2026-12-05T15:00:00Z", since: "1d" }, app(null), NOW, []);
    expect(r).toMatchObject({
      since: "2026-12-04T15:00:00.000Z",
      until: "2026-12-05T15:00:00.000Z",
      lastIngest: null,
    });
    expect((await pains({}, app(null), NOW, [])).until).toBe(new Date(NOW).toISOString());
  });

  test("a bad, local or future --until is refused", async () => {
    await expect(pains({ until: "yesterday" }, app(null), NOW, [])).rejects.toThrow("--until");
    await expect(pains({ until: "2026-12-05T15:00:00" }, app(null), NOW, [])).rejects.toThrow(
      "offset",
    );
    await expect(pains({ until: "2026-12-06T00:00:00Z" }, app(null), NOW, [])).rejects.toThrow(
      "future",
    );
    expect((await pains({ until: "2026-12-05T16:00:00+01:00" }, app(null), NOW, [])).until).toBe(
      "2026-12-05T15:00:00.000Z",
    );
  });

  test("the cursor sees only what the cut sees", async () => {
    const dbs = app("2026-12-05T14:00:00.000Z");
    const before = (await pains({ until: "2026-12-05T15:00:00Z" }, dbs, NOW, [])).cursor;
    dbs.app.query("INSERT INTO agent_usage VALUES (?)").run("2026-12-05T15:30:00.000Z");
    expect((await pains({ until: "2026-12-05T15:00:00Z" }, dbs, NOW, [])).cursor).toEqual(before);
    dbs.app.query("INSERT INTO agent_usage VALUES (?)").run("2026-12-05T14:30:00.000Z");
    expect((await pains({ until: "2026-12-05T15:00:00Z" }, dbs, NOW, [])).cursor).not.toEqual(
      before,
    );
  });

  test("a historical reading of another cut is refused unless it says why it is not comparable", async () => {
    const stale = () => [reading({ at: "2026-12-05T14:00:00.000Z" })];
    await expect(pains({ until: "2026-12-05T15:00:00Z" }, app(null), NOW, [stale])).rejects.toThrow(
      "not cut",
    );
    // Unless it says why it is not comparable: then it is shown as it is.
    const once = () => [
      reading({ at: "2026-12-05T14:00:00.000Z", notComparable: "measured once" }),
    ];
    const r = await pains({ until: "2026-12-05T15:00:00Z" }, app(null), NOW, [once]);
    expect(r.historical[0]).toMatchObject({ at: "2026-12-05T14:00:00.000Z" });
    expect(render(r).split("\n")[1]).toContain("not comparable with the 7 d before: measured once");
    // A reason never lets in a figure from after the cut.
    for (const late of [
      { at: "2026-12-05T16:00:00.000Z" },
      { since: "2026-12-05T15:30:00.000Z" },
    ]) {
      const after = () => [reading({ ...late, notComparable: "measured once" })];
      await expect(
        pains({ until: "2026-12-05T15:00:00Z" }, app(null), NOW, [after]),
      ).rejects.toThrow("not cut");
    }
  });

  test("a bad time in agent_usage names the table", async () => {
    await expect(pains({}, app("not a time"), NOW, [])).rejects.toThrow("agent_usage");
  });

  test("readings are validated, split by class and ordered worst first", async () => {
    const source: PainSource = () => [
      reading({ id: "C1", kind: "live", verdict: "watch", at: "2026-12-05T15:59:00.000Z" }),
      reading({ id: "A2", verdict: "bad" }),
      reading({ id: "A1" }),
    ];
    const r = await pains({}, app(null), NOW, [source]);
    expect(r.historical.map((x) => x.id)).toEqual(["A2", "A1"]);
    expect(r.live.map((x) => x.id)).toEqual(["C1"]);
    expect(r.costMs).toHaveLength(1);
    const lines = render(r, true).split("\n");
    expect(lines[1]).toStartWith("A2 BAD");
    expect(lines[2]).toStartWith("C1 WATCH");
    expect(lines[2]).toContain("live at 2026-12-05T15:59:00.000Z");
    expect(lines[3]).toContain("-73 vs the 7 d before (better)");
  });

  test("a source that breaks the contract fails, it is never printed half", async () => {
    const bad = (() => [{ ...reading({}), id: "Z9" }]) as PainSource;
    await expect(pains({}, app(null), NOW, [bad])).rejects.toThrow();
  });

  test("no data is said, never shown as zero", async () => {
    const r = await pains({}, app(null), NOW, [() => [reading({ value: null })]]);
    expect(render(r)).toContain("Quota: no data · no figure for this window");
    const young = await pains({}, app(null), NOW, [
      () => [
        reading({ value: null, notComparable: "counting since 12:09Z; first figure due 18:09Z" }),
      ],
    ]);
    expect(render(young)).toContain(
      "Quota: no data · no figure yet: counting since 12:09Z; first figure due 18:09Z",
    );
  });

  test("each line says which agents it covers", async () => {
    expect(harnessLabel(["claude"])).toBe("Claude only");
    expect(harnessLabel(["claude", "codex"])).toBe("Claude + Codex");
    const r = await pains({}, app(null), NOW, [() => [reading({})]]);
    expect(render(r, true)).toContain("Claude only: all sessions");
  });

  const split = reading({
    value: 10,
    previous: 4,
    unit: "count",
    byProject: [
      { project: "agentic-os", value: 7, previous: 1 },
      { project: "poneglyph", value: 3, previous: 3 },
    ],
  });

  test("--project gives that project's figure, and says when a pain cannot be split", async () => {
    const report = await pains({}, app(null), NOW, [() => [split, reading({ id: "A2" })]]);
    const one = forProject(report, "poneglyph");
    const [a1, a2] = [
      one.historical.find((r) => r.id === "A1"),
      one.historical.find((r) => r.id === "A2"),
    ];
    expect(a1).toMatchObject({
      value: 3,
      previous: 3,
      verdict: "unknown",
      byProject: [{ project: "poneglyph" }],
    });
    expect(a1?.coverage).toContain("all projects are ok");
    // Account wide: the whole figure stays, and the line says it is not the project's.
    expect(a2).toMatchObject({ value: 13, title: "Quota (account wide)" });
    expect(a2?.coverage).toStartWith("not split by project");
    expect(render({ ...one, live: [] })).toContain("(account wide): 13 %");
    expect(forProject(report, "nowhere").historical[0]?.value).toBeNull();
    // A project with no figure never borrows the whole's reason as its own.
    const gap = { ...report, historical: [{ ...split, notComparable: "backfill gap" }] };
    expect(forProject(gap, "nowhere").historical[0]?.notComparable).toBeUndefined();
    expect(forProject(gap, "poneglyph").historical[0]?.notComparable).toBe("backfill gap");
    // When the whole has no figure either, the reason is the project's too.
    const young = {
      ...report,
      historical: [{ ...split, value: null, notComparable: "no tag yet" }],
    };
    expect(forProject(young, "poneglyph").historical[0]?.notComparable).toBe("no tag yet");
    // The snapshot day dates the whole's previous figure, never a project's.
    const dated = { ...report, live: [{ ...split, previousAt: new Date(NOW).toISOString() }] };
    expect(forProject(dated, "poneglyph").live[0]?.previousAt).toBeUndefined();
    await expect(pains({ project: "nowhere" }, app(null), NOW, [() => [split]])).rejects.toThrow(
      "unknown project nowhere; known: agentic-os, poneglyph",
    );
    // No source judges one project: it never borrows the whole's verdict.
    const bad = {
      ...split,
      verdict: "bad" as const,
      byProject: [{ project: "x", value: 1, previous: 1 }],
    };
    expect(
      (await pains({ project: "x" }, app(null), NOW, [() => [bad]])).historical[0]?.verdict,
    ).toBe("unknown");
  });

  test("a path names the project it is in; all and nothing mean the whole", async () => {
    const dbs = { projectOf: (cwd: string) => `p:${cwd}` };
    expect(projectName(undefined, dbs)).toBeNull();
    expect(projectName("all", dbs)).toBeNull();
    expect(projectName("agentic-os", dbs)).toBe("agentic-os");
    expect(projectName("/tmp/x", dbs)).toBe("p:/tmp/x");
    expect(projectName(".", dbs)).toBe(`p:${process.cwd()}`);
    expect(projectName("~/x", dbs)).toBe(`p:${homedir()}/x`);
  });

  test("the whole names the worst project, by the measure's direction", async () => {
    const line = render(await pains({}, app(null), NOW, [() => [split]]), true);
    expect(line).toContain("largest project agentic-os: 7");
    const higher = { ...split, unit: "%", better: "higher" as const };
    expect(render(await pains({}, app(null), NOW, [() => [higher]]), true)).toContain(
      "worst project poneglyph: 3 %",
    );
  });

  test("runPains reads a data folder, prints JSON, and fails on a folder with no database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pains-"));
    try {
      // The real schema: the registry's sources read their own tables.
      openDb(join(dir, "agentic-os.db")).close();
      const out: string[] = [];
      expect(await runPains({ json: true }, (s) => out.push(s), dir, NOW)).toBe(0);
      expect(JSON.parse(out.join(""))).toMatchObject({ until: new Date(NOW).toISOString() });
      await expect(runPains({}, () => {}, join(dir, "none"), NOW)).rejects.toThrow(
        "does not exist",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // Every source, with B2/B6/B9 reading the real ~/.claude logs (2 s alone), on a loaded host.
  }, 90_000);

  test("within a verdict the figure that worsened most leads; a live one with no history is not new", async () => {
    const r = await pains({}, app(null), NOW, [
      () => [
        reading({ id: "A5", kind: "live", verdict: "bad", previous: null, value: 177 }),
        reading({ id: "C1", verdict: "bad", previous: 6.5, value: 13 }),
        reading({ id: "B1", verdict: "bad", previous: 83.1, value: 82.9, better: "higher" }),
      ],
    ]);
    const lines = render(r).split("\n");
    expect(lines.slice(1).map((l) => l.slice(0, 2))).toEqual(["C1", "B1", "A5"]);
    expect(lines[3]).toContain("read now, no history to compare");
  });

  test("a default line fits 160 columns; --wide adds the coverage", async () => {
    const long = reading({ action: "x".repeat(300), coverage: "every Claude session" });
    const r = await pains({}, app(null), NOW, [() => [long]]);
    const short = render(r).split("\n")[1] ?? "";
    expect(short.length).toBe(LINE_MAX);
    expect(short).not.toContain("every Claude session");
    expect(render(r, true)).toContain("Claude only: every Claude session");
  });

  test("a figure whose window before covers less prints the reason, never a change", async () => {
    const r = await pains({}, app(null), NOW, [
      () => [reading({ value: 455, previous: 52, notComparable: "run log started 12-02" })],
    ]);
    const line = render(r).split("\n")[1];
    expect(line).toContain("not comparable with the 7 d before: run log started 12-02");
    expect(line).not.toContain("+403");
  });

  test("two readings with one id fail the run", async () => {
    await expect(pains({}, app(null), NOW, [() => [reading({}), reading({})]])).rejects.toThrow(
      "two readings share id A1",
    );
  });

  test("a figure that is not comparable never leads its verdict on its jump", async () => {
    const r = await pains({}, app(null), NOW, [
      () => [
        reading({
          id: "B5",
          verdict: "bad",
          value: 455,
          previous: 4,
          notComparable: "log started",
        }),
        reading({ id: "C1", verdict: "bad", value: 13, previous: 6.5 }),
      ],
    ]);
    expect(r.historical.map((x) => x.id)).toEqual(["C1", "B5"]);
  });

  test("a report keeps a daily snapshot, and a week later live figures compare with it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pains-snap-"));
    try {
      const dbs = { ...app(null), dataDir: dir };
      const a5 = (value: number, at: number) => () => [
        reading({
          id: "A5",
          kind: "live",
          since: null,
          previous: null,
          value,
          at: new Date(at).toISOString(),
        }),
      ];
      await pains({}, dbs, NOW, [a5(177, NOW)]);
      const week = NOW + 7 * 86_400_000;
      const r = await pains({ until: new Date(NOW).toISOString(), since: "1d" }, dbs, week, [
        a5(131, week),
      ]);
      expect(r.live[0]).toMatchObject({ previous: 177, previousAt: new Date(NOW).toISOString() });
      // The change names the snapshot's day, never the 1 d window asked.
      expect(render(r)).toContain("-46 vs 2026-12-05 (better)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
