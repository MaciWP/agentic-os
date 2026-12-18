import { t as tx } from "../../i18n.ts";
import { pct } from "./charts.tsx";

// What each controlled figure should be, so a figure reads as on target, to watch or off.
// Agreed with Oriol on 2026-10-16, Log Pose's turns and judge on 2026-10-22; shares are 0-1.
// On 2026-10-27 the figures with a before were set from it (weekly chart, R6), and those with
// none lost their goal until they have one.
// ponytail: constants in code, move to data/config.json when he wants to tune them himself.

type Better = "up" | "down";
export type Target =
  // On goal up to `ok`, to watch up to `warn`, off beyond.
  | { ok: number; warn: number; better: Better; text: string }
  // Against a rate measured before: on goal when the figure's 95 % band lies wholly on the
  // better side of `base`, off when wholly on the worse side, to watch while it holds it.
  | { base: number | null; better: Better; text: string }
  // No goal yet: `text` says why.
  | { text: string };
export type Verdict = "ok" | "warn" | "bad";

export const TARGETS = {
  // Router and Log Pose. Hits and misses are judged against the hook's last four weeks before
  // Log Pose (`withBase`); on time has no goal, since Log Pose holds the prompt until it
  // answers.
  accepted: { base: null, better: "up", text: tx("no goal: no hook weeks to compare") },
  missed: { base: null, better: "down", text: tx("no goal: no hook weeks to compare") },
  delivered: { text: tx("no goal: Log Pose is on time by design") },
  failed: { ok: 0.02, warn: 0.05, better: "down", text: "≤ 2 %" },
  overrides: { ok: 0.15, warn: 0.25, better: "down", text: "≤ 15 %" },
  gaugeFollowed: { text: tx("no goal yet: nothing before Log Pose") },
  // The weekly judge's verdicts: its median once it has judged four weeks.
  effortFit: { text: tx("no goal yet: needs four judged weeks") },
  gaugeFit: { text: tx("no goal yet: needs four judged weeks") },
  fixesRight: { ok: 0.9, warn: 0.8, better: "up", text: "≥ 90 %" },
  cacheBreaks: { ok: 0, warn: 1, better: "down", text: "0" },
  // Spend and health. The advisor's share: the median and the worst of the four quota weeks
  // before Log Pose (11 Sep – 9 Oct: 6.1, 7.2, 11.5, 11.2 %).
  advisorShare: { ok: 0.092, warn: 0.115, better: "down", text: "≤ 9.2 %" },
  hookFailures: { ok: 0, warn: 1, better: "down", text: "0" },
  coverage: { ok: 0.95, warn: 0.9, better: "up", text: "≥ 95 %" },
} satisfies Record<string, Target>;

// Subagent spend off Opus, judged only in weeks with SUB_MIN_USD of subagent spend: the median
// and the worst of the three weeks before Log Pose with that much (11 Sep, 25 Sep, 2 Oct:
// 100, 43.9, 50.2 %).
export const SUB_OFF_OPUS: Target = { ok: 0.502, warn: 0.439, better: "up", text: "≥ 50.2 %" };
export const SUB_MIN_USD = 10;

// Whether the target has a goal to judge by: a range, or a rate measured before.
export const hasGoal = (t: Target) => "ok" in t || ("base" in t && t.base !== null);

// A target against a measured rate, null when there is none to compare with.
export function withBase(t: Target, base: number | null, label: string): Target {
  if (!("base" in t) || base === null) return t;
  return {
    ...t,
    base,
    text:
      t.better === "up"
        ? tx("above {label} {base}", { label, base: pct(base) })
        : tx("below {label} {base}", { label, base: pct(base) }),
  };
}

// The 95 % Wilson interval of `k` in `n`, as shares: honest at small `n` and near 0 or 1.
export function wilson(k: number, n: number): [number, number] {
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

// The figure's verdict; null when the target has no goal or the figure no count to band.
// `n` is the count a share is out of, needed against a measured rate.
export function verdictOf(value: number, t: Target, n?: number): Verdict | null {
  if ("ok" in t) {
    if (t.better === "up") return value >= t.ok ? "ok" : value >= t.warn ? "warn" : "bad";
    return value <= t.ok ? "ok" : value <= t.warn ? "warn" : "bad";
  }
  if (!("base" in t) || t.base === null || !n) return null;
  const [low, high] = wilson(value * n, n);
  const above = low > t.base;
  const below = high < t.base;
  if (t.better === "up") return above ? "ok" : below ? "bad" : "warn";
  return below ? "ok" : above ? "bad" : "warn";
}
