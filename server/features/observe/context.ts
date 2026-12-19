import { z } from "zod";
import type { PainReading } from "../../../shared/observe/pain.ts";
import { blocks, type Cut, type ObserveDbs, type PainSource, type PainWindow } from "./dbs.ts";
import { backfillGap, type SpanRow, spanRows } from "./waits.ts";

// A3: compactions. Historical: automatic compactions of a main conversation that ran while the
// agent worked, so it stopped for their duration; those Claude Code ran while idle (its "compacted
// while idle" notice) and manual /compact are counted apart. A compaction belongs to the window
// its end falls in. Live: the context of each session that called the model in the LIVE_MS
// before the last ingested call, from its latest call in agent_usage; stamped with that call's
// time, since agent_usage is only as fresh as the last ingest.

const LIVE_MS = 10 * 60_000;
// Claude Code compacts near 265k tokens; past 200k a session is close to it.
export const NEAR_TOKENS = 200_000;
const STALLS = { watch: 15, bad: 40 };

export type Compactions = {
  stalled: number;
  idle: number;
  manual: number;
  subagent: number;
  // Minutes the stalled ones took, summed.
  stallMinutes: number;
  medianBefore: number | null;
  byProject: Map<string, number>;
};

export function compactionsOf(rows: SpanRow[], c: Cut): Compactions {
  const out: Compactions = {
    stalled: 0,
    idle: 0,
    manual: 0,
    subagent: 0,
    stallMinutes: 0,
    medianBefore: null,
    byProject: new Map(),
  };
  const before: number[] = [];
  for (const r of rows) {
    if (r.kind !== "compaction" || r.endedAt === null || r.endedAt <= c.from || r.endedAt > c.to)
      continue;
    if (r.agentId) {
      out.subagent++;
      continue;
    }
    if (r.outcome === "idle") out.idle++;
    else if (r.outcome === "manual") out.manual++;
    else {
      out.stalled++;
      out.stallMinutes += (r.endedAt - r.startedAt) / 60_000;
      if (r.project) out.byProject.set(r.project, (out.byProject.get(r.project) ?? 0) + 1);
      if (r.n1 !== null) before.push(r.n1);
    }
  }
  before.sort((a, b) => a - b);
  out.medianBefore = before.length ? (before[Math.floor((before.length - 1) / 2)] ?? null) : null;
  out.stallMinutes = Math.round(out.stallMinutes);
  return out;
}

export function compactionReading(rows: SpanRow[], w: PainWindow): PainReading {
  const cuts = blocks(w);
  const per = cuts.map((c) => compactionsOf(rows, c));
  const now = per[per.length - 1] as Compactions;
  const prev = per[per.length - 2] as Compactions;
  const any = (x: Compactions) => x.stalled + x.idle + x.manual + x.subagent > 0;
  return {
    id: "A3a",
    title: "Compactions that stopped an agent",
    kind: "historical",
    at: new Date(w.until).toISOString(),
    since: new Date(w.since).toISOString(),
    value: any(now) ? now.stalled : null,
    unit: "count",
    previous: any(prev) ? prev.stalled : null,
    better: "lower",
    series: per.map((x, i) => ({
      weekStart: new Date((cuts[i] as Cut).from).toISOString(),
      value: any(x) ? x.stalled : null,
    })),
    verdict: !any(now)
      ? "unknown"
      : now.stalled >= STALLS.bad
        ? "bad"
        : now.stalled >= STALLS.watch
          ? "watch"
          : "ok",
    action: "/clear or split the task before the context nears 200k tokens",
    coverage: `${now.stallMinutes} min stopped, median ${now.medianBefore ?? "-"} tokens before; apart: ${now.idle} while idle, ${now.manual} manual, ${now.subagent} in subagents. Claude main sessions.`,
    harnesses: ["claude"],
    byProject: [...now.byProject]
      .map(([project, value]) => ({ project, value, previous: prev.byProject.get(project) ?? 0 }))
      .sort((a, b) => b.value - a.value),
  };
}

const Live = z.object({
  session_id: z.string(),
  tokens: z.number(),
  cwd: z.string().nullable(),
  branch: z.string().nullable(),
});

export type LiveContext = { sessionId: string; tokens: number; project: string };

// The newest call the ingest stored, at or before `upTo` when given; null for none.
export function lastCall(dbs: ObserveDbs, upTo?: number): number | null {
  const row =
    upTo === undefined
      ? dbs.app.query<{ at: string | null }, []>("SELECT max(at) AS at FROM agent_usage").get()
      : dbs.app
          .query<{ at: string | null }, [string]>(
            "SELECT max(at) AS at FROM agent_usage WHERE at <= ?",
          )
          .get(new Date(upTo).toISOString());
  if (!row?.at) return null;
  const at = Date.parse(row.at);
  if (Number.isNaN(at)) throw new Error(`agent_usage holds a bad time: ${row.at}`);
  return at;
}

// The prompt size of each session's latest main call in the LIVE_MS up to `now`.
export function liveContexts(dbs: ObserveDbs, now: number): LiveContext[] {
  return dbs.app
    .query<unknown, [string, string]>(
      `SELECT u.session_id, u.input + u.cache_read + u.cache_write + u.cache_write_1h AS tokens,
              p.cwd, p.branch, max(u.at) AS last
         FROM agent_usage u LEFT JOIN agent_places p ON p.id = u.place_id
        WHERE u.at > ? AND u.at <= ? AND u.harness = 'claude' AND u.agent = '' AND u.role = 'call'
        GROUP BY u.session_id`,
    )
    .all(new Date(now - LIVE_MS).toISOString(), new Date(now).toISOString())
    .map((raw) => {
      const r = Live.parse(raw);
      return {
        sessionId: r.session_id,
        tokens: r.tokens,
        project: r.cwd === null ? "" : dbs.projectOf(r.cwd, r.branch ?? ""),
      };
    })
    .sort((a, b) => b.tokens - a.tokens);
}

export function liveReading(live: LiveContext[], now: number): PainReading {
  const near = live.filter((l) => l.tokens >= NEAR_TOKENS);
  const projects = new Map<string, number>();
  for (const l of near) if (l.project) projects.set(l.project, (projects.get(l.project) ?? 0) + 1);
  return {
    id: "A3b",
    title: "Live sessions near compaction",
    kind: "live",
    at: new Date(now).toISOString(),
    since: null,
    value: live.length ? near.length : null,
    unit: "count",
    previous: null,
    better: "lower",
    series: [],
    verdict: !live.length ? "unknown" : near.length >= 3 ? "bad" : near.length ? "watch" : "ok",
    action: "/clear or hand over the sessions over 200k tokens before they compact mid-task",
    coverage: `${live.length} sessions called the model in the 10 min before the last ingested call; largest ${live[0]?.tokens ?? "-"} tokens. Claude main sessions; the ingest runs every 5 min.`,
    harnesses: ["claude"],
    byProject: [...projects]
      .map(([project, value]) => ({ project, value, previous: null }))
      .sort((a, b) => b.value - a.value),
  };
}

export const pains: PainSource = (dbs, w) => {
  const at = lastCall(dbs, w.now) ?? w.now;
  const live = liveReading(liveContexts(dbs, at), at);
  const from = blocks(w)[0]?.from ?? w.since;
  const stalls = compactionReading(spanRows(dbs, from, w.until, ["compaction"]), w);
  const gap = backfillGap(dbs, w);
  return [gap ? { ...stalls, notComparable: gap } : stalls, live];
};
