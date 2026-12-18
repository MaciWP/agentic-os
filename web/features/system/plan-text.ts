import { clockTime } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import type { LimitWindow, Plans, PlanUsage, SystemSnapshot } from "./queries.ts";

// Past this a harness has not refreshed its subscription's use in a while.
export const PLAN_STALE_MS = 15 * 60_000;

export type Usage = { cpu: number; rssKb: number };
export type Agent = keyof Plans;

export const AGENTS: { id: Agent; name: string }[] = [
  { id: "claude", name: "Claude" },
  { id: "codex", name: "Codex" },
  { id: "grok", name: "Grok" },
  { id: "agy", name: "Antigravity" },
];

// A server older than this page (dist refreshed, server not restarted) sends no plan for a
// harness added since: it reads as no source, like one not installed, instead of a crash.
export const planOf = (s: SystemSnapshot, id: Agent): PlanUsage =>
  s.plans[id] ?? { error: "no_source" };

// A missing reading that is not a fault: Grok never has one, agy has none until it is
// installed and signed in, and any harness's first answer may still be coming after the server
// starts. Shown muted, not as a warning that never clears.
export const quietPlan = (id: Agent, plan: PlanUsage) =>
  id === "grok" ||
  ("error" in plan && (plan.error === "reading" || (id === "agy" && plan.error === "no_source")));

export const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n)} %`);
const dayTime = new Intl.DateTimeFormat(LOCALE, {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});
// A limit window by its length, as the harness reports it: Claude's 5 h and week, Codex's own.
export function windowName(minutes: number): string {
  if (minutes === 300) return tx("Session (5 h)");
  if (minutes === 10_080) return tx("Week");
  if (minutes % 1440 === 0) return `${minutes / 1440} d`;
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  return `${minutes} min`;
}

// A reading taken before its window renewed says nothing about the new window: no number.
export const renewed = (iso: string | null, now: number) => iso !== null && now >= Date.parse(iso);
export const planStale = (plan: PlanUsage, now: number) =>
  !("error" in plan) && now - Date.parse(plan.updatedAt) > PLAN_STALE_MS;

// One subscription as the bar and the dialog show it: a harness's plan, or one of agy's groups of
// models (each with its own 5 h and week). `key` is the card's id, what a bar button focuses.
export type Sub = {
  key: string;
  agent: Agent;
  name: string;
  group: string | null;
  plan: PlanUsage;
};

// agy names its groups "Gemini Models", "Claude and GPT models": the bar keeps the first part.
export const groupShort = (group: string) => group.replace(/\s+models?$/i, "");

export function subscriptions(s: SystemSnapshot): Sub[] {
  return AGENTS.flatMap(({ id, name }): Sub[] => {
    const plan = planOf(s, id);
    const groups =
      "windows" in plan
        ? [...new Set(plan.windows.flatMap((w) => (w.group ? [w.group] : [])))]
        : [];
    if (groups.length === 0) return [{ key: id, agent: id, name, group: null, plan }];
    return groups.map((group) => ({
      key: `${id}/${group}`,
      agent: id,
      name: groupShort(group),
      group,
      plan: {
        ...plan,
        windows: "windows" in plan ? plan.windows.filter((w) => w.group === group) : [],
      },
    }));
  });
}

// How full a window is, as colour plus a word: `full` at 100 %; `off` when the harness says it
// does not apply; `renewed` when it renewed after the reading; `unknown` with no percent.
export type Level = "ok" | "warn" | "bad" | "full" | "off" | "renewed" | "unknown";
export function levelOf(w: LimitWindow, now: number): Level {
  if (w.off) return "off";
  if (renewed(w.resetAt, now)) return "renewed";
  if (w.percent === null) return "unknown";
  if (w.percent >= 100) return "full";
  if (w.percent >= 90) return "bad";
  if (w.percent >= 70) return "warn";
  return "ok";
}

export const LEVEL_FILL: Record<Level, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  bad: "bg-bad",
  full: "bg-bad",
  off: "bg-line",
  renewed: "bg-line",
  unknown: "bg-line",
};
export const LEVEL_TEXT: Record<Level, string> = {
  ok: "text-ink",
  warn: "text-warn",
  bad: "text-bad",
  full: "text-bad",
  off: "text-ink-2",
  renewed: "text-ink-2",
  unknown: "text-ink-2",
};

// The window's figure: its percent, or the word for a window with none.
export function levelText(w: LimitWindow, now: number): string {
  const level = levelOf(w, now);
  if (level === "off") return tx("does not apply");
  if (level === "renewed") return tx("renewed");
  if (level === "full") return tx("used up");
  return pct(w.percent);
}

// Today's resets by the clock, later ones by the day.
export const whenText = (iso: string, now: number) =>
  new Date(iso).toDateString() === new Date(now).toDateString()
    ? clockTime(iso)
    : dayTime.format(new Date(iso));

// "12 %/h · full at 17:20", or that it renews first; null with no pace measured yet.
export function paceText(w: LimitWindow, now: number): string | null {
  const p = w.pace;
  if (!p || levelOf(w, now) === "full" || levelOf(w, now) === "renewed") return null;
  if (p.perHour <= 0) return tx("not growing in the last hour");
  const rate = tx("{n} %/h", { n: p.perHour.toLocaleString(LOCALE) });
  return p.fullAt
    ? tx("{rate} · used up at {time}", { rate, time: whenText(p.fullAt, now) })
    : tx("{rate} · renews before it runs out", { rate });
}
