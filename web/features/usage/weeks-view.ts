import type { UsageWeek, UsageWeeks } from "../../../shared/usage-weeks.ts";
import { t } from "../../i18n.ts";
import { pct } from "./charts.tsx";
import {
  SUB_MIN_USD,
  SUB_OFF_OPUS,
  TARGETS,
  type Target,
  type Verdict,
  verdictOf,
  wilson,
  withBase,
} from "./targets.ts";

// The chart at the foot of General as data: lanes of weekly series on one time axis, each
// figure with its latest week, its verdict and the rule behind it. Kept apart from the drawing
// so the rules are tested without a page.

// Whose weeks a series reads: all of them, or only the hook's or Log Pose's part of the week
// Log Pose started in, drawn at the middle of that part.
type Era = "all" | "hook" | "pose";

// `k` of `n`: a count, or dollars for a share of spend.
export type Point = {
  week: number;
  at: number;
  value: number;
  k: number;
  n: number;
  band: [number, number] | null;
  // The week in progress, or one with too little to judge: drawn hollow.
  open: boolean;
};
export type Line = {
  key: string;
  label: string;
  color: string;
  points: Point[];
  dash?: string;
  thin?: boolean;
};
export type Figure = {
  key: string;
  label: string;
  // The latest week with data in the figure's main line.
  now: Point | null;
  verdict: Verdict | null;
  // The rule its verdict follows: a range drawn as a zone, or a rate drawn as a line.
  target: Target | null;
  lines: Line[];
  base: { value: number; label: string } | null;
  // Whether the main line's points are counts, with a 95 % band.
  counts: boolean;
  // Values that are plain numbers per week, not shares; drawn on a scale of their own.
  unit?: "number";
  sub: string;
};
export type Lane = {
  key: string;
  title: string;
  who: string;
  verdict: Verdict | null;
  text: string;
  figures: Figure[];
  // What the lane cannot show, and why: drawn as not measurable, never as a zero.
  missing?: { label: string; why: string }[];
};
export type WeeksView = {
  from: number;
  to: number;
  weeks: { at: number; from: number }[];
  marks: { n: number; at: number; label: string }[];
  lanes: Lane[];
};

type Count = readonly [number, number] | null;
type Pick = (w: UsageWeek) => Count;
type Spend = NonNullable<UsageWeek["usd"]>;

// The main agent's level fell from high to medium on 10 Oct; no change in the logs or the
// repos explains it (searched on 2026-10-27).
const HIGH_DROP = Date.parse("2026-10-10T12:00:00.000Z");

const spanOf = (w: UsageWeek, since: number | null, era: Era): [number, number] => {
  const from = Date.parse(w.from);
  const to = Date.parse(w.to);
  if (era === "all" || since === null || since <= from || since >= to) return [from, to];
  return era === "hook" ? [from, since] : [since, to];
};

const fitCount = (f: { under: number; ok: number; over: number }) =>
  [f.ok, f.under + f.ok + f.over] as const;

const NEAR: Record<"up" | "down", Record<Verdict | "none", string>> = {
  up: {
    ok: t("above the hook beyond noise"),
    warn: t("level with the hook within noise"),
    bad: t("below the hook beyond noise"),
    none: t("has no data this week"),
  },
  down: {
    ok: t("below the hook beyond noise"),
    warn: t("level with the hook within noise"),
    bad: t("above the hook beyond noise"),
    none: t("has no data this week"),
  },
};

export function weeksView(d: UsageWeeks, now: number): WeeksView {
  const since = d.logPoseSince ? Date.parse(d.logPoseSince) : null;
  const axis = axisOf(d, now);
  const { from, to } = axis;
  const series = (pick: Pick, era: Era, band: boolean, low?: (k: number, n: number) => boolean) =>
    d.weeks.flatMap((w, week): Point[] => {
      const c = pick(w);
      if (!c || c[1] <= 0) return [];
      const [k, n] = c;
      const [a, b] = spanOf(w, since, era);
      return [
        {
          week,
          at: (a + b) / 2,
          value: k / n,
          k,
          n,
          band: band ? wilson(k, n) : null,
          open: Date.parse(w.to) > now || (low?.(k, n) ?? false),
        },
      ];
    });
  const line = (key: string, label: string, points: Point[], look: Partial<Line> = {}): Line => ({
    key,
    label,
    color: "var(--ink)",
    points,
    ...look,
  });
  const spend =
    (f: (u: Spend) => Count): Pick =>
    (w) =>
      w.usd ? f(w.usd) : null;
  const posed = (w: UsageWeek) => since !== null && Date.parse(w.to) > since;
  const latest = (points: Point[]) => points.at(-1) ?? null;

  // Your decisions: the subagents' model, the floor you set, how much you delegate.
  const subOff = series(
    spend((u) => (u.subagent > 0 ? [u.subagentOffOpus, u.subagent] : null)),
    "all",
    false,
    (_, n) => n < SUB_MIN_USD,
  );
  const subNow = latest(subOff);
  const subVerdict =
    subNow && subNow.n >= SUB_MIN_USD ? verdictOf(subNow.value, SUB_OFF_OPUS) : null;
  const floor = series((w) => (w.floor ? [w.floor.raised, w.floor.of] : null), "pose", true);
  const delegation = series(
    spend((u) => [u.subagent, u.total]),
    "all",
    false,
  );
  const you: Lane = {
    key: "you",
    title: t("Your decisions"),
    who: t("you change these"),
    verdict: subVerdict,
    text:
      subVerdict === "ok"
        ? t(
            "Subagents run off Opus as much as before Log Pose or more; the rest has no baseline yet.",
          )
        : subVerdict === "warn"
          ? t("Subagents run on Opus more than the median week before Log Pose.")
          : subVerdict === "bad"
            ? t("Subagents run on Opus more than any week before Log Pose.")
            : t("Under {min} $ of subagent spend in the latest week: nothing to judge yet.", {
                min: SUB_MIN_USD,
              }),
    figures: [
      {
        key: "subOff",
        label: t("Subagent spend off Opus"),
        now: subNow,
        verdict: subVerdict,
        target: SUB_OFF_OPUS,
        lines: [line("subOff", t("off Opus"), subOff)],
        base: null,
        counts: false,
        sub: t(
          "green ≥ 50.2 % · amber ≥ 43.9 % · hollow = under {min} $ of subagent spend, no verdict",
          { min: SUB_MIN_USD },
        ),
      },
      {
        key: "floor",
        label: t("Turns your session floor raised"),
        now: latest(floor),
        verdict: null,
        target: null,
        lines: [line("floor", t("raised"), floor)],
        base: null,
        counts: true,
        sub: t("no baseline: the floor only exists with Log Pose"),
      },
      {
        key: "delegation",
        label: t("Delegation: subagent share of spend"),
        now: latest(delegation),
        verdict: null,
        target: null,
        lines: [line("delegation", t("subagents"), delegation)],
        base: null,
        counts: false,
        sub: t("no verdict: more delegation is not better by itself"),
      },
    ],
  };

  // Log Pose's rules: no before to compare with, so no verdict yet.
  const effortFit = series((w) => (w.judge ? fitCount(w.judge.effort) : null), "pose", true);
  const gaugeFit = series((w) => (w.judge ? fitCount(w.judge.gauge) : null), "pose", true);
  const followed = series((w) => (w.gauge ? [w.gauge.ok, w.gauge.turns] : null), "pose", true);
  const high = series((w) => (w.lead ? [w.lead.high, w.lead.calls] : null), "all", false);
  const xhigh = series((w) => (w.lead ? [w.lead.xhigh, w.lead.calls] : null), "all", false);
  const lastJudged = d.weeks.findLast((w) => w.judge)?.judge ?? null;
  const calibration: Lane = {
    key: "calibration",
    title: t("Log Pose calibration"),
    who: t("the mod's rules"),
    verdict: null,
    text: t("Nothing to compare before Log Pose; the judge gets a baseline at four judged weeks."),
    figures: [
      {
        key: "effortFit",
        label: t("Effort well set"),
        now: latest(effortFit),
        verdict: null,
        target: TARGETS.effortFit,
        lines: [line("effortFit", t("the judge agrees"), effortFit)],
        base: null,
        counts: true,
        sub: lastJudged
          ? t("judge's verdict · latest week: {judged} of {turns} turns judged", {
              judged: lastJudged.judged,
              turns: lastJudged.turns,
            })
          : t("judge's verdict · no week judged yet"),
      },
      {
        key: "gaugeFit",
        label: t("Gauge well set"),
        now: latest(gaugeFit),
        verdict: null,
        target: TARGETS.gaugeFit,
        lines: [line("gaugeFit", t("the judge agrees"), gaugeFit)],
        base: null,
        counts: true,
        sub: lastJudged
          ? t(
              "judge's verdict · latest week: set higher than the judge's in {over}, lower in {under}",
              { over: lastJudged.gauge.over, under: lastJudged.gauge.under },
            )
          : t("judge's verdict · no week judged yet"),
      },
      {
        key: "followed",
        label: t("Gauge followed"),
        now: latest(followed),
        verdict: null,
        target: TARGETS.gaugeFollowed,
        lines: [line("followed", t("followed"), followed)],
        base: null,
        counts: true,
        sub: t("turns that called the advisor as many times as the gauge asked"),
      },
      {
        key: "lead",
        label: t("Main agent at high or above"),
        now: latest(high),
        verdict: null,
        target: null,
        lines: [
          line("high", t("high or above"), high),
          line("xhigh", t("xhigh or above"), xhigh, {
            color: "var(--accent)",
            dash: "4 3",
            thin: true,
          }),
        ],
        base: null,
        counts: false,
        sub: `${t("share of calls · no band: calls cluster in turns")}${
          HIGH_DROP >= from && HIGH_DROP < to ? t(" · 10 Oct: high → medium, cause not found") : ""
        }`,
      },
    ],
  };

  // The advisor's share: Log Pose's gauge asks for it and you choose to call it.
  const advisor = series(
    spend((u) => [u.advisor, u.total]),
    "all",
    false,
  );
  const gauged = series(
    (w) => (w.usd && posed(w) ? [w.usd.advisorGauged, w.usd.total] : null),
    "pose",
    false,
  );
  const advNow = latest(advisor);
  const advVerdict = advNow ? verdictOf(advNow.value, TARGETS.advisorShare) : null;
  const gaugedNow = latest(gauged);
  const rest =
    advNow && gaugedNow && gaugedNow.week === advNow.week
      ? (advNow.k - gaugedNow.k) / advNow.n
      : null;
  const shared: Lane = {
    key: "advisor",
    title: t("Advisor spend"),
    who: t("shared: Log Pose's gauge and you"),
    verdict: advVerdict,
    text: [
      advVerdict === "ok"
        ? t("Within the range of the weeks before Log Pose.")
        : advVerdict === "warn"
          ? t("Above the median week before Log Pose, within the worst.")
          : advVerdict === "bad"
            ? t("Above every week before Log Pose.")
            : t("No priced spend in the latest week."),
      advVerdict && advVerdict !== "ok" && rest !== null
        ? verdictOf(rest, TARGETS.advisorShare) === "ok"
          ? t("Outside gauge turns it is {share}, in the old range: the rise is on gauge turns.", {
              share: pct(rest),
            })
          : t("Outside gauge turns it is {share}, also above the old range.", { share: pct(rest) })
        : "",
    ]
      .filter(Boolean)
      .join(" "),
    figures: [
      {
        key: "advisor",
        label: t("Advisor share of spend"),
        now: advNow,
        verdict: advVerdict,
        target: TARGETS.advisorShare,
        lines: [
          line("advisor", t("all advisor spend"), advisor),
          line("gauged", t("on gauge turns (Log Pose)"), gauged, {
            color: "var(--warn)",
            dash: "4 3",
            thin: true,
          }),
        ],
        base: null,
        counts: false,
        sub: t("green ≤ 9.2 % · amber ≤ 11.5 % · from the 4 weeks before Log Pose"),
      },
    ],
  };

  // Log Pose's skill suggestions against the hook's, on the hook's last four weeks.
  const b = d.baseline;
  const hitBase = b && b.suggested > 0 ? b.accepted / b.suggested : null;
  const missBase = b && b.loads > 0 ? b.missed / b.loads : null;
  const hook = { color: "var(--ink-2)" };
  const hitHook = series(
    (w) => (w.hook ? [w.hook.accepted, w.hook.suggested] : null),
    "hook",
    true,
  );
  const hitPose = series((w) => (w.mod ? [w.mod.accepted, w.mod.suggested] : null), "pose", true);
  const missHook = series((w) => (w.hook ? [w.hook.missed, w.hook.loads] : null), "hook", true);
  const missPose = series((w) => (w.mod ? [w.mod.missed, w.mod.loads] : null), "pose", true);
  const missRaw = series(
    (w) => (w.mod ? [w.mod.missed + w.mod.phaseMissed, w.mod.loads + w.mod.phaseLoads] : null),
    "pose",
    false,
  );
  const timeHook = series((w) => (w.hook ? [w.hook.delivered, w.hook.notes] : null), "hook", true);
  const timePose = series((w) => (w.mod ? [w.mod.delivered, w.mod.notes] : null), "pose", false);
  const hitTarget = withBase(TARGETS.accepted, hitBase, t("the hook's"));
  const missTarget = withBase(TARGETS.missed, missBase, t("the hook's"));
  const hitNow = latest(hitPose);
  const missNow = latest(missPose);
  const hitVerdict = hitNow ? verdictOf(hitNow.value, hitTarget, hitNow.n) : null;
  const missVerdict = missNow ? verdictOf(missNow.value, missTarget, missNow.n) : null;
  // The hit rate is the clean comparison; a miss rate off the hook's beyond noise still sinks it.
  const routerVerdict = missVerdict === "bad" ? "bad" : hitVerdict;
  const router: Lane = {
    key: "router",
    title: t("Skill routing: Log Pose against the hook"),
    who: t("Poneglyph's router"),
    verdict: routerVerdict,
    text:
      hitBase === null
        ? t("No hook weeks to compare with.")
        : t("Hit rate {hit}; missed skills {missed}.", {
            hit: NEAR.up[hitVerdict ?? "none"],
            missed: NEAR.down[missVerdict ?? "none"],
          }),
    figures: [
      {
        key: "hit",
        label: t("Hit rate"),
        now: hitNow,
        verdict: hitVerdict,
        target: hitTarget,
        lines: [line("pose", "Log Pose", hitPose), line("hook", t("hook"), hitHook, hook)],
        base:
          hitBase === null
            ? null
            : { value: hitBase, label: t("hook {base}", { base: pct(hitBase) }) },
        counts: true,
        sub: t("green when the band is above the hook's last four weeks"),
      },
      {
        key: "missed",
        label: t("Missed skills, without the two phase-hint skills"),
        now: missNow,
        verdict: missVerdict,
        target: missTarget,
        lines: [
          line("pose", "Log Pose", missPose),
          line("hook", t("hook"), missHook, hook),
          line("raw", t("with the phase-hint skills"), missRaw, {
            color: "var(--ink-2)",
            dash: "2 3",
            thin: true,
          }),
        ],
        base:
          missBase === null
            ? null
            : { value: missBase, label: t("hook {base}", { base: pct(missBase) }) },
        counts: true,
        sub: t("green when the band is under the hook's last four weeks"),
      },
      {
        key: "time",
        label: t("Notes on time"),
        now: latest(timePose),
        verdict: null,
        target: TARGETS.delivered,
        lines: [line("pose", "Log Pose", timePose), line("hook", t("hook"), timeHook, hook)],
        base: null,
        counts: true,
        sub: t("no verdict: Log Pose answers before the turn starts, so it is always on time"),
      },
    ],
  };

  return { ...axis, lanes: [you, calibration, shared, router] };
}

// The time axis of a run of quota weeks: its span, each week's start and middle, and the
// changes inside the span, numbered in date order.
export function axisOf(
  d: { weeks: { from: string; to: string }[]; marks: { at: string; label: string }[] },
  now: number,
): Omit<WeeksView, "lanes"> {
  const from = Date.parse(d.weeks[0]?.from ?? new Date(now).toISOString());
  const to = Date.parse(d.weeks.at(-1)?.to ?? new Date(now).toISOString());
  const marks = d.marks
    .map((m) => ({ at: Date.parse(m.at), label: m.label }))
    .filter((m) => m.at >= from && m.at < to)
    .map((m, i) => ({ n: i + 1, ...m }));
  return {
    from,
    to,
    weeks: d.weeks.map((w) => ({
      from: Date.parse(w.from),
      at: (Date.parse(w.from) + Date.parse(w.to)) / 2,
    })),
    marks,
  };
}
