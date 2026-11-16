import type { Database } from "bun:sqlite";
import type { RouterCounts, UsageWeek, UsageWeeks } from "../../../shared/usage-weeks.ts";
import type { Config } from "../../config.ts";
import { GAUGE_CAP_AT, gaugeFitOf, type JudgeStore, judgedTurns, levelFit } from "./judge.ts";
import { effortCalls, type LogPoseLogs, logPoseReport, pricedCalls } from "./logpose.ts";
import { periodCut } from "./period.ts";
import { costOf, priceOf } from "./pricing.ts";
import { type Cut, rowsBetween } from "./report.ts";
import {
  type RouterLogs,
  type RouterReport,
  routerContext,
  routerReport,
  routerSpan,
} from "./router.ts";

// How the AI was used, week by week: the chart at the foot of General reads the last quota
// weeks side by side. The logs are read once by the route; each week is cut from them.

export const WEEKS = 7;
// The hook's weeks before the mod's first run: the line the mod is measured against.
export const BASELINE_MS = 28 * 86_400_000;
export const baselineCut = (first: number): Cut => ({
  from: new Date(first - BASELINE_MS).toISOString(),
  to: new Date(first).toISOString(),
});

// Changes to how the lead routes skills and sets effort. The router hook's from its merge into
// poneglyph (PR #52); Log Pose's from when each version reached the plugin cache, which a
// session takes when it restarts.
// ponytail: dated by hand, add the next Log Pose version that changes routing or effort.
export const MARKS: UsageWeeks["marks"] = [
  { at: "2026-10-13T17:27:00.000Z", label: "Router hook: async run and turn nudges (PR merged)" },
  {
    at: "2026-10-15T22:27:00.000Z",
    label: "Log Pose 0.1.0 replaces the hook: effort, advisor gauge, skills",
  },
  { at: "2026-10-16T17:33:00.000Z", label: "0.3.0 installed: phase hints for two skills" },
  {
    at: "2026-10-23T14:50:00.000Z",
    label:
      "0.3.5–0.3.6 installed: hints become a block; hard and unclear tasks go from xhigh to high",
  },
  // 0.3.7 reached the cache on 25 Oct 10:40, 0.3.9 and 0.3.10 on 26 Oct: one mark at 0.3.9.
  { at: "2026-10-26T15:05:00.000Z", label: "0.3.7–0.3.10 installed" },
  { at: "2026-11-14T16:04:00.000Z", label: "0.3.11–0.3.13 installed: Fable 5.2 effort control" },
  {
    at: new Date(GAUGE_CAP_AT).toISOString(),
    label: "0.3.14–0.3.16 installed: + and _ prefixes; advisor gauge capped at 1",
  },
];

const OPUS = /opus/i;
const HIGH = new Set(["high", "xhigh", "max"]);
const XHIGH = new Set(["xhigh", "max"]);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

const countsOf = (r: RouterReport): RouterCounts => ({
  suggested: r.suggested,
  accepted: r.accepted,
  loads: r.loads,
  missed: r.missed,
  notes: r.notes,
  delivered: r.delivered,
  phaseLoads: r.phase.loads,
  phaseMissed: r.phase.missed,
});

function spendOf(db: Database, config: Config, cut: Cut) {
  const usd = { total: 0, advisor: 0, subagent: 0, subagentOffOpus: 0 };
  for (const r of rowsBetween(db, cut)) {
    const price = priceOf(config.pricing, r.model, Boolean(r.long));
    if (!price) continue;
    const cost = costOf(price, r);
    usd.total += cost;
    if (r.role === "advisor") usd.advisor += cost;
    else if (r.agent) {
      usd.subagent += cost;
      if (!OPUS.test(r.model)) usd.subagentOffOpus += cost;
    }
  }
  return usd;
}

type Plan = { weeklyResetAt: string | null; now?: Date };

// The last WEEKS quota weeks, oldest first, the current one last.
export const weekCuts = (db: Database, plan: Plan): Cut[] =>
  Array.from({ length: WEEKS }, (_, i) => {
    const { b } = periodCut(db, { kind: "week", offset: WEEKS - 1 - i }, plan);
    return { from: b.start.toISOString(), to: b.end.toISOString() };
  });

// Each `Bun.sleep(0)` lets the server answer other requests between weeks: Bun serves on one
// thread.
export async function usageWeeks(
  db: Database,
  config: Config,
  store: JudgeStore | null,
  pose: LogPoseLogs,
  logs: RouterLogs,
  plan: Plan,
): Promise<UsageWeeks> {
  const cuts = weekCuts(db, plan);
  const mod = logs.runs.filter((r) => r.engine === "mod");
  const hook = logs.runs.filter((r) => r.engine === "hook");
  const first = mod[0]?.at;
  const span = { from: cuts[0]?.from ?? "", to: cuts.at(-1)?.to ?? "" };
  const judged = judgedTurns(store, pose, span);
  const before = first === undefined ? null : baselineCut(first);
  // One read of the sessions for every report below: from the oldest trend they read.
  const ctx = routerContext(
    db,
    Math.min(
      routerSpan(span).from,
      ...[...cuts, ...(before ? [before] : [])].map((c) => routerSpan(c).from),
    ),
    routerSpan(span).to,
  );
  const weeks: UsageWeek[] = [];
  for (const cut of cuts) {
    const spend = spendOf(db, config, cut);
    const report = logPoseReport(
      pose,
      mod,
      null,
      cut,
      pricedCalls(db, config.pricing, cut.from, cut.to),
    );
    const gauged = sum(report.gauges.map((g) => g.turns));
    const turns = judged.filter(
      ({ turn }) => turn.at >= Date.parse(cut.from) && turn.at < Date.parse(cut.to),
    );
    const judge = {
      turns: turns.length,
      judged: 0,
      effort: { under: 0, ok: 0, over: 0 },
      gauge: { under: 0, ok: 0, over: 0 },
    };
    for (const { turn, v } of turns) {
      if (!v) continue;
      judge.judged++;
      const effort = levelFit(turn.chosen, v);
      if (effort) judge.effort[effort]++;
      const gauge = gaugeFitOf(turn, v);
      if (gauge) judge.gauge[gauge]++;
    }
    const levels = effortCalls(db, cut.from, cut.to).filter((e) => e.effort !== "");
    const engine = (runs: typeof mod) => {
      const r = routerReport(db, { ...logs, runs }, cut, ctx);
      return r.runs > 0 ? countsOf(r) : null;
    };
    weeks.push({
      ...cut,
      usd:
        spend.total > 0
          ? { ...spend, advisorGauged: sum(report.gauges.map((g) => g.advisorUsd)) }
          : null,
      floor: report.floor.of > 0 ? { raised: report.floor.raised, of: report.floor.of } : null,
      gauge: gauged > 0 ? { ok: sum(report.gauges.map((g) => g.ok)), turns: gauged } : null,
      judge: judge.judged > 0 ? judge : null,
      lead:
        levels.length > 0
          ? {
              calls: sum(levels.map((e) => e.calls)),
              high: sum(levels.filter((e) => HIGH.has(e.effort)).map((e) => e.calls)),
              xhigh: sum(levels.filter((e) => XHIGH.has(e.effort)).map((e) => e.calls)),
            }
          : null,
      // A stray hook run after the mod replaced it is not the hook's era.
      hook: first === undefined || Date.parse(cut.from) < first ? engine(hook) : null,
      mod: engine(mod),
    });
    await Bun.sleep(0);
  }
  return {
    weeks,
    logPoseSince: first === undefined ? null : new Date(first).toISOString(),
    baseline: before
      ? { ...countsOf(routerReport(db, { ...logs, runs: hook }, before, ctx)), ...before }
      : null,
    marks: MARKS,
  };
}
