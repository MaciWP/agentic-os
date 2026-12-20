import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UI_CONTROLS } from "../../../shared/observe/controls.ts";
import { PainReading } from "../../../shared/observe/pain.ts";
import { ROUTES } from "../../remote-routes.ts";
import { observeDbs } from "./dbs.ts";
import {
  c5Reading,
  entryDates,
  featureOf,
  firstAdded,
  pains,
  ROUTES_SPEC,
  unusedRows,
} from "./usage-left.ts";

const DAY = 86_400_000;
const UNTIL = Date.parse("2026-12-05T15:00:00.000Z");
const W = { since: UNTIL - 7 * DAY, until: UNTIL, now: UNTIL };
const minute = (ms: number) => Math.floor(ms / 60_000);

function telemetry(rows: [number, string, string, number][]) {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE histo_minute (minute INTEGER, metric TEXT, key TEXT, n INTEGER,
    errors INTEGER, sum REAL, max REAL, buckets TEXT, PRIMARY KEY (minute, metric, key))`);
  for (const [m, metric, key, n] of rows)
    db.run("INSERT INTO histo_minute VALUES (?,?,?,?,0,0,0,'')", [m, metric, key, n]);
  return db;
}
const OLD = UNTIL - 60 * DAY;
const iso = (ms: number) => new Date(ms).toISOString();
// A data folder whose stamps date every entry 60 days back, so readings do not hang on git.
function oldStamps(): string {
  const dir = mkdtempSync(join(tmpdir(), "usage-left-"));
  const all = (xs: readonly string[]) => Object.fromEntries(xs.map((x) => [x, iso(OLD)]));
  writeFileSync(
    join(dir, "observe-inventory.json"),
    JSON.stringify({ C5: all(Object.keys(ROUTES)), C5b: all(UI_CONTROLS) }),
  );
  return dir;
}
const dbs = (telemetry: Database | null, dataDir: string | undefined = oldStamps()) =>
  observeDbs({
    app: new Database(":memory:"),
    telemetry,
    projectOf: () => "p",
    placeProject: new Map<number, string>(),
    dataDir,
  });
const CUTS = [
  { from: W.since - 7 * DAY, to: W.since },
  { from: W.since, to: UNTIL },
];

describe("C5 routes nobody called", () => {
  test("featureOf names the segment after /api", () => {
    expect(featureOf("GET /api/git/status")).toBe("git");
    expect(featureOf("GET /")).toBe("other");
  });

  test("counts zero-call routes per week, ignores calls outside the cut and non-route metrics", async () => {
    const routes = Object.keys(ROUTES);
    const [a, b] = routes as [string, string];
    const db = telemetry([
      [minute(UNTIL - 40 * DAY), "route", a, 1], // history start, long before the window
      [minute(UNTIL - DAY), "route", a, 5],
      [minute(UNTIL - DAY), "op", b, 9], // an op, not a route
      [minute(UNTIL + 60_000), "route", b, 1], // after the cut
      [minute(UNTIL - 8 * DAY), "route", b, 2], // the week before
    ]);
    const [r] = await pains(dbs(db), W);
    const reading = PainReading.parse(r);
    expect(reading.value).toBe(routes.length - 1);
    expect(reading.previous).toBe(routes.length - 1);
    expect(reading.series).toHaveLength(5);
    expect(reading.verdict).toBe("watch");
    expect(reading.at).toBe(new Date(UNTIL).toISOString());
  });

  test("weeks before the first stored minute are no data, and short history is too early", async () => {
    const [a] = Object.keys(ROUTES) as [string];
    const [r] = await pains(dbs(telemetry([[minute(UNTIL - 3 * DAY), "route", a, 1]])), W);
    expect(r?.value).toBeNull();
    expect(r?.series.every((p) => p.value === null)).toBe(true);
    expect(r?.verdict).toBe("unknown");
    expect(r?.coverage).toContain("Too early: counting since 2026-12-02, 3 days");
  });

  test("no telemetry file reads unknown with no data", async () => {
    const [r] = await pains(dbs(null), W);
    expect(r).toMatchObject({ id: "C5", value: null, verdict: "unknown", byProject: null });
  });

  test("all routes called reads ok", () => {
    const calls = new Map([["GET /api/a", 1]]);
    const r = c5Reading(
      ROUTES_SPEC,
      ["GET /api/a"],
      [calls, calls],
      CUTS,
      UNTIL - 30 * DAY,
      W,
      new Map([["GET /api/a", OLD]]),
    );
    expect(r).toMatchObject({ value: 0, previous: 0, verdict: "ok" });
  });

  test("an entry counts from its entry date: under 14 days it is too early, after the cut absent", () => {
    const calls = new Map<string, number>();
    const read = (since: Map<string, number>) =>
      c5Reading(ROUTES_SPEC, [...since.keys()], [calls, calls], CUTS, OLD, W, since);
    const base = new Map([
      ["GET /api/old", OLD],
      ["GET /api/edge", UNTIL - 14 * DAY], // exactly 14 days: counts
      ["GET /api/young", UNTIL - 5 * DAY],
    ]);
    const r = read(base);
    expect(r.value).toBe(2);
    // The week before ends 7 days earlier: only the old route was 14 days old then.
    expect(r.previous).toBe(1);
    // The rise is an entry that aged in, not a new unused one: no change is printed.
    expect(r.notComparable).toBe("the window before judged 1 of these 2 entries");
    expect(r.coverage).toContain("2 of 2 API routes");
    expect(r.coverage).toContain("1 newer entry is too early");
    // A route added after the cut leaves the figure at that cut unchanged.
    const grown = read(new Map([...base, ["GET /api/later", UNTIL + DAY]]));
    expect(grown).toMatchObject({ value: 2, previous: 1 });
    expect(grown.coverage).toContain("1 newer entry is too early");
  });

  test("a window longer than 14 days needs the whole window: a 20-day-old route is too early", () => {
    const w30 = { since: UNTIL - 30 * DAY, until: UNTIL, now: UNTIL };
    const r = c5Reading(
      ROUTES_SPEC,
      ["GET /api/old", "GET /api/twenty"],
      [new Map()],
      [{ from: w30.since, to: UNTIL }],
      OLD,
      w30,
      new Map([
        ["GET /api/old", OLD],
        ["GET /api/twenty", UNTIL - 20 * DAY],
      ]),
    );
    expect(r.value).toBe(1);
    expect(r.coverage).toContain("1 of 1 API routes");
    expect(r.coverage).toContain("1 newer entry is too early");
  });

  test("only entries younger than 14 days reads no data, unknown", () => {
    const r = c5Reading(
      ROUTES_SPEC,
      ["GET /api/new"],
      [new Map(), new Map()],
      CUTS,
      OLD,
      W,
      new Map([["GET /api/new", UNTIL - DAY]]),
    );
    expect(r).toMatchObject({ value: null, verdict: "unknown" });
    // Due when the youngest-only inventory reaches 14 days: one day in, 13 to go.
    expect(r.notComparable).toBe(
      `counting since ${iso(OLD)}; first figure due ${iso(UNTIL + 13 * DAY)}`,
    );
  });

  test("unreadable entry dates read unknown and say why", () => {
    const r = c5Reading(
      ROUTES_SPEC,
      ["GET /api/a"],
      [new Map()],
      CUTS.slice(1),
      OLD,
      W,
      null,
      "git log exited 128",
    );
    expect(r).toMatchObject({ value: null, verdict: "unknown" });
    expect(r.coverage).toContain("Entry dates unreadable (git log exited 128)");
  });

  test("firstAdded takes each entry's first adding commit and skips hunk headers", () => {
    const log = [
      "@1000",
      "@@ -1,2 +1,3 @@",
      '+  "GET /api/a": "remote",',
      '+  "not inventoried": "x",',
      "@2000",
      "@@ -3 +3,2 @@",
      '-  "GET /api/a": "remote",',
      '+  "GET /api/a": "desktop",',
      '+  "page.home",',
    ].join("\n");
    expect(firstAdded(log, new Set(["GET /api/a", "page.home"]))).toEqual(
      new Map([
        ["GET /api/a", 1_000_000],
        ["page.home", 2_000_000],
      ]),
    );
  });

  test("firstAdded dates a line removed and added back from its last add", () => {
    const log = [
      "@1",
      '+  "GET /api/a": "x",',
      "@2",
      '-  "GET /api/a": "x",',
      "@3",
      '+  "GET /api/a": "y",',
    ];
    expect(firstAdded(log.join("\n"), new Set(["GET /api/a"]))).toEqual(
      new Map([["GET /api/a", 3000]]),
    );
  });
});

describe("entry dates", () => {
  const file = (dir: string) => join(dir, "observe-inventory.json");
  const LOG = ["@100", '+  "GET /api/old": "remote",'].join("\n");

  test("an unseen entry takes its commit date or now, both written once and then read back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-left-"));
    let calls = 0;
    const log = async () => {
      calls++;
      return { text: LOG };
    };
    const inv = ["GET /api/old", "GET /api/new"];
    const first = await entryDates(ROUTES_SPEC, inv, dir, UNTIL, log);
    expect(first.since).toEqual(
      new Map([
        ["GET /api/old", 100_000],
        ["GET /api/new", UNTIL],
      ]),
    );
    const written = readFileSync(file(dir), "utf8");
    // Later: git would now say otherwise (a rebase), and the clock moved; the dates hold.
    const again = await entryDates(ROUTES_SPEC, inv, dir, UNTIL + DAY, async () => ({
      text: "@999\n",
    }));
    expect(again.since).toEqual(first.since);
    expect(readFileSync(file(dir), "utf8")).toBe(written);
    expect(calls).toBe(1);
  });

  test("a stored date wins over the commit, and git is not run when every entry is stored", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-left-"));
    writeFileSync(file(dir), JSON.stringify({ C5: { "GET /api/old": iso(OLD) } }));
    const r = await entryDates(ROUTES_SPEC, ["GET /api/old"], dir, UNTIL, async () => {
      throw new Error("git must not run");
    });
    expect(r.since).toEqual(new Map([["GET /api/old", OLD]]));
  });

  test("a git failure, a broken file or no data folder give no dates and write nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-left-"));
    const failed = await entryDates(ROUTES_SPEC, ["GET /api/a"], dir, UNTIL, async () => ({
      error: "git log exited 128",
    }));
    expect(failed).toEqual({ since: null, error: "git log exited 128" });
    expect(() => readFileSync(file(dir))).toThrow();
    writeFileSync(file(dir), "{not json");
    const broken = await entryDates(ROUTES_SPEC, ["GET /api/a"], dir, UNTIL, async () => ({
      text: LOG,
    }));
    expect(broken.since).toBeNull();
    expect(broken.error).toContain(file(dir));
    expect((await entryDates(ROUTES_SPEC, ["GET /api/a"], undefined, UNTIL)).error).toBe(
      "no data folder",
    );
  });
});

describe("W3 unused list rows", () => {
  test("lists entries in the inventory at the cut, with uses, too-early flag and due date", () => {
    const c = { from: W.since, to: UNTIL };
    const rows = unusedRows(
      "route",
      ROUTES_SPEC,
      ["GET /api/git/a", "GET /api/git/b", "GET /api/new", "GET /api/later"],
      new Map([["GET /api/git/a", 3]]),
      c,
      new Map([
        ["GET /api/git/a", OLD],
        ["GET /api/git/b", OLD],
        ["GET /api/new", UNTIL - 2 * DAY],
        ["GET /api/later", UNTIL + DAY],
      ]),
    );
    expect(rows).toEqual([
      {
        kind: "route",
        id: "GET /api/git/a",
        group: "git",
        uses: 3,
        enteredAt: iso(OLD),
        tooEarly: false,
        dueAt: null,
      },
      {
        kind: "route",
        id: "GET /api/git/b",
        group: "git",
        uses: 0,
        enteredAt: iso(OLD),
        tooEarly: false,
        dueAt: null,
      },
      {
        kind: "route",
        id: "GET /api/new",
        group: "new",
        uses: 0,
        enteredAt: iso(UNTIL - 2 * DAY),
        tooEarly: true,
        dueAt: iso(UNTIL + 12 * DAY),
      },
    ]);
  });
});

describe("C5b controls nobody used", () => {
  test("counts `ui <id>` ops against the control inventory, ignoring routes and other ops", async () => {
    const db = telemetry([
      [minute(UNTIL - 20 * DAY), "op", "ui page.deck", 1], // first use: history start
      [minute(UNTIL - DAY), "op", "ui page.deck", 4],
      [minute(UNTIL - DAY), "op", "ui palette.open", 2],
      [minute(UNTIL - DAY), "op", "jira search", 7], // another op
      [minute(UNTIL - DAY), "route", "ui page.home", 1], // a route row, never a control
    ]);
    const [, r] = await pains(dbs(db), W);
    const reading = PainReading.parse(r);
    expect(reading).toMatchObject({ id: "C5b", value: UI_CONTROLS.length - 2, verdict: "watch" });
    expect(reading.previous).toBe(UI_CONTROLS.length);
    expect(reading.coverage).toContain("most in page 7");
  });

  test("route history alone does not start the control history", async () => {
    const [a] = Object.keys(ROUTES) as [string];
    const [c5, c5b] = await pains(dbs(telemetry([[minute(UNTIL - 40 * DAY), "route", a, 1]])), W);
    expect(c5?.value).not.toBeNull();
    expect(c5b).toMatchObject({ id: "C5b", value: null, verdict: "unknown" });
    // No stored use yet: the start is the first use, never an earlier date.
    expect(c5b?.coverage).toContain(
      "Nothing counted yet: counting starts at the first stored use.",
    );
    expect(c5b?.notComparable).toBe(
      "no use counted yet; the web counter ships with the next refresh",
    );
    expect(c5?.notComparable).toBeUndefined();
  });

  test("under 14 days of counts reads too early, naming the start date", async () => {
    const [, r] = await pains(
      dbs(telemetry([[minute(UNTIL - 2 * DAY), "op", "ui page.home", 1]])),
      W,
    );
    expect(r?.verdict).toBe("unknown");
    expect(r?.coverage).toContain("Too early: counting since 2026-12-03, 2 days");
    expect(r?.notComparable).toBe(
      // A whole 7-day cut after the first use; the controls are old enough already.
      "counting since 2026-12-03T15:00:00.000Z; first figure due 2026-12-10T15:00:00.000Z",
    );
  });
});
