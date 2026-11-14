import type { JudgeReport } from "../../../server/features/usage/judge.ts";
import type { LogPoseReport } from "../../../server/features/usage/logpose.ts";
import type { RouterReport } from "../../../server/features/usage/router.ts";
import type { LogPoseView } from "../../../server/features/usage/types.ts";
import type { UsageWeeks } from "../../../shared/usage-weeks.ts";

// A router period: the hook's four weeks before Log Pose, by default.
export const router = (over: Partial<RouterReport> = {}): RouterReport => ({
  runs: 100,
  agentRuns: 0,
  outcomes: { ok: 90, empty: 5, "bad-output": 0, error: 2, timeout: 3, superseded: 0 },
  latency: { p50: 5000, p90: 8000 },
  suggested: 50,
  accepted: 15,
  early: 0,
  notes: 40,
  delivered: 36,
  loads: 20,
  missed: 6,
  missedTop: [],
  phase: { loads: 0, missed: 0 },
  fixes: { runs: 0, total: 0 },
  cost: { usd: 0.1, runs: 50, input: 0, output: 0 },
  bySkill: [],
  trend: [],
  unjoined: 0,
  unreadable: 0,
  errors: [],
  files: 1,
  ...over,
});

// A small week of the mod: 12 classified prompts.
export const pose = (over: Partial<LogPoseReport> = {}): LogPoseReport => ({
  since: "2026-10-15T22:34:00.000Z",
  prompts: 14,
  classified: 12,
  outcomes: { ok: 12 },
  latency: { p50: 1800, p90: 2500 },
  onTime: { notes: 12, delivered: 12 },
  levels: [
    { difficulty: "easy", effort: "low", count: 3 },
    { difficulty: "normal", effort: "medium", count: 6 },
    { difficulty: "hard", effort: "high", count: 3 },
    { difficulty: "", effort: "medium", count: 2 },
  ],
  floor: { level: "high", raised: 4, of: 12 },
  byLevel: [
    { effort: "high", turns: 10, stepsP50: 6, usd: 3, priced: 10, under: 0, over: 2 },
    { effort: "medium", turns: 4, stepsP50: 24, usd: 1, priced: 4, under: 3, over: 0 },
  ],
  leads: { underSteps: 20, overSteps: 2, overTools: 1 },
  overrides: [{ effort: "high", reason: "needs design" }],
  gauges: [
    { gauge: 0, turns: 8, ok: 7, under: 0, over: 1, advisorUsd: 0.4 },
    { gauge: 3, turns: 4, ok: 1, under: 3, over: 0, advisorUsd: 0.8 },
  ],
  cacheBreaks: 1,
  levelChanges: 5,
  steer: 0,
  dictation: {
    prompts: 2,
    total: 3,
    logged: 5,
    pairs: [{ heard: "biom", meant: "Biome", count: 2 }],
  },
  classify: { usd: 0.0312, runs: 12, unpriced: 0 },
  unreadable: 0,
  errors: [],
  ...over,
});

// No pass yet: nothing judged, the button on.
export const judge = (over: Partial<JudgeReport> = {}): JudgeReport => ({
  span: { from: "2026-10-16T18:00:00.000Z", to: "2026-10-22T10:00:00.000Z" },
  turns: 14,
  judged: 0,
  effort: { chosen: { under: 0, ok: 0, over: 0 }, applied: { under: 0, ok: 0, over: 0 } },
  byChosen: [],
  gauge: { under: 0, ok: 0, over: 0 },
  fixes: { ok: 0, wrong: 0, missed: 0, missedTop: [] },
  worst: [],
  last: null,
  running: false,
  available: true,
  auto: true,
  estimate: { turns: 14, usd: 0.0812 },
  ...over,
});

export const view = (
  over: Partial<LogPoseReport> = {},
  judged: Partial<JudgeReport> = {},
): LogPoseView => ({
  report: pose(over),
  mod: router({
    runs: 12,
    outcomes: { ok: 12, empty: 0, "bad-output": 0, error: 0, timeout: 0, superseded: 0 },
    latency: { p50: 1800, p90: 2500 },
    suggested: 10,
    accepted: 5,
    notes: 10,
    delivered: 10,
    loads: 5,
    missed: 2,
    cost: { usd: 0, runs: 0, input: 0, output: 0 },
  }),
  baseline: { ...router(), from: "2026-09-17T22:27:00.000Z", to: "2026-10-15T22:27:00.000Z" },
  efforts: {
    before: [
      { effort: "high", calls: 70 },
      { effort: "medium", calls: 25 },
      { effort: "xhigh", calls: 5 },
      { effort: "", calls: 9 },
    ],
    after: [
      { effort: "medium", calls: 90 },
      { effort: "high", calls: 10 },
    ],
  },
  judge: judge(judged),
});

// Seven quota weeks as the server sends them, with the counts measured on 2026-10-27: the hook
// until 15 Oct 22:27, Log Pose after; the last week runs to 30 Oct.
const WEEK_MS = 7 * 86_400_000;
const T0 = Date.parse("2026-09-11T18:00:00.000Z");
const at = (i: number) => new Date(T0 + i * WEEK_MS).toISOString();
const counts = (suggested: number, accepted: number, loads: number, missed: number) => ({
  suggested,
  accepted,
  loads,
  missed,
  notes: suggested,
  delivered: suggested,
  phaseLoads: 0,
  phaseMissed: 0,
});
const lead = (calls: number, high: number, xhigh: number) => ({ calls, high, xhigh });
const spend = (total: number, advisor: number, gauged: number, sub: number, off: number) => ({
  total,
  advisor,
  advisorGauged: gauged,
  subagent: sub,
  subagentOffOpus: off,
});
const fit = (under: number, ok: number, over: number) => ({ under, ok, over });
export const usageWeeks = (): UsageWeeks => ({
  weeks: [
    { usd: spend(245, 15, 0, 12, 12), lead: lead(500, 500, 187) },
    { usd: spend(300, 21.6, 0, 1, 1), lead: lead(400, 269, 14) },
    { usd: spend(580, 66.7, 0, 14, 6.15), lead: lead(800, 790, 10) },
    { usd: spend(1500, 168, 0, 58, 29.1), lead: lead(1000, 996, 16), hook: counts(62, 5, 13, 8) },
    {
      usd: spend(1130, 109.6, 12.4, 61, 46.6),
      floor: { raised: 16, of: 17 },
      gauge: { ok: 21, turns: 46 },
      lead: lead(1000, 313, 94),
      hook: counts(236, 66, 88, 22),
      mod: counts(46, 10, 12, 3),
    },
    {
      usd: spend(380, 58.5, 26.6, 5, 5),
      floor: { raised: 2, of: 100 },
      gauge: { ok: 44, turns: 95 },
      judge: { turns: 120, judged: 92, effort: fit(40, 29, 23), gauge: fit(10, 8, 72) },
      lead: lead(900, 464, 316),
      mod: counts(57, 30, 30, 6),
    },
    {
      usd: spend(790, 112, 57.7, 43, 36.2),
      floor: { raised: 10, of: 367 },
      gauge: { ok: 158, turns: 346 },
      judge: { turns: 352, judged: 148, effort: fit(50, 71, 27), gauge: fit(3, 28, 110) },
      lead: lead(1100, 670, 30),
      mod: { ...counts(165, 61, 69, 19), phaseLoads: 18, phaseMissed: 18 },
    },
  ].map((w, i) => ({
    from: at(i),
    to: at(i + 1),
    floor: null,
    gauge: null,
    judge: null,
    hook: null,
    mod: null,
    ...w,
  })),
  logPoseSince: "2026-10-15T22:27:34.914Z",
  baseline: {
    ...counts(297, 71, 101, 30),
    from: "2026-09-17T22:27:34.914Z",
    to: "2026-10-15T22:27:34.914Z",
  },
  marks: [
    { at: "2026-09-01T00:00:00.000Z", label: "Before the window" },
    { at: "2026-10-15T22:27:00.000Z", label: "Log Pose replaces the hook" },
  ],
});
