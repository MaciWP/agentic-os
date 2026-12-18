import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { PainReading, PainVerdict } from "../../../shared/observe/pain.ts";
import { jsonOrNull } from "../../json.ts";
import { ruleSource } from "../usage/compliance.ts";
import { RUN_ID } from "../usage/hook-runs.ts";
import { JudgeStore, judgedTurns as judgeTurns, levelFit } from "../usage/judge.ts";
import { readLogPose } from "../usage/logpose.ts";
import { gitRoot } from "../usage/place-of.ts";
import {
  type RouterRun,
  readRouterLogs,
  routerContext,
  routerLogFiles,
  routerReport,
  routerSpan,
} from "../usage/router.ts";
import type { ObserveDbs, PainSource, PainWindow } from "./dbs.ts";

// How the user's Poneglyph layer behaves. B1, B4 and B5 from what the usage ingest keeps (ADR
// 0008: rule ids, hook names, outcomes and times, never text); B2 from the router's logs and B6
// from Log Pose's, both read with the /usage readers and cut at the window's end; B9 from the
// agents' memory notes, read now. B3 (commands, all in use as skills on 2026-12-05), B7 (tool
// errors are not stored) and B8 (critic-trend.ts) stay in pains.md with their reason.

const WEEKS = 5;
const MIN_APPLIED = 10;

type Cut = { from: number; to: number };

// The window, the one before it and the series' blocks: each as long as the window, ending at
// the cut, oldest first.
// ponytail: trailing blocks, not the usage chart's quota weeks; switch when PainWindow carries
// the shared week edges.
function blocks(w: PainWindow): Cut[] {
  const span = w.until - w.since;
  return Array.from({ length: WEEKS }, (_, i) => {
    const to = w.until - (WEEKS - 1 - i) * span;
    return { from: to - span, to };
  });
}

const iso = (ms: number) => new Date(ms).toISOString();
const pct = (k: number, n: number) => (n > 0 ? Math.round((1000 * k) / n) / 10 : null);

// A judged turn's detail (compliance.ts): the rules that applied, 1 kept and 0 broken.
const Kept = z.record(z.string(), z.union([z.literal(0), z.literal(1)]));

// The judged turns of the main agent: one per typed prompt (`humanPrompt`), so courier messages
// and compaction continuations are already out. Turns on a model the graders skip carry ''.
type Judged = { at: number; place: number; kept: Record<string, 0 | 1> };

// Only closed turns count: the ingest judges the open turn again on every read (claude.ts) and
// stops once it reads the session's next prompt. So a turn counts when its session's next turn
// started at or before the cut; two runs at one cut then read the same judgements. The last
// turn of each session before the cut waits for the next window's runs.
const inCut = (at: number, c: Cut) => at > c.from && at <= c.to;

// The hook timeouts come from transcript lines (ids not of the run log), so the same `at` scan
// reads them with the turns: one pass over the span instead of two.
type Timeout = { at: number; name: string };
function windowRows(db: Database, span: Cut): { closed: Judged[]; timeouts: Timeout[] } {
  const rows = db
    .query<
      { kind: string; session: string; at: string; place_id: number; detail: string; name: string },
      [string, string, string]
    >(
      `SELECT kind, session_id AS session, at, place_id, detail, name FROM agent_events
       WHERE at > ? AND at <= ? AND +harness = 'claude'
         AND ((kind = 'turn' AND agent = '') OR (kind = 'hook' AND detail = 'timeout' AND id NOT LIKE ?))
       ORDER BY at`,
    )
    .all(iso(span.from), iso(span.to), `${RUN_ID}%`);
  const last = new Map<string, number>();
  rows.forEach((r, i) => {
    if (r.kind === "turn") last.set(r.session, i);
  });
  const closed: Judged[] = [];
  const timeouts: Timeout[] = [];
  rows.forEach((r, i) => {
    if (r.kind === "hook") timeouts.push({ at: Date.parse(r.at), name: r.name });
    else if (last.get(r.session) !== i && r.detail !== "") {
      const kept = Kept.safeParse(jsonOrNull(r.detail));
      if (kept.success) closed.push({ at: Date.parse(r.at), place: r.place_id, kept: kept.data });
    }
  });
  return { closed, timeouts };
}

// A share per project, largest base first; the window's and the one before.
function byProject(
  now: Judged[],
  before: Judged[],
  projectOf: (place: number) => string,
  share: (kept: Record<string, 0 | 1>[]) => number | null,
) {
  const group = (turns: Judged[]) => {
    const by = new Map<string, Record<string, 0 | 1>[]>();
    for (const t of turns) {
      const p = projectOf(t.place);
      by.set(p, [...(by.get(p) ?? []), t.kept]);
    }
    return by;
  };
  const prev = group(before);
  return [...group(now)]
    .sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))
    .map(([project, kept]) => ({
      project,
      value: share(kept),
      previous: share(prev.get(project) ?? []),
    }));
}

type Tally = Map<string, { k: number; n: number }>;

function doctrine(turns: Record<string, 0 | 1>[]): Tally {
  const by: Tally = new Map();
  for (const t of turns)
    for (const [id, v] of Object.entries(t)) {
      if (ruleSource(id) !== "CLAUDE.md") continue;
      const r = by.get(id) ?? { k: 0, n: 0 };
      r.k += v;
      r.n++;
      by.set(id, r);
    }
  return by;
}

const sumOf = (by: Tally) => {
  let k = 0;
  let n = 0;
  for (const r of by.values()) {
    k += r.k;
    n += r.n;
  }
  return pct(k, n);
};

// The style's three markers the owner reads first: the closing ROBIN line, es-ES and no tics.
const STYLE = ["S-ROBIN", "S-ESES", "S-TICS"];

function styleShare(turns: Record<string, 0 | 1>[]): number | null {
  const graded = turns.filter((t) => STYLE.some((id) => id in t));
  return pct(graded.filter((t) => STYLE.every((id) => t[id] !== 0)).length, graded.length);
}

// A hook the host kills writes no run line, so timeouts come from the transcripts' hook lines;
// errors and time from Poneglyph's own run log (hook-runs.ts). Both harness 'claude'.
type HookCut = {
  timeouts: { name: string; n: number }[];
  runs: { runs: number; errors: number; blocks: number; ms: number };
  faults: number | null;
};

// Each row goes in its block by the block edges. Run-log ids start with `run:<at ISO>`
// (hook-runs.ts), so a range on the primary key reads only the span's run lines; aggregates
// without GROUP BY spare SQLite sorting them. Transcript timeouts are few: grouped as usual.
function hooks(db: Database, cuts: Cut[], timeouts: Timeout[]): HookCut[] {
  const from = iso((cuts[0] as Cut).from);
  const to = iso((cuts.at(-1) as Cut).to);
  const edges = cuts.slice(1).map((c) => iso(c.from));
  const block = edges.map(() => "(at > ?)").join(" + ") || "0";
  // One group per block: twenty conditional sums re-evaluate the block expression per row (4x slower).
  const logged = new Map(
    db
      .query<{ b: number; n: number; e: number; k: number; ms: number | null }, string[]>(
        `SELECT ${block} AS b, count(*) AS n, sum(detail = 'error') AS e, sum(detail = 'block') AS k,
           sum(ms) AS ms FROM agent_events
         WHERE harness = 'claude' AND id >= ? AND id < ? AND kind = 'hook' AND +at > ? AND +at <= ?
         GROUP BY 1`,
      )
      .all(...edges, `${RUN_ID}${from};`, `${RUN_ID}${to};`, from, to)
      .map((r) => [r.b, r]),
  );
  return cuts.map((_, i) => {
    const names = new Map<string, number>();
    for (const t of timeouts)
      if (inCut(t.at, cuts[i] as Cut)) names.set(t.name, (names.get(t.name) ?? 0) + 1);
    const mine = [...names]
      .map(([name, n]) => ({ name, n }))
      .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
    const r = logged.get(i);
    const runs = { runs: r?.n ?? 0, errors: r?.e ?? 0, blocks: r?.k ?? 0, ms: r?.ms ?? 0 };
    const timedOut = mine.reduce((s, t) => s + t.n, 0);
    return {
      timeouts: mine,
      runs,
      faults: runs.runs + timedOut > 0 ? timedOut + runs.errors : null,
    };
  });
}

// ponytail: thresholds set on the R0 figures (2026-12-05); retune when the owner names a target.
const shareVerdict = (v: number | null, ok: number, watch: number): PainVerdict =>
  v === null ? "unknown" : v >= ok ? "ok" : v >= watch ? "watch" : "bad";

export function dbPains({ app, placeProject }: ObserveDbs, w: PainWindow): PainReading[] {
  const cuts = blocks(w);
  const now = cuts.at(-1) as Cut;
  const { closed, timeouts } = windowRows(app, { from: (cuts[0] as Cut).from, to: w.until });
  const judgedCuts = cuts.map((c) => closed.filter((t) => t.at > c.from && t.at <= c.to));
  const turns = judgedCuts.map((cut) => cut.map((t) => t.kept));
  const projects = (share: (kept: Record<string, 0 | 1>[]) => number | null) =>
    byProject(
      judgedCuts.at(-1) ?? [],
      judgedCuts.at(-2) ?? [],
      (place) => placeProject.get(place) ?? "unknown",
      share,
    );
  // Each project's base for this window, so the shares' weighted mean can be checked against
  // the total: Σ(share × base) / Σ base = value.
  const bases = (base: (kept: Record<string, 0 | 1>[]) => number) => {
    const by = new Map<string, Record<string, 0 | 1>[]>();
    for (const t of judgedCuts.at(-1) ?? []) {
      const p = placeProject.get(t.place) ?? "unknown";
      by.set(p, [...(by.get(p) ?? []), t.kept]);
    }
    return [...by].map(([p, kept]) => `${p} ${base(kept)}`).join(", ");
  };
  const series = (f: (i: number) => number | null) =>
    cuts.map((c, i) => ({ weekStart: iso(c.from), value: f(i) }));
  const common = { kind: "historical" as const, at: iso(w.until), since: iso(now.from) };

  const rules = turns.map(doctrine);
  const current = rules.at(-1) as Tally;
  const worst = [...current]
    .filter(([, r]) => r.n >= MIN_APPLIED)
    .sort(([a, x], [b, y]) => x.k / x.n - y.k / y.n || a.localeCompare(b))[0];
  const b1 = sumOf(current);
  const b1Verdict = shareVerdict(b1, 95, 85);

  const style = turns.map(styleShare);
  const b4 = style.at(-1) ?? null;

  const hookCuts = hooks(app, cuts, timeouts);
  const h = hookCuts.at(-1) as HookCut;
  const top = h.timeouts[0];
  const timedOut = h.timeouts.reduce((n, t) => n + t.n, 0);
  const b5 = h.faults;

  const judged = (turns.at(-1) as unknown[]).length;
  return [
    {
      ...common,
      id: "B1",
      title: "Doctrine rules kept",
      value: b1,
      unit: "%",
      previous: sumOf(rules.at(-2) as Tally),
      better: "higher",
      series: series((i) => sumOf(rules[i] as Tally)),
      verdict: b1Verdict,
      action:
        worst && b1Verdict !== "ok"
          ? `Rewrite or drop rule ${worst[0]}: kept ${pct(worst[1].k, worst[1].n)} % of ${worst[1].n} times`
          : "Keep the rules as they are",
      coverage: `Claude main agent, ${judged} closed judged typed turns (Opus, Sonnet, Haiku; Fable turns are not graded; a session's last turn before the cut waits for its next prompt); rules from CLAUDE.md only, each application counted once; rule applications per project (the base of each share): ${bases((k) => [...doctrine(k).values()].reduce((s, r) => s + r.n, 0))}`,
      harnesses: ["claude"],
      byProject: projects((kept) => sumOf(doctrine(kept))),
    },
    {
      ...common,
      id: "B4",
      title: "Answers in the house style",
      value: b4,
      unit: "%",
      previous: style.at(-2) ?? null,
      better: "higher",
      series: series((i) => style[i] ?? null),
      verdict: shareVerdict(b4, 95, 85),
      action: "Correct the output style where answers miss ROBIN, es-ES or carry tics",
      coverage: `Claude main agent, ${judged} closed judged typed turns; a turn passes when it keeps ${STYLE.join(", ")}; style-graded turns per project (the base of each share): ${bases((k) => k.filter((t) => STYLE.some((id) => id in t)).length)}`,
      harnesses: ["claude"],
      byProject: projects(styleShare),
    },
    {
      ...common,
      id: "B5",
      title: "Hook timeouts and errors",
      value: b5,
      unit: "count",
      previous: hookCuts.at(-2)?.faults ?? null,
      better: "lower",
      series: series((i) => hookCuts[i]?.faults ?? null),
      verdict: b5 === null ? "unknown" : b5 === 0 ? "ok" : b5 <= 10 ? "watch" : "bad",
      // Under host load every hook times out at once (H1, 12-05 15-17h): no hook holds half of
      // them, so the action points at the host before any one hook.
      action: !top
        ? "No hook timed out; keep watching"
        : top.n * 2 >= timedOut
          ? `Fix hook ${top.name}: ${top.n} timeouts in the window`
          : `Check host load first (C1, C6): ${h.timeouts.length} hooks timed out, the most ${top.name}: ${top.n} timeouts of ${timedOut}`,
      coverage: `Claude, main agent and subagents: ${h.runs.runs} logged runs, ${Math.round((h.runs.ms / 3_600_000) * 100) / 100} h, ${h.runs.blocks} blocks; a hook that writes no run line (remote-git-gate.ts) shows only when the host records its timeout; no split by project, as run-log lines carry no folder`,
      harnesses: ["claude"],
      byProject: null,
    },
  ] satisfies PainReading[];
}

// The main agent's sessions in the series' span, by project: the place of their first call.
function sessionProjects(db: Database, cuts: Cut[], placeProject: Map<number, string>) {
  const rows = db
    .query<{ session_id: string; place: number }, [string, string]>(
      `SELECT session_id, min(place_id) AS place FROM agent_usage
       WHERE at > ? AND at <= ? AND agent = '' GROUP BY session_id`,
    )
    .all(iso((cuts[0] as Cut).from), iso((cuts.at(-1) as Cut).to));
  const by = new Map(rows.map((r) => [r.session_id, placeProject.get(r.place) ?? "unknown"]));
  return (session: string | null) => (session && by.get(session)) || "unknown";
}

// Items of the window and the one before, grouped by project, each group measured; largest
// group first.
function splitByProject<T>(
  now: T[],
  before: T[],
  projectOf: (item: T) => string,
  measure: (items: T[]) => number | null,
) {
  const group = (items: T[]) => {
    const by = new Map<string, T[]>();
    for (const i of items) by.set(projectOf(i), [...(by.get(projectOf(i)) ?? []), i]);
    return by;
  };
  const prev = group(before);
  return [...group(now)]
    .sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))
    .map(([project, items]) => ({
      project,
      value: measure(items),
      previous: measure(prev.get(project) ?? []),
    }));
}

const isoCut = (c: Cut) => ({ from: iso(c.from), to: iso(c.to) });

// B2: of the skills the router suggested, the share the session then loaded (routerReport).
type ProjectOfSession = ReturnType<typeof sessionProjects>;

async function routerPain(
  dbs: ObserveDbs,
  w: PainWindow,
  home: string,
  project: ProjectOfSession,
): Promise<PainReading> {
  const cuts = blocks(w);
  const now = cuts.at(-1) as Cut;
  const logs = await readRouterLogs(await routerLogFiles(dbs.app, home));
  const runs = logs.runs.filter((r) => r.engine === "mod" && r.at <= w.until);
  const ctx = routerContext(
    dbs.app,
    routerSpan(isoCut({ from: (cuts[0] as Cut).from, to: w.until })).from,
    w.until,
  );
  // routerContext reads every skill load: drop those after the cut, so the figure is historical.
  for (const s of ctx.sessions.values()) s.skills = s.skills.filter((k) => k.at <= w.until);
  const report = (rs: RouterRun[], c: Cut) =>
    routerReport(dbs.app, { ...logs, runs: rs }, isoCut(c), ctx);
  const share = (rs: RouterRun[], c: Cut) => {
    const r = report(rs, c);
    return pct(r.accepted, r.suggested);
  };
  const r = report(runs, now);
  const value = pct(r.accepted, r.suggested);
  const missed = r.missedTop[0];
  const prev = cuts.at(-2) as Cut;
  const verdict = logs.errors.length > 0 ? "unknown" : shareVerdict(value, 60, 40);
  return {
    id: "B2",
    title: "Router suggestions taken",
    kind: "historical",
    at: iso(w.until),
    since: iso(now.from),
    value,
    unit: "%",
    previous: share(runs, prev),
    better: "higher",
    series: cuts.map((c) => ({ weekStart: iso(c.from), value: share(runs, c) })),
    verdict,
    action: missed
      ? `Teach the router ${missed.name}: loaded ${missed.count} times without its suggestion`
      : "Keep the router as it is",
    coverage: `Claude main sessions, Log Pose mod runs: ${r.runs} runs, ${r.outcomes.empty} with no suggestion, ${r.accepted} of ${r.suggested} suggested skills loaded, ${r.missed} of ${r.loads} loads not suggested; ${logs.files} log files, ${logs.errors.length} unreadable; runs of deleted worktrees drop out with their log files, so reproduce within the hour and compare the file count`,
    harnesses: ["claude"],
    byProject: splitByProject(
      runs.filter((x) => inCut(x.at, now)),
      runs.filter((x) => inCut(x.at, prev)),
      (x) => project(ctx.resolve(x)),
      (rs) => (rs.length ? share(rs, { from: prev.from, to: now.to }) : null),
    ),
  };
}

// B6: of the turns the effort judge graded, the share Log Pose gave the judge's level. The judge
// grades a whole week on the Monday after (judge.ts), so a rolling window is never judged: B6
// reads the newest weeks whose pass finished by the cut, each with only the verdicts of passes
// finished by then.
const JUDGE_BEHIND_MS = 14 * 86_400_000;
type JudgedSpan = { from: string; to: string; finished: string };

function judgedSpans(db: Database, until: number): JudgedSpan[] {
  return db
    .query<JudgedSpan, [string]>(
      `SELECT span_from AS "from", span_to AS "to", min(finished_at) AS finished
       FROM effort_judge_runs WHERE state IN ('done', 'capped') AND finished_at <= ?
       GROUP BY span_from, span_to ORDER BY span_to DESC LIMIT ${WEEKS}`,
    )
    .all(iso(until))
    .reverse();
}

async function logPosePain(
  dbs: ObserveDbs,
  w: PainWindow,
  home: string,
  project: ProjectOfSession,
): Promise<PainReading> {
  const spans = judgedSpans(dbs.app, w.until);
  const last = spans.at(-1);
  const pose = await readLogPose(home, spans[0] ? Date.parse(spans[0].from) : w.until);
  const store = new JudgeStore(dbs.app);
  const graded = spans.map((s) => judgeTurns(store, pose, s, iso(w.until)));
  type Graded = (typeof graded)[number];
  const fit = (ts: Graded) => {
    const n = { under: 0, ok: 0, over: 0, judged: 0, turns: ts.length };
    for (const { turn, v } of ts) {
      const f = v ? levelFit(turn.chosen, v) : null;
      if (!f) continue;
      n[f]++;
      n.judged++;
    }
    return n;
  };
  const okShare = (ts: Graded) => {
    const n = fit(ts);
    return pct(n.ok, n.judged);
  };
  const current = graded.at(-1) ?? [];
  const before = graded.at(-2) ?? [];
  const n = fit(current);
  const value = pct(n.ok, n.judged);
  const behind = !last || w.until - Date.parse(last.to) > JUDGE_BEHIND_MS;
  // A week the judge mostly skipped says nothing about the bands.
  const thin = n.judged * 2 < n.turns;
  const day = (t: string) => t.slice(5, 10);
  return {
    id: "B6",
    title: "Log Pose effort the judge agrees with",
    kind: "historical",
    at: iso(w.until),
    since: last ? last.from : null,
    value,
    unit: "%",
    previous: okShare(before),
    better: "higher",
    series: spans.map((s, i) => ({ weekStart: s.from, value: okShare(graded[i] ?? []) })),
    verdict: behind || n.turns === 0 || thin ? "unknown" : shareVerdict(value, 70, 55),
    action: behind
      ? `Judge behind: its newest finished week ${last ? `ends ${day(last.to)}` : "does not exist"}; run the effort judge`
      : thin
        ? `Run the effort judge on week ${day(last.from)}..${day(last.to)}: it graded ${n.judged} of ${n.turns} turns`
        : n.under >= n.over
          ? `Raise Log Pose's levels: ${pct(n.under, n.judged)} % of graded turns ran below the judge's`
          : `Lower Log Pose's levels: ${pct(n.over, n.judged)} % of graded turns ran above the judge's`,
    coverage: `${last ? `Week ${day(last.from)}..${day(last.to)}, judged ${day(last.finished)}` : "No judged week"}: the newest week whose judge pass finished by the cut (the judge grades each week on the Monday after; failed passes are not retried); Claude main sessions with Log Pose, ${n.judged} of ${n.turns} turns graded (${n.under} under, ${n.over} over); previous and series are the judged weeks before it`,
    harnesses: ["claude"],
    byProject: splitByProject(current, before, (t) => project(t.turn.sid), okShare),
  };
}

// A repo path in backticks, from a top folder, with an extension.
const REPO_PATH =
  /`((?:server|web|shared|scripts|e2e|docs|migrations|bin|src|lib|app|packages)\/[\w./-]+\.\w+)(?::\d+)?`/g;
const OLD_DAYS = 30;

// B9: memory notes that name a repo file that no longer exists, in each project's memory
// (~/.claude/projects/<cwd with / and . as ->/memory). Read now: a live figure.
async function memoryPain(dbs: ObserveDbs, w: PainWindow, home: string): Promise<PainReading> {
  const seen = new Set<string>();
  const dirs: { dir: string; root: string; project: string }[] = [];
  for (const { cwd } of dbs.app
    .query<{ cwd: string }, []>("SELECT DISTINCT cwd FROM agent_places")
    .all())
    for (const c of new Set([cwd, gitRoot(cwd)])) {
      const dir = join(home, ".claude", "projects", c.replace(/[/.]/g, "-"), "memory");
      if (seen.has(dir) || !existsSync(dir)) continue;
      seen.add(dir);
      dirs.push({ dir, root: gitRoot(c), project: dbs.projectOf(c) });
    }
  const by = new Map<string, number>();
  let notes = 0;
  let old = 0;
  let index = 0;
  // Every note read at once: hundreds of small files.
  const read = await Promise.all(
    dirs.map(async ({ dir, root, project }) => ({
      root,
      project,
      files: await Promise.all(
        (await readdir(dir))
          .filter((name) => name.endsWith(".md"))
          .map(async (name) => {
            const file = join(dir, name);
            const [text, info] = await Promise.all([readFile(file, "utf8"), stat(file)]);
            return { name, text, mtime: info.mtimeMs };
          }),
      ),
    })),
  );
  for (const { root, project, files } of read) {
    let stale = by.get(project) ?? 0;
    for (const { name, text, mtime } of files) {
      if (name === "MEMORY.md") {
        index += text.length;
        continue;
      }
      notes++;
      if (w.now - mtime > OLD_DAYS * 86_400_000) old++;
      const paths = new Set([...text.matchAll(REPO_PATH)].map((m) => m[1] as string));
      if ([...paths].some((p) => !existsSync(join(root, p)))) stale++;
    }
    by.set(project, stale);
  }
  const value = dirs.length ? [...by.values()].reduce((a, b) => a + b, 0) : null;
  const worst = [...by].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0];
  return {
    id: "B9",
    title: "Memory notes naming missing files",
    kind: "live",
    at: iso(w.now),
    since: null,
    value,
    unit: "count",
    previous: null,
    better: "lower",
    series: [],
    verdict: value === null ? "unknown" : value === 0 ? "ok" : value <= 5 ? "watch" : "bad",
    action:
      worst && worst[1] > 0
        ? `Fix or prune the ${worst[1]} notes in ${worst[0]}'s memory that name missing files`
        : "Keep the notes as they are",
    coverage: `${notes} notes in ${dirs.length} project memories; indexes ${Math.round(index / 1024)} KB, loaded at every session start; ${old} notes untouched for over ${OLD_DAYS} days (age is not use)`,
    harnesses: ["claude"],
    byProject: [...by]
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
      .map(([project, v]) => ({ project, value: v, previous: null })),
  };
}

// Every Poneglyph pain; `home` holds ~/.claude and the Log Pose logs.
export function poneglyphPains(home: string): PainSource {
  return async (dbs, w) => {
    // Start the file reads first, so their I/O runs while the database pains compute.
    const project = sessionProjects(dbs.app, blocks(w), dbs.placeProject);
    const files = Promise.all([
      routerPain(dbs, w, home, project),
      logPosePain(dbs, w, home, project),
      memoryPain(dbs, w, home),
    ]);
    return [...dbPains(dbs, w), ...(await files)];
  };
}

export const pains = poneglyphPains(homedir());
