import type { RouterReport } from "../../../server/features/usage/router.ts";
import type { Coverage, LogPoseView } from "../../../server/features/usage/types.ts";
import { t } from "../../i18n.ts";
import { share } from "./charts.tsx";
import { fitShare } from "./judge.tsx";
import { ALL, amountOf, unitOf } from "./ledger.ts";
import type { UsagePeriod, UsageReport, UsageTab } from "./queries.ts";
import { TARGETS, type Target, type Verdict, verdictOf, withBase } from "./targets.ts";

// Every figure the page judges against a goal, worked out once: the card in its tab, the goals
// line in General and the mark on each tab read the same value, so they never disagree. A
// value is null when the period has no data for it, never a pass.

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : null);

export type Health = {
  sessions: number;
  hooks: { runs: number; blocks: number; failures: number; ms: number; worst: string[] };
  skills: { share: number; loads: number; distinct: number };
};

export function healthOf(r: UsageReport): Health {
  const unit = unitOf(r);
  const amount = amountOf(r.total, unit);
  const hooks = r.events.hooks;
  return {
    sessions: r.tickets[ALL]?.sessionCount ?? 0,
    hooks: {
      runs: sum(hooks.map((h) => h.ok + h.block + h.error + h.timeout)),
      blocks: sum(hooks.map((h) => h.block)),
      failures: sum(hooks.map((h) => h.error + h.timeout)),
      ms: sum(hooks.map((h) => h.totalMs)),
      worst: hooks.filter((h) => h.error + h.timeout > 0).map((h) => h.name),
    },
    skills: {
      share: share(sum(r.bySkill.map((l) => amountOf(l, unit))), amount),
      loads: sum(r.events.skills.map((s) => s.count)),
      distinct: new Set(r.events.skills.map((s) => s.name)).size,
    },
  };
}

// Files of the period the page could not read: transcripts, router lines and Log Pose rows.
export const unreadOf = (r: UsageReport) =>
  r.ingest.errors.length + (r.router?.unreadable ?? 0) + (r.logPose?.report?.unreadable ?? 0);

// What is plainly broken, for the mark on the Tooling tab: failed hook runs and unread files.
export const healthFaults = (r: UsageReport) => healthOf(r).hooks.failures + unreadOf(r);

// The router's calls that gave no usable answer: late, failed or unreadable output.
export const routerFailed = (r: RouterReport) =>
  ratio(r.outcomes.error + r.outcomes["bad-output"] + r.outcomes.timeout, r.runs);

export const advisorShareOf = (r: UsageReport) => {
  const unit = unitOf(r);
  const advisor = r.byRole.find((l) => l.key === "advisor");
  return ratio(advisor ? amountOf(advisor, unit) : 0, amountOf(r.total, unit));
};

export const coverageOf = (c: Coverage | null) =>
  c && c.harnessUsd > 0 ? c.oursUsd / c.harnessUsd : null;

// Hits and misses of Log Pose's own runs, against the hook's last four weeks before it: the
// weekly chart's figures. A period with no Log Pose run has nothing to compare, so no goal.
const NO_MOD: Target = { text: t("no goal: no Log Pose run in this period") };
export function routerVerdicts(v: LogPoseView | null | undefined) {
  const m = v && v.mod.runs > 0 ? v.mod : null;
  const b = m ? v?.baseline : null;
  return {
    accepted: {
      value: m ? ratio(m.accepted, m.suggested) : null,
      n: m?.suggested,
      target: m
        ? withBase(TARGETS.accepted, b ? ratio(b.accepted, b.suggested) : null, t("the hook's"))
        : NO_MOD,
      counts: m ? ([m.accepted, m.suggested] as const) : null,
    },
    missed: {
      value: m ? ratio(m.missed, m.loads) : null,
      n: m?.loads,
      target: m
        ? withBase(TARGETS.missed, b ? ratio(b.missed, b.loads) : null, t("the hook's"))
        : NO_MOD,
      counts: m ? ([m.missed, m.loads] as const) : null,
    },
  };
}

export const routerGoals = (r: RouterReport | null) => ({
  accepted: r ? ratio(r.accepted, r.suggested) : null,
  missed: r ? ratio(r.missed, r.loads) : null,
  delivered: r ? ratio(r.delivered, r.notes) : null,
});

export function logPoseGoals(v: LogPoseView | null | undefined) {
  if (v == null)
    return {
      overrides: null,
      effortFit: null,
      gaugeFollowed: null,
      gaugeFit: null,
      fixesRight: null,
    };
  const { report: r, judge: j } = v;
  return {
    overrides: ratio(r.overrides.length, r.classified),
    effortFit: fitShare(j.effort.chosen),
    gaugeFollowed: ratio(sum(r.gauges.map((g) => g.ok)), sum(r.gauges.map((g) => g.turns))),
    gaugeFit: fitShare(j.gauge),
    fixesRight: ratio(j.fixes.ok, j.fixes.ok + j.fixes.wrong),
  };
}

export type GoalKey = keyof typeof TARGETS;

// Where each goal's card lives, and its name as a noun.
export const GOALS: { key: GoalKey; label: string; tab: UsageTab }[] = [
  { key: "coverage", label: t("Coverage"), tab: "general" },
  { key: "advisorShare", label: t("Advisor share"), tab: "spend" },
  { key: "overrides", label: t("Opus level fixes"), tab: "logpose" },
  { key: "effortFit", label: t("Effort hit rate"), tab: "logpose" },
  { key: "gaugeFollowed", label: t("Gauge followed"), tab: "logpose" },
  { key: "gaugeFit", label: t("Gauge well set"), tab: "logpose" },
  { key: "fixesRight", label: t("Dictation fixes"), tab: "logpose" },
  { key: "accepted", label: t("Hit rate"), tab: "router" },
  { key: "missed", label: t("Missed skills"), tab: "router" },
  { key: "delivered", label: t("Notes on time"), tab: "router" },
  { key: "failed", label: t("Router failures"), tab: "health" },
  { key: "cacheBreaks", label: t("Cache breaks"), tab: "health" },
  { key: "hookFailures", label: t("Hook failures"), tab: "health" },
];

export type Goal = {
  key: GoalKey;
  label: string;
  tab: UsageTab;
  target: Target;
  value: number | null;
  // The count a share is out of, for a target against a measured rate.
  n?: number;
  verdict: Verdict | null;
};

// Health's three goals: a router that does not answer, cache breaks and failed hook runs.
export function healthGoals(r: UsageReport) {
  const { hooks } = healthOf(r);
  const pose = r.logPose?.report;
  return {
    failed: r.router ? routerFailed(r.router) : null,
    cacheBreaks: pose ? pose.cacheBreaks : null,
    hookFailures: hooks.runs === 0 ? null : hooks.failures,
  };
}

// The period's own data brings only coverage: while it loads, coverage is null.
export function goalsOf(r: UsageReport, p: UsagePeriod | undefined): Goal[] {
  const values: Record<GoalKey, number | null> = {
    coverage: coverageOf(p?.coverage ?? null),
    advisorShare: advisorShareOf(r),
    ...logPoseGoals(r.logPose),
    ...routerGoals(r.router),
    ...healthGoals(r),
  };
  const router = routerVerdicts(r.logPose);
  return GOALS.map((g) => {
    const judged = g.key === "accepted" || g.key === "missed" ? router[g.key] : null;
    const value = judged ? judged.value : values[g.key];
    const target: Target = judged ? judged.target : TARGETS[g.key];
    const n = judged?.n;
    return { ...g, target, value, n, verdict: value === null ? null : verdictOf(value, target, n) };
  });
}

// Goals off per tab, for the mark beside its name.
export const offByTab = (goals: Goal[]) => {
  const out: Partial<Record<UsageTab, number>> = {};
  for (const g of goals) if (g.verdict === "bad") out[g.tab] = (out[g.tab] ?? 0) + 1;
  return out;
};
