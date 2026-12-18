import type { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import type { PainReading, PainVerdict } from "../../../shared/observe/pain.ts";
import { HOST_GAUGES, MEMORY_GAUGES } from "../../telemetry/index.ts";
import { BUDGET_BYTES, KEEP, liveBytes, ROLLUPS } from "../../telemetry/store.ts";
import { EPISODES_FILE, readEpisodes } from "../machine/episodes.ts";
import type { ObserveDbs, PainWindow } from "./dbs.ts";

// Pains C1-C3: what Agentic OS itself costs, from the server's telemetry file (data/telemetry.db).
// C1 how often the event loop stalls, C2 whether the server's memory grows (C2b the PTY host's),
// C3 the trace store against its budget. Only process gauges and page counts: no request content
// is read.

const WEEKS = 5;
const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const MiB = 1024 * 1024;

// A minute whose slowest timer ran a minute or more late is the Mac asleep, not a stall, unless
// agents called their models inside the gap: of the 270 such minutes in the week to
// 2026-12-05T15:00Z, 265 overlap a sleep in `pmset -g log` (none with calls inside).
export const ASLEEP_MS = 60_000;
// A stall the user feels: every request and terminal byte waits this long at least.
export const STALL_MS = 1_000;
// C2 needs this much of one server run to fit a slope: a garbage collection swings the footprint
// by hundreds of MB within minutes (211 → 733 → 312 MB on 2026-12-05).
export const MIN_RUN_MS = 6 * HOUR;

type Cut = { from: number; to: number };

// ponytail: trailing blocks as long as the window, not the quota weeks; switch to
// PainWindow.weeks when @lead adds it (quotaWeeks of server/features/observe/quota.ts).
function blocks(w: PainWindow): Cut[] {
  const span = w.until - w.since;
  return Array.from({ length: WEEKS }, (_, i) => {
    const to = w.until - (WEEKS - 1 - i) * span;
    return { from: to - span, to };
  });
}

const iso = (ms: number) => new Date(ms).toISOString();
const round1 = (x: number) => Math.round(x * 10) / 10;
// Minute rows of [from, to): a row's minute starts at or after `from` and ends by `to`.
const minutes = (c: Cut): [number, number] => [
  Math.ceil(c.from / MINUTE),
  Math.floor(c.to / MINUTE),
];

// Margin trimmed off each end of a long gap before looking for agent calls inside it: a call
// stamped just before the stall began or just after it ended proves nothing.
const EDGE_MS = 30_000;

export type Stalls = {
  recorded: number;
  asleep: number;
  // Late by a minute or more while agents kept calling their models: the Mac was awake and the
  // server stood still (2026-12-05 15:52-16:01Z, 581 s, 34 calls inside).
  frozen: number;
  stalled: number;
  share: number | null;
};

// C1: of the recorded minutes retained (long gaps without agent calls left out, mostly sleep), the
// share with a stall of a second or more.
export function stalls(db: Database, app: Database, c: Cut): Stalls {
  const row = db
    .query<{ recorded: number; stalled: number | null }, [number, number]>(
      `SELECT count(*) AS recorded, sum(max >= ${STALL_MS} AND max < ${ASLEEP_MS}) AS stalled
       FROM histo_minute WHERE metric = 'process' AND key = 'event loop max'
         AND minute >= ? AND minute < ?`,
    )
    .get(...minutes(c));
  const long = db
    .query<{ minute: number; max: number }, [number, number]>(
      `SELECT minute, max FROM histo_minute WHERE metric = 'process' AND key = 'event loop max'
         AND minute >= ? AND minute < ? AND max >= ${ASLEEP_MS}`,
    )
    .all(...minutes(c));
  const calls = app.query<{ n: number }, [string, string]>(
    "SELECT count(*) AS n FROM agent_usage WHERE at > ? AND at < ?",
  );
  let frozen = 0;
  for (const m of long) {
    const end = (m.minute + 1) * MINUTE;
    const from = end - m.max + EDGE_MS;
    const to = m.minute * MINUTE - EDGE_MS;
    if (from < to && (calls.get(iso(from), iso(to))?.n ?? 0) > 0) frozen++;
  }
  const recorded = row?.recorded ?? 0;
  const asleep = long.length - frozen;
  const stalled = (row?.stalled ?? 0) + frozen;
  const awake = recorded - asleep;
  return {
    recorded,
    asleep,
    frozen,
    stalled,
    share: awake > 0 ? round1((100 * stalled) / awake) : null,
  };
}

// runFrom: when the latest run's samples begin (ms), so a run short of MIN_RUN_MS says when its
// first figure is due.
export type Growth = {
  slope: number | null;
  hours: number;
  last: number | null;
  runFrom: number | null;
};

// C2: MB per hour of one memory gauge over the longest server run inside the cut, by least
// squares on the minute means. A run starts at any of the `resets` gauges; null under MIN_RUN_MS of
// samples.
export function growth(
  db: Database,
  key: string,
  c: Cut,
  resets: readonly string[] = ["start"],
): Growth {
  const [from, to] = minutes(c);
  const starts = db
    .query<{ minute: number }, (string | number)[]>(
      `SELECT DISTINCT minute FROM histo_minute WHERE metric = 'process' AND key IN (${resets.map(() => "?").join(", ")}) AND minute >= ? AND minute < ? ORDER BY minute`,
    )
    .all(...resets, from, to)
    .map((r) => r.minute);
  const rows = db
    .query<{ minute: number; mb: number }, [string, number, number]>(
      "SELECT minute, sum / n AS mb FROM histo_minute WHERE metric = 'process' AND key = ? AND minute >= ? AND minute < ? AND n > 0 ORDER BY minute",
    )
    .all(key, from, to);
  const last = rows.at(-1)?.mb ?? null;
  // Split at each start: a restart drops the memory, which is no shrink of the leak.
  const runs: { minute: number; mb: number }[][] = [[]];
  let next = 0;
  for (const r of rows) {
    while (next < starts.length && (starts[next] as number) <= r.minute) {
      if ((runs.at(-1) as unknown[]).length) runs.push([]);
      next++;
    }
    (runs.at(-1) as { minute: number; mb: number }[]).push(r);
  }
  const longest = runs.reduce((a, b) => (b.length > a.length ? b : a));
  const hours = (longest.length * MINUTE) / HOUR;
  const first = runs.at(-1)?.[0];
  const runFrom = first ? first.minute * MINUTE : null;
  if (longest.length * MINUTE < MIN_RUN_MS)
    return {
      slope: null,
      hours: round1(hours),
      last: last === null ? null : Math.round(last),
      runFrom,
    };
  const n = longest.length;
  const mx = longest.reduce((s, r) => s + r.minute, 0) / n;
  const my = longest.reduce((s, r) => s + r.mb, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (const r of longest) {
    sxy += (r.minute - mx) * (r.mb - my);
    sxx += (r.minute - mx) ** 2;
  }
  const perMinute = sxx > 0 ? sxy / sxx : 0;
  return {
    slope: round1(perMinute * 60),
    hours: round1(hours),
    last: Math.round(last as number),
    runFrom,
  };
}

export type Space = {
  mib: number;
  budgetMib: number;
  keptDays: number | null;
  steadyMib: number | null;
};

// C3: the trace store now against its budget, and how many days of traces it holds against the
// 30 kept. Its size over the days it holds is its average pace (no dbstat scan: that takes
// seconds). The oldest trace is the table's age when a format change rebuilt it (2026-11-14).
export function space(db: Database, now: number): Space {
  const bytes = liveBytes(db);
  const oldest = db
    .query<{ m: number | null }, []>("SELECT min(start_ms) AS m FROM roots")
    .get()?.m;
  const keptDays = oldest == null ? null : round1((now - oldest) / DAY);
  const steady =
    keptDays && keptDays > 0 ? Math.round(((bytes / keptDays) * (KEEP.traces / DAY)) / MiB) : null;
  return {
    mib: round1(bytes / MiB),
    budgetMib: BUDGET_BYTES / MiB,
    keptDays,
    steadyMib: steady,
  };
}

// ponytail: thresholds set on the R0 figures (2026-12-05); retune when the owner names a target.
const lowerIsBetter = (v: number | null, ok: number, watch: number): PainVerdict =>
  v === null ? "unknown" : v < ok ? "ok" : v < watch ? "watch" : "bad";

const NO_TELEMETRY = "No telemetry file: the server runs with TELEMETRY=off or never wrote one.";
// The app's own cost serves every harness and no single project.
const APP = { harnesses: ["claude", "codex", "grok"] as PainReading["harnesses"], byProject: null };

export function pains({ telemetry: db, app }: ObserveDbs, w: PainWindow): PainReading[] {
  const cuts = blocks(w);
  const now = cuts.at(-1) as Cut;
  const historical = { kind: "historical" as const, at: iso(w.until), since: iso(now.from) };
  const out: PainReading[] = [];

  // A block older than the first rollup tier holds 3-hour rows, not minutes: no figure.
  const exact = (c: Cut) => c.from >= w.now - (ROLLUPS[0]?.after ?? 0);
  const st = db ? cuts.map((c) => (exact(c) ? stalls(db, app, c) : null)) : [];
  const s = st.at(-1) ?? undefined;
  out.push({
    id: "C1",
    title: "Event-loop stalls",
    ...APP,
    ...historical,
    value: s?.share ?? null,
    unit: "%",
    previous: st.at(-2)?.share ?? null,
    better: "lower",
    series: st.map((x, i) => ({ weekStart: iso((cuts[i] as Cut).from), value: x?.share ?? null })),
    verdict: lowerIsBetter(s?.share ?? null, 2, 5),
    action:
      "`usage.ingest` off the main thread: built, live after restart (server/features/usage/ingest-worker.ts; a full run in 8.3 s held the main loop 5 ms at most). Compare this share before and after that restart: the slow ingests of the week to 2026-12-05 stalled 36 of their 43 minutes.",
    coverage: s
      ? `Server process only, every harness, no project split. ${s.stalled} of ${s.recorded - s.asleep} retained recorded minutes stalled ≥ ${STALL_MS / 1000} s, ${s.frozen} of them frozen a minute or more while agents worked; ${s.asleep} long gaps (≥ ${ASLEEP_MS / 1000} s late) without observed agent activity left out (a gap under ${(2 * EDGE_MS) / 1000 + ASLEEP_MS / 1000} s can never show a call). No sleep events are joined: in the week to 2026-12-05, 265 of 270 such minutes overlapped a sleep in \`pmset -g log\`, so most are the Mac asleep, but an idle freeze would also be left out; ${Math.round((now.to - now.from) / MINUTE) - s.recorded} minutes with no row (server down or no timer ran). Host load is stored nowhere, so stalls from a loaded Mac are not told apart. The 2026-12-05 15:52-16:01Z freeze may be an ingest run (none completed in the 24 min around it): unproven.`
      : NO_TELEMETRY,
  });

  const fp = db ? cuts.map((c) => (exact(c) ? growth(db, MEMORY_GAUGES.footprint, c) : null)) : [];
  const g = fp.at(-1) ?? undefined;
  const heap = db ? growth(db, MEMORY_GAUGES.heap, now) : null;
  out.push({
    id: "C2",
    title: "Server memory growth",
    ...APP,
    ...historical,
    value: g?.slope ?? null,
    unit: "MB/h",
    previous: fp.at(-2)?.slope ?? null,
    better: "lower",
    series: fp.map((x, i) => ({ weekStart: iso((cuts[i] as Cut).from), value: x?.slope ?? null })),
    verdict: lowerIsBetter(g?.slope ?? null, 5, 20),
    notComparable: due(g),
    action:
      "A footprint that climbs while the heap stays flat is native memory; a climbing heap is a JavaScript leak: take a heap snapshot and fix what holds it.",
    coverage: g
      ? `Server process footprint, sampled once a minute since the gauge shipped. Longest run in the window: ${g.hours} h (a slope needs ${MIN_RUN_MS / HOUR} h)${g.last === null ? "" : `, last ${g.last} MB`}${heap?.slope == null ? "" : `; heap ${heap.slope} MB/h`}. PTY host in C2b; terminals not sampled. The 1.25-1.59 GB read right after the 2026-12-05 16:01Z freeze is a one-off, not a trend. One server process for every project: no project split.`
      : NO_TELEMETRY,
  });

  // C2b: the PTY host, sampled by pid from the server. A run ends at a server start too: the host
  // may restart with the server, and only its own restarts mark `host start` (the sampler forgets
  // the pid across a server restart). Safe but short: most server starts leave the host running.
  // ponytail: split on a stored host pid instead, once the sampler writes one (L22).
  const resets = ["start", HOST_GAUGES.start];
  const hp = db
    ? cuts.map((c) => (exact(c) ? growth(db, HOST_GAUGES.footprint, c, resets) : null))
    : [];
  const h = hp.at(-1) ?? undefined;
  out.push({
    id: "C2b",
    title: "PTY host memory growth",
    ...APP,
    ...historical,
    value: h?.slope ?? null,
    unit: "MB/h",
    previous: hp.at(-2)?.slope ?? null,
    better: "lower",
    series: hp.map((x, i) => ({ weekStart: iso((cuts[i] as Cut).from), value: x?.slope ?? null })),
    verdict: lowerIsBetter(h?.slope ?? null, 5, 20),
    notComparable: due(h),
    action:
      "The host holds every terminal's screen and scrollback: a climbing footprint with steady terminals is a leak there; read `aos resources` for the terminal count at the same time.",
    coverage: h
      ? `PTY host process footprint, read by pid from the server once a minute (no heap: only the host can read it), so minutes with the server down are missing. A run ends at a server start or a host restart. Longest run in the window: ${h.hours} h (a slope needs ${MIN_RUN_MS / HOUR} h)${h.last === null ? "" : `, last ${h.last} MB`}. Terminals' own processes not counted. One host for every project: no project split.`
      : NO_TELEMETRY,
  });

  const sp = db ? space(db, w.now) : null;
  out.push({
    id: "C3",
    title: "Trace store against its budget",
    ...APP,
    kind: "live",
    at: iso(w.now),
    since: null,
    value: sp?.mib ?? null,
    unit: "MiB",
    previous: null,
    better: "lower",
    series: [],
    verdict: sp ? lowerIsBetter(sp.mib / sp.budgetMib, 0.8, 0.95) : "unknown",
    action:
      "Thin the trace roots (most of the file) or raise the budget: past it, the oldest traces go before their 30 days.",
    coverage: sp
      ? `data/telemetry.db live pages: ${sp.mib} of ${sp.budgetMib} MiB; its oldest trace is ${sp.keptDays ?? "no"} days old (of ${KEEP.traces / DAY} kept; a format change drops traces)${sp.steadyMib === null ? "" : `; ${KEEP.traces / DAY} days need about ${sp.steadyMib} MiB at the average pace of those days (\`aos trace health\` projects from the last hours)`}. agentic-os.db not counted. One file for every project: no project split.`
      : NO_TELEMETRY,
  });
  out.push(machine(app, cuts, db));
  return out;
}

// G6: a run too short for a slope says since when it counts and when its figure is due.
function due(g: Growth | undefined): string | undefined {
  if (!g || g.slope !== null) return undefined;
  return g.runFrom === null
    ? `no footprint gauge in the window; first figure due ${MIN_RUN_MS / HOUR} h after the server writes one`
    : `counting since ${iso(g.runFrom)}; first figure due ${iso(g.runFrom + MIN_RUN_MS)}`;
}

// C6: how often the Mac ran short of memory or CPU, from the sampler's episode file (L12), and
// who held it the last time. The file sits beside agentic-os.db.
// The sampler counts from its first stored minute (W1, telemetry.db); a block with no episode
// reads 0 only once the sampler covered a full day of it, else no figure yet.
export function machine(
  app: Database,
  cuts: Cut[],
  telemetry: Database | null = null,
): PainReading {
  const path =
    app.filename && app.filename !== ":memory:" ? join(dirname(app.filename), EPISODES_FILE) : null;
  const { episodes, skipped } = path ? readEpisodes(path) : { episodes: [], skipped: 0 };
  const now = cuts.at(-1) as Cut;
  const inCut = (c: Cut) =>
    episodes.filter((e) => Date.parse(e.start) >= c.from && Date.parse(e.start) < c.to);
  const firstEpisode = episodes.at(-1)
    ? Date.parse((episodes.at(-1) as { start: string }).start)
    : null;
  const firstMinute =
    telemetry
      ?.query<{ m: number | null }, []>(
        "SELECT min(minute) AS m FROM histo_minute WHERE metric = 'process' AND key = 'machine pressure'",
      )
      .get()?.m ?? null;
  const sampled = firstMinute === null ? null : firstMinute * MINUTE;
  const known = [firstEpisode, sampled].filter((x): x is number => x !== null);
  const oldest = known.length ? Math.min(...known) : null;
  // A block before the sampler's first sign may predate it: no figure, not a zero.
  const count = (c: Cut) => {
    if (oldest === null || oldest >= c.to) return null;
    const n = inCut(c).length;
    return n > 0 || c.to - Math.max(oldest, c.from) >= DAY ? n : null;
  };
  const value = count(now);
  const last = inCut(now)[0];
  const lastText = last
    ? ` Last: ${last.start} (${last.reasons.join(", ")}), largest at the peak ${last.atPeak.map((t) => `${t.label} ${t.mb} MB`).join(", ")}${last.grewBefore ? `; grew most in the 2 min before: ${last.grewBefore.label} +${last.grewBefore.mb} MB` : ""}.`
    : "";
  return {
    id: "C6",
    title: "Mac short of memory or CPU",
    ...APP,
    kind: "historical",
    at: iso(now.to),
    since: iso(now.from),
    value,
    unit: "episodes",
    previous: cuts.length > 1 ? count(cuts.at(-2) as Cut) : null,
    better: "lower",
    series: cuts.map((c) => ({ weekStart: iso(c.from), value: count(c) })),
    // ponytail: thresholds before any week of episodes exists; retune on the first month.
    verdict: value === null ? "unknown" : value === 0 ? "ok" : value <= 3 ? "watch" : "bad",
    notComparable:
      value !== null
        ? undefined
        : oldest === null
          ? "counting since: the sampler has not stored a minute yet (it starts at the next server restart); first figure due a full day after it starts, or at its first episode"
          : `counting since ${iso(oldest)}; first figure due ${iso(Math.max(oldest, now.from) + DAY)}, or at the first episode`,
    action:
      "Open `bin/aos resources` at the last episode: the group that grew before it is the one to cut (an agent's MCP servers, a dev stack, the browser).",
    coverage: episodes.length
      ? `Episodes: memory pressure warning or critical, 64 MiB swapped in per tick, or every core busy, held a minute; sampled every 30 s inside the server, so a server down is no data.${lastText}${skipped ? ` ${skipped} unreadable lines skipped.` : ""} Mac-wide: no project split (an episode's agents name their project in its labels).`
      : sampled !== null
        ? `Sampled every 30 s since ${iso(sampled)}; no episode yet (memory pressure warning or critical, 64 MiB swapped in per tick, or every core busy, held a minute). No project split: one Mac for every project.`
        : "No episode file: either the sampler (server/features/machine/sampler.ts) is not running yet, or the Mac has not run short since it started. No project split: one Mac for every project.",
  };
}
