import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { JiraBrief } from "../../../server/features/usage/briefs.ts";
import type { JudgeRun } from "../../../server/features/usage/judge.ts";
import type {
  HookLine,
  TicketUsage,
  UsageLine,
  UsagePeriod,
  UsageReport,
  UsageSession,
} from "../../../server/features/usage/types.ts";
import { dayOf, daysBefore } from "../../../shared/days.ts";
import { ISSUE_KEY } from "../../../shared/envs.ts";
import { GOAL_KEY } from "../../../shared/objectives.ts";
import { PoneglyphWeeks } from "../../../shared/usage-poneglyph.ts";
import { UsageWeeks } from "../../../shared/usage-weeks.ts";
import { api, mutate, unwrap } from "../../api.ts";
import { t as tx } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { pollEvery } from "../../poll.ts";
import type { ColorBy, Filters, Scope, Unit } from "./period-view.ts";

export type { HookLine, JiraBrief, TicketUsage, UsageLine, UsagePeriod, UsageReport, UsageSession };
export { dayOf, daysBefore };

// The period the whole page reads: a quota week or a calendar month, `offset` back from the
// current one. `ticket`: the one open in the detail, "none" for the work with no ticket; none
// for every ticket at once. `tab`: the open topic; none for its default (`tabOf`). The filters
// of the page bar ride along: `scope`, the harnesses left out (`hide`, comma-separated), the
// unit and what colours the chart. Each one is left out at its default, so a link stays short.
export const USAGE_TABS = [
  "general",
  "spend",
  "models",
  "logpose",
  "router",
  "poneglyph",
  "health",
  "inventory",
] as const;
export type UsageTab = (typeof USAGE_TABS)[number];
export type UsageSearch = {
  kind?: UsagePeriod["kind"];
  offset?: number;
  ticket?: string;
  tab?: UsageTab;
  scope?: Exclude<Scope, "all">;
  hide?: string;
  unit?: Exclude<Unit, "money">;
  color?: Exclude<ColorBy, "origin">;
};
export type PeriodPick = { kind: UsagePeriod["kind"]; offset: number };
export const periodOf = (search: UsageSearch): PeriodPick => ({
  kind: search.kind ?? "week",
  offset: search.offset ?? 0,
});

// A link to a ticket opens on the tab that shows it; any other on General.
export const tabOf = (search: UsageSearch): UsageTab =>
  search.tab ?? (search.ticket ? "spend" : "general");

// The bar's filters as the period view reads them; the series picked in the chart is General's.
export const filtersOf = (search: UsageSearch): Omit<Filters, "focus"> => ({
  scope: search.scope ?? "all",
  hidden: new Set(search.hide ? search.hide.split(",") : []),
  colorBy: search.color ?? "origin",
  unit: search.unit ?? "money",
});

// What a part of the page cannot cut by the bar's filters, said in one line so it never looks
// filtered: the report behind the tabs other than General holds no ticket or harness split,
// and shows its amounts in its own unit. `shown` is that unit, or null with no amounts.
export function notSplitBy(f: Omit<Filters, "focus">, shown: Unit | null): string | null {
  const cuts = [f.scope !== "all" && "ticket", f.hidden.size > 0 && "harness"].filter(Boolean);
  const unit = shown !== null && f.unit !== shown ? (shown === "money" ? "US$" : "tokens") : null;
  if (cuts.length > 0) {
    const by = cuts.join(tx(" or "));
    return unit
      ? tx("Not split by {by}; amounts in {unit}.", { by, unit })
      : tx("Not split by {by}.", { by });
  }
  return unit ? tx("Amounts in {unit} only.", { unit }) : null;
}

const SCOPES = ["ticket", "none"] as const;
const COLORS = ["project", "model", "harness"] as const;
const HARNESS_ID = /^[a-z][a-z0-9-]{0,31}$/;
const word = (v: unknown) => (typeof v === "string" && v ? v : undefined);

// The search string as the page reads it: anything unknown or at its default is dropped, so
// a hand-edited or old link opens clean. The route and every move on the page go through it.
export function usageSearchOf(search: Record<string, unknown>): UsageSearch {
  const offset = Number(search.offset);
  const ticket = word(search.ticket);
  const picked =
    ticket && (ticket === "none" || ISSUE_KEY.test(ticket) || GOAL_KEY.test(ticket))
      ? ticket
      : undefined;
  const tab = USAGE_TABS.find((t) => t === search.tab);
  const hide = [...new Set((word(search.hide) ?? "").split(","))]
    .filter((h) => HARNESS_ID.test(h))
    .sort()
    .slice(0, 8)
    .join(",");
  const scope = SCOPES.find((s) => s === search.scope);
  const color = COLORS.find((c) => c === search.color);
  return {
    ...(search.kind === "month" && { kind: "month" as const }),
    ...(Number.isInteger(offset) && offset > 0 && offset <= 120 && { offset }),
    ...(picked && { ticket: picked }),
    ...(tab && tab !== tabOf({ ticket: picked }) && { tab }),
    ...(scope && { scope }),
    ...(hide && { hide }),
    ...(search.unit === "tokens" && { unit: "tokens" as const }),
    ...(color && { color }),
  };
}

// The server reads new transcript lines before answering when its last read is a minute old.
export const USAGE_POLL_MS = 60_000;
// While the effort judge runs, its count moves every call or so.
export const JUDGE_POLL_MS = 10_000;

// The period's report, read while the page is open; the poll pauses while the tab is hidden.
// The one shown stays while the next loads.
export const useUsage = ({ kind, offset }: PeriodPick) =>
  useQuery({
    queryKey: ["usage", kind, offset],
    queryFn: async () =>
      unwrap(await api.api.usage.$get({ query: { kind, offset: String(offset) } })),
    refetchInterval: (q) => (q.state.data?.logPose?.judge.running ? JUDGE_POLL_MS : USAGE_POLL_MS),
    placeholderData: (before) => before,
  });

// The whole history, for the story of one ticket: its life does not fit in one week.
export const useUsageHistory = (enabled: boolean) =>
  useQuery({
    queryKey: ["usage", "all", dayOf(new Date())],
    enabled,
    queryFn: async () => unwrap(await api.api.usage.$get({ query: { to: dayOf(new Date()) } })),
    refetchInterval: pollEvery(USAGE_POLL_MS),
  });

// A quota week or a calendar month, `offset` periods back; the one shown stays while the next
// loads, so moving through periods never blanks the chart.
export const usePeriod = (kind: UsagePeriod["kind"], offset: number) =>
  useQuery({
    queryKey: ["usage-period", kind, offset],
    queryFn: async () =>
      unwrap(await api.api.usage.period.$get({ query: { kind, offset: String(offset) } })),
    refetchInterval: pollEvery(USAGE_POLL_MS),
    placeholderData: (before) => before,
  });

// The last quota weeks side by side, for the chart at the foot of General. Weeks move slowly
// and the server reads every one (about a second), so it polls every ten minutes; a judge pass
// refreshes it with the rest of "usage".
export const WEEKS_POLL_MS = 10 * 60_000;
export const useUsageWeeks = () =>
  useQuery({
    queryKey: ["usage", "weeks"],
    queryFn: async () => UsageWeeks.parse(await unwrap(await api.api.usage.weeks.$get())),
    refetchInterval: pollEvery(WEEKS_POLL_MS),
    staleTime: WEEKS_POLL_MS,
  });

// What Poneglyph costs and changes over the same weeks, for its tab: polled like the weeks.
export const usePoneglyphWeeks = () =>
  useQuery({
    queryKey: ["usage", "poneglyph"],
    queryFn: async () => PoneglyphWeeks.parse(await unwrap(await api.api.usage.poneglyph.$get())),
    refetchInterval: pollEvery(WEEKS_POLL_MS),
    staleTime: WEEKS_POLL_MS,
  });

// A pass of the effort judge over a span: it runs on in the server, and the page's poll reads
// it.
export function useJudge() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (span: { from: string; to: string }) =>
      mutate<{ run: JudgeRun }>("/api/usage/effort-judge", "POST", span),
    onSettled: () => client.invalidateQueries({ queryKey: ["usage"] }),
  });
}

// The Jira title and status of each key; the server keeps them ten minutes.
export const useJiraBriefs = (keys: string[]) =>
  useQuery({
    queryKey: ["usage-jira", keys],
    enabled: keys.length > 0,
    queryFn: async () => unwrap(await api.api.usage.jira.$get({ query: { keys: keys.join(",") } })),
    staleTime: 5 * 60_000,
  });

const USD = new Intl.NumberFormat(LOCALE, { style: "currency", currency: "USD" });
const ONE = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });

export const money = (cost: number | null) => (cost === null ? "—" : USD.format(cost));

// 950 · 12.3 k · 1,585.2 M: millions keep growing, so a billion still reads as millions.
export function tokenText(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${ONE.format(n / 1e3)} k`;
  return `${ONE.format(n / 1e6)} M`;
}

export const totalTokens = (l: UsageLine) =>
  l.tokens.input + l.tokens.cacheRead + l.tokens.cacheWrite + l.tokens.output;

export const tokenTitle = (l: UsageLine) =>
  tx("input {input} · cache read {cacheRead} · cache write {cacheWrite} · output {output}", {
    input: tokenText(l.tokens.input),
    cacheRead: tokenText(l.tokens.cacheRead),
    cacheWrite: tokenText(l.tokens.cacheWrite),
    output: tokenText(l.tokens.output),
  });
