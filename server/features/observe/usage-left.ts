import type { Database } from "bun:sqlite";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  UI_CONTROLS,
  type UnusedList,
  type UnusedRow,
  uiOp,
} from "../../../shared/observe/controls.ts";
import type { PainReading } from "../../../shared/observe/pain.ts";
import { readJson } from "../../json-file.ts";
import { log } from "../../log.ts";
import { ROUTES } from "../../remote-routes.ts";
import { run } from "../../run.ts";
import type { ObserveDbs, PainSource, PainWindow } from "./dbs.ts";
import { blocks, type Cut } from "./waits.ts";

// Pain C5, source (a): what in Agentic OS nobody uses, read from what the server already
// stores. The denominator is every API route the server classifies (ROUTES in
// server/remote-routes.ts), so a route with no call still shows as a row. Calls come from the
// telemetry histogram (`histo_minute`, metric 'route'): it counts 100 % of requests before
// sampling and keeps `n` when old minutes roll up, so a sum over any stretch is exact; past 30
// days the rows are 3-hour buckets (ROLLUPS, telemetry/store.ts), so a cut edge there moves by
// up to 3 h.
// Routes are not buttons: a route a page polls counts as used.
// Source (b), C5b: each use of a control the web counter reports is the op `ui <id>`
// (server/features/observe/ui-counts.ts); the denominator is UI_CONTROLS
// (shared/observe/controls.ts), and its history starts at the first `ui` op stored.
// Age (plan Addendum 2 B4, Addendum 5 W3): an entry counts in a cut only when it entered the
// inventory before the cut starts and at least MIN_HISTORY_DAYS before it ends (so a window
// longer than 14 days needs the whole window); a younger one is "too early", and one that
// entered after the cut is not in that cut's inventory. Its entry date is the first
// commit that added its line to the inventory file (git log), or, for a line not committed
// yet, the first report that saw it. Either is written once to data/observe-inventory.json and
// read from there after, so the same --until gives the same figure when the inventory grows.

const DAY = 86_400_000;
const ROOT = join(import.meta.dir, "../../..");
const STAMPS = "observe-inventory.json";
const leftLog = log("usage-left");
// Less history than this and "unused" is not a verdict (plan Addendum 2, B4).
export const MIN_HISTORY_DAYS = 14;

// The feature that owns a route: the path segment after /api ("GET /api/git/status" → git).
export function featureOf(route: string): string {
  return route.split(" ")[1]?.split("/")[2] || "other";
}

const Sum = z.object({ key: z.string(), n: z.number() });

// Which histogram rows a source counts: API routes, or the web counter's `ui <id>` ops.
type Rows = { metric: "route" | "op"; like: string };
const ROUTE_ROWS: Rows = { metric: "route", like: "%" };
const UI_ROWS: Rows = { metric: "op", like: "ui %" };

function callsIn(db: Database, c: Cut, rows: Rows): Map<string, number> {
  const sums = db
    .query<unknown, [string, string, number, number]>(
      `SELECT key, sum(n) AS n FROM histo_minute
        WHERE metric = ? AND key LIKE ? AND minute >= ? AND minute < ? GROUP BY key`,
    )
    .all(rows.metric, rows.like, Math.floor(c.from / 60_000) + 1, Math.floor(c.to / 60_000) + 1)
    .map((r) => Sum.parse(r));
  return new Map(sums.map((r) => [r.key, r.n]));
}

function firstMinute(db: Database, rows: Rows): number | null {
  const r = z
    .object({ m: z.number().nullable() })
    .parse(
      db
        .query("SELECT min(minute) AS m FROM histo_minute WHERE metric = ? AND key LIKE ?")
        .get(rows.metric, rows.like),
    );
  return r.m === null ? null : r.m * 60_000;
}

// How one source reads: its id, what it counts and where its inventory lives.
export type Spec = {
  id: string;
  title: string;
  // The inventory file, from the repo root: its git history dates each entry.
  file: string;
  // "API routes (server/remote-routes.ts)"
  what: string;
  // The histogram key of one inventory entry.
  keyOf: (entry: string) => string;
  groupOf: (entry: string) => string;
  action: string;
  tail: string;
  // What the card says before any use is stored, when its counter is not served yet.
  noUseYet?: string;
};

export const ROUTES_SPEC: Spec = {
  id: "C5",
  title: "API routes nobody called",
  file: "server/remote-routes.ts",
  what: "API routes (server/remote-routes.ts)",
  keyOf: (route) => route,
  groupOf: featureOf,
  action:
    "Look at the features with unused routes: remove or fold their controls (the owner decides)",
  tail: "Routes, not buttons: a route a page polls counts as used.",
};

export const CONTROLS_SPEC: Spec = {
  id: "C5b",
  title: "Controls nobody used",
  file: "shared/observe/controls.ts",
  what: "controls (shared/observe/controls.ts)",
  keyOf: (id) => uiOp(id as (typeof UI_CONTROLS)[number]),
  groupOf: (id) => id.split(".")[0] ?? "other",
  action: "Look at the controls nobody used: remove or fold them (the owner decides)",
  tail: "A control missing from the inventory is not instrumented, never unused.",
  noUseYet: "no use counted yet; the web counter ships with the next refresh",
};

// Pure: zero-use entries per cut (the inventory is the denominator, so an entry with no row
// still counts), the verdict and the card text.
export function c5Reading(
  spec: Spec,
  inventory: string[],
  perCut: (Map<string, number> | null)[],
  cuts: Cut[],
  dataFrom: number | null,
  w: PainWindow,
  // Entry date per inventory entry (epoch ms); null when it could not be read.
  since: Map<string, number> | null,
  sinceError = "",
): PainReading {
  const entered = (entry: string) => since?.get(entry) ?? Number.POSITIVE_INFINITY;
  const oldEnough = (entry: string, c: Cut) =>
    entered(entry) <= Math.min(c.from, c.to - MIN_HISTORY_DAYS * DAY);
  const last = cuts[cuts.length - 1] as Cut;
  // A cut with no entry old enough has nothing to judge: no data, never zero unused.
  const zeroOf = (calls: Map<string, number> | null, c: Cut) => {
    const old = since === null ? [] : inventory.filter((entry) => oldEnough(entry, c));
    if (calls === null || !old.length) return null;
    return old
      .map((entry) => ({ entry, calls: calls.get(spec.keyOf(entry)) ?? 0 }))
      .filter((u) => u.calls === 0);
  };
  const zeros = perCut.map((calls, i) => zeroOf(calls, cuts[i] as Cut));
  const cur = zeros[zeros.length - 1] ?? null;
  const counted = inventory.filter((e) => oldEnough(e, last)).length;
  const young = inventory.filter((e) => !oldEnough(e, last) && entered(e) <= last.to).length;
  const days = dataFrom === null ? 0 : Math.floor((w.until - dataFrom) / DAY);
  const early = days < MIN_HISTORY_DAYS;
  // No figure yet (plan G6): counting since the first stored use. The first figure is due when
  // a whole cut lies after the first use and the oldest entry is old enough for a cut.
  const oldest = since?.size ? Math.min(...since.values()) : null;
  const span = last.to - last.from;
  // Counting starts at the first stored use, never earlier: a counter shipped but not yet served
  // sends nothing, so no earlier date is a start.
  const noFigure =
    cur === null && since !== null
      ? dataFrom === null
        ? (spec.noUseYet ??
          `no use stored yet: counting starts at the first; first figure due ${MIN_HISTORY_DAYS} days after it`)
        : `counting since ${new Date(dataFrom).toISOString()}; first figure due ${new Date(Math.max(dataFrom + span, (oldest ?? dataFrom) + Math.max(span, MIN_HISTORY_DAYS * DAY))).toISOString()}`
      : undefined;
  // The window before judged fewer entries (some aged in since): its count is no baseline.
  const prevCut = cuts[cuts.length - 2];
  const prevCounted = prevCut ? inventory.filter((e) => oldEnough(e, prevCut)).length : 0;
  const fewer =
    cur !== null && zeros[zeros.length - 2] != null && prevCounted < counted
      ? `the window before judged ${prevCounted} of these ${counted} entries`
      : undefined;
  const byFeature = new Map<string, number>();
  for (const u of cur ?? [])
    byFeature.set(spec.groupOf(u.entry), (byFeature.get(spec.groupOf(u.entry)) ?? 0) + 1);
  const top = [...byFeature]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([f, n]) => `${f} ${n}`)
    .join(", ");
  const head =
    since === null
      ? `Entry dates unreadable (${sinceError}).`
      : cur === null
        ? "No data for the window."
        : `${cur.length} of ${counted} ${spec.what} in the inventory for the whole window and ${MIN_HISTORY_DAYS} days or more had no use in the window${top ? `; most in ${top}` : ""}. ${young} newer ${young === 1 ? "entry is" : "entries are"} too early.`;
  return {
    id: spec.id,
    title: spec.title,
    kind: "historical",
    at: new Date(w.until).toISOString(),
    since: new Date(w.since).toISOString(),
    value: cur === null ? null : cur.length,
    unit: "count",
    previous: zeros.length > 1 ? (zeros[zeros.length - 2]?.length ?? null) : null,
    better: "lower",
    series: zeros.map((z, i) => ({
      weekStart: new Date((cuts[i] as Cut).from).toISOString(),
      value: z === null ? null : z.length,
    })),
    verdict: cur === null || early ? "unknown" : cur.length > 0 ? "watch" : "ok",
    action: spec.action,
    coverage: `${head} ${dataFrom === null ? "Nothing counted yet: counting starts at the first stored use." : early ? `Too early: counting since ${new Date(dataFrom).toISOString().slice(0, 10)}, ${days} days; a verdict needs ${MIN_HISTORY_DAYS}.` : `${days} days of data.`} ${spec.tail} One app: no project split.`,
    harnesses: ["claude", "codex", "grok"],
    byProject: null,
    ...(noFigure || fewer ? { notComparable: noFigure ?? fewer } : {}),
  };
}

// Pure: when each inventory entry's quoted line was last added (epoch ms), from
// `git log --reverse --follow -p --format=@%at -- <file>`: a line removed in one commit and
// added back in a later one counts from that later add.
export function firstAdded(gitLog: string, inventory: Set<string>): Map<string, number> {
  const out = new Map<string, number>();
  // Removed in the commit being read: dropped at its end unless added back in it (a line
  // edited in place, such as a route's new classification, keeps its date).
  const removed = new Set<string>();
  const settle = () => {
    for (const entry of removed) out.delete(entry);
    removed.clear();
  };
  let at = 0;
  for (const line of gitLog.split("\n")) {
    // The commit line is "@<seconds>"; a hunk header ("@@ -1 +1 @@") is not one.
    const commit = /^@(\d+)$/.exec(line)?.[1];
    if (commit) {
      settle();
      at = Number(commit) * 1000;
    }
    const m = /^([+-])\s*"([^"]+)"/.exec(line);
    const entry = m?.[2];
    if (!entry || !inventory.has(entry)) continue;
    if (m?.[1] === "-") removed.add(entry);
    else if (removed.delete(entry) && out.has(entry)) continue;
    else if (!out.has(entry)) out.set(entry, at);
  }
  settle();
  return out;
}

const Stamps = z.record(z.string(), z.record(z.string(), z.string()));
export type GitLog = (file: string) => Promise<{ text: string } | { error: string }>;

// The whole history of one inventory file, read only when an entry has no stamp yet.
const gitLog: GitLog = async (file) => {
  try {
    const git = await run(
      [
        "git",
        "log",
        "--reverse",
        "--follow",
        "--no-color",
        "--no-ext-diff",
        "-p",
        "--format=@%at",
        "--",
        file,
      ],
      { cwd: ROOT, timeoutMs: 30_000, maxBytes: 64 * 1024 * 1024 },
    );
    if (git.truncated) return { error: "git log output over 64 MB" };
    return git.code === 0 ? { text: git.stdout } : { error: `git log exited ${git.code}` };
  } catch (error) {
    return { error: `git log failed: ${error instanceof Error ? error.message : String(error)}` };
  }
};

// Entry dates, frozen once known: the stamp file first; an entry not in it takes its commit
// date (git log, run only then) or, uncommitted, now, and both are written to the file so a
// later rename or rebase cannot move them. No data folder, a git failure or a broken file is
// an error (no dates, nothing written), never "every entry is new".
export async function entryDates(
  spec: Spec,
  inventory: string[],
  dataDir: string | undefined,
  now: number,
  log: GitLog = gitLog,
): Promise<{ since: Map<string, number> | null; error: string }> {
  if (!dataDir) return { since: null, error: "no data folder" };
  const path = join(dataDir, STAMPS);
  let stamps: z.infer<typeof Stamps> = {};
  try {
    stamps = readJson(path, Stamps) ?? {};
  } catch {
    return { since: null, error: `${path} unreadable` };
  }
  const mine = { ...(stamps[spec.id] ?? {}) };
  const since = new Map(
    inventory.filter((e) => mine[e]).map((e) => [e, Date.parse(mine[e] as string)]),
  );
  const unseen = inventory.filter((e) => !since.has(e));
  if (!unseen.length) return { since, error: "" };
  const git = await log(spec.file);
  if ("error" in git) return { since: null, error: git.error };
  const committed = firstAdded(git.text, new Set(unseen));
  for (const entry of unseen) {
    const at = committed.get(entry) ?? now;
    since.set(entry, at);
    mine[entry] = new Date(at).toISOString();
  }
  try {
    // A name of its own: the CLI and the page's worker may write at the same moment.
    const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...stamps, [spec.id]: mine }, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
  } catch (error) {
    leftLog.warn("stamps not written", { path, error });
  }
  return { since, error: "" };
}

async function reading(
  db: Database | null,
  spec: Spec,
  rows: Rows,
  inventory: string[],
  w: PainWindow,
  dataDir: string | undefined,
) {
  const cuts = blocks(w);
  const { since, error } = await entryDates(spec, inventory, dataDir, w.now);
  const from = db ? firstMinute(db, rows) : null;
  // A cut that starts before the first stored row has no data, never zero uses.
  const perCut = cuts.map((c) =>
    !db || from === null || c.from < from ? null : callsIn(db, c, rows),
  );
  return c5Reading(spec, inventory, perCut, cuts, from, w, since, error);
}

export const pains: PainSource = async ({ telemetry: db, dataDir }, w: PainWindow) => [
  await reading(db, ROUTES_SPEC, ROUTE_ROWS, Object.keys(ROUTES), w, dataDir),
  await reading(db, CONTROLS_SPEC, UI_ROWS, [...UI_CONTROLS], w, dataDir),
];

// Pure: the W3 rows of one source at the cut `c`, least used first, too-young entries last.
export function unusedRows(
  kind: UnusedRow["kind"],
  spec: Spec,
  inventory: string[],
  calls: Map<string, number> | null,
  c: Cut,
  since: Map<string, number>,
): UnusedRow[] {
  const ready = (at: number) => Math.max(at + MIN_HISTORY_DAYS * DAY, at + (c.to - c.from));
  return inventory
    .filter((id) => (since.get(id) ?? Number.POSITIVE_INFINITY) <= c.to)
    .map((id) => {
      const at = since.get(id) as number;
      const tooEarly = at > Math.min(c.from, c.to - MIN_HISTORY_DAYS * DAY);
      return {
        kind,
        id,
        group: spec.groupOf(id),
        uses: calls === null ? null : (calls.get(spec.keyOf(id)) ?? 0),
        enteredAt: new Date(at).toISOString(),
        tooEarly,
        dueAt: tooEarly ? new Date(ready(at)).toISOString() : null,
      };
    });
}

const byUse = (a: UnusedRow, b: UnusedRow) =>
  Number(a.tooEarly) - Number(b.tooEarly) ||
  (a.uses ?? Number.POSITIVE_INFINITY) - (b.uses ?? Number.POSITIVE_INFINITY) ||
  a.id.localeCompare(b.id);

// W3: routes and controls at the window's last cut. Missing telemetry or unreadable entry
// dates are errors, never an empty list.
export async function unusedList(dbs: ObserveDbs, w: PainWindow): Promise<UnusedList> {
  const db = dbs.telemetry;
  if (!db) throw new Error("no telemetry database");
  const c = blocks(w).at(-1) as Cut;
  const one = async (kind: UnusedRow["kind"], spec: Spec, rows: Rows, inventory: string[]) => {
    const { since, error } = await entryDates(spec, inventory, dbs.dataDir, w.now);
    if (!since) throw new Error(`${spec.id} entry dates unreadable: ${error}`);
    const from = firstMinute(db, rows);
    const calls = from === null || c.from < from ? null : callsIn(db, c, rows);
    return unusedRows(kind, spec, inventory, calls, c, since);
  };
  return {
    at: new Date(w.until).toISOString(),
    rows: [
      ...(await one("route", ROUTES_SPEC, ROUTE_ROWS, Object.keys(ROUTES))),
      ...(await one("control", CONTROLS_SPEC, UI_ROWS, [...UI_CONTROLS])),
    ].sort(byUse),
  };
}
