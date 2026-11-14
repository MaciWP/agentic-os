import { z } from "zod";

// The last quota weeks of how the AI is used, for the chart at the foot of General: counts and
// dollars only, so the page works out each share and its band. A part with nothing to count in
// a week is null, never zero.

// Skills Log Pose asks for before a tool call, not from the prompt (its `PHASE_SKILLS`, from
// 0.3.0 on 2026-10-16). The router's figures leave them out everywhere: the hint loads one
// whatever the router said, so a suggestion of it would count as taken, and a load of it is
// never a miss. Counted apart as `phaseLoads`.
export const PHASE_SKILLS = new Set(["prompt-design", "natural-writing"]);

const count = z.number().int().nonnegative();
const usd = z.number().nonnegative();
const Fit = z.object({ under: count, ok: count, over: count });

// The router's figures for one engine, the hook or the Log Pose mod.
export const RouterCounts = z.object({
  suggested: count,
  accepted: count,
  loads: count,
  missed: count,
  notes: count,
  delivered: count,
  // Loads of the skills Log Pose asks for before a tool call, which `loads` leaves out, and
  // those its run did not suggest.
  phaseLoads: count,
  phaseMissed: count,
});

export const UsageWeek = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  // Priced spend: the whole week, the advisor's, the advisor's in turns Log Pose gave a gauge,
  // the subagents' and the subagents' off Opus.
  usd: z
    .object({ total: usd, advisor: usd, advisorGauged: usd, subagent: usd, subagentOffOpus: usd })
    .nullable(),
  // Prompts Log Pose classified, and how many the session's own level lifted.
  floor: z.object({ raised: count, of: count }).nullable(),
  // Turns with a gauge, and how many called the advisor as asked.
  gauge: z.object({ ok: count, turns: count }).nullable(),
  // The effort judge: turns with a step, those judged, and its verdict on the mod's level and
  // gauge.
  judge: z.object({ turns: count, judged: count, effort: Fit, gauge: Fit }).nullable(),
  // The main session's Claude calls with a level, at high or above, at xhigh or above.
  lead: z.object({ calls: count, high: count, xhigh: count }).nullable(),
  hook: RouterCounts.nullable(),
  mod: RouterCounts.nullable(),
});

export const UsageWeeks = z.object({
  // Oldest first; the last one is the current week.
  weeks: z.array(UsageWeek),
  // The mod's first run: before it the hook routed skills, after it Log Pose.
  logPoseSince: z.iso.datetime().nullable(),
  // The hook's four weeks before the mod, the line the mod is measured against.
  baseline: RouterCounts.extend({ from: z.iso.datetime(), to: z.iso.datetime() }).nullable(),
  // Dated changes to the tools that route skills and set effort.
  marks: z.array(z.object({ at: z.iso.datetime(), label: z.string() })),
});

export type RouterCounts = z.infer<typeof RouterCounts>;
export type UsageWeek = z.infer<typeof UsageWeek>;
export type UsageWeeks = z.infer<typeof UsageWeeks>;
