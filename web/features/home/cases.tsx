import { RefreshCwIcon } from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { t as tx } from "../../i18n.ts";
import { cn } from "../../lib/utils.ts";
import { errorText, InlineError } from "../../ui.tsx";
import { duration } from "../monitor/queries.ts";
import type { InboxData } from "./data.ts";
import { type InboxItem, interrupts, type NeedItem } from "./inbox.ts";
import { ago, type Shown, SOURCE_WORD, show, TONE_DOT, TONE_TEXT } from "./parts.tsx";

// Home's items in one shape, a case: where it stands, how it shows, how long it has waited,
// and the sources that could not be read. Every view of Home draws these.

// Where a case stands, from what interrupts most to what has not started.
export type Level = "failed" | "asks" | "review" | "idle" | "running" | "todo";

export type Case = {
  id: string;
  item: InboxItem;
  level: Level;
  s: Shown;
  // How long it has waited in this state, from the time its source keeps fresh.
  waitMs: number | null;
  // The error a failed terminal left, when it left one.
  error: string | null;
};

const caseOf = (item: InboxItem | NeedItem, level: Level, now: number): Case => {
  const s = show(item);
  const at = s.when ? Date.parse(s.when) : Number.NaN;
  return {
    id: `${item.kind}:${item.id}`,
    item,
    level,
    s,
    waitMs: Number.isNaN(at) ? null : Math.max(0, now - at),
    error: item.kind === "agent" ? item.t.error : null,
  };
};

export function casesOf(data: InboxData): Case[] {
  const { needs, running, todo } = data.inbox;
  return [
    ...needs.map((i) => caseOf(i, i.urgency, data.now)),
    ...running.map((i) => caseOf(i, "running", data.now)),
    ...todo.map((i) => caseOf(i, "todo", data.now)),
  ];
}

// The one headline count every direction shows: questions, failures, review requests.
export const interruptCount = (data: InboxData) => data.inbox.needs.filter(interrupts).length;

// "12 min", "2 h 5 min": the wait as a duration, never "ago…", so a column of waits compares.
export const waitText = (c: Case) => (c.waitMs === null ? "—" : duration(c.waitMs));

// The word for what the user does next, by what the case is.
export function verb(c: Case): string {
  if (c.item.kind === "pr") return c.item.pr.kind === "review" ? tx("Review") : tx("Open");
  switch (c.level) {
    case "failed":
      return tx("See error");
    case "asks":
      return tx("Reply");
    case "idle":
      return tx("Resume");
    case "todo":
      return tx("Start");
    default:
      return tx("See");
  }
}

// Every source that did not come back whole, said once above the cases: a failed fetch is an
// error with its retry, never an empty list.
export function SourceProblems({ data, className }: { data: InboxData; className?: string }) {
  const codexBlind = data.coverage.needs.codexBlind;
  const shown = data.sources.filter((s) => s.state !== "ok");
  if (shown.length === 0 && !codexBlind) return null;
  return (
    <div className={className}>
      <div className="flex flex-col gap-2">
        {shown.map((s) =>
          s.state === "error" ? (
            <Alert key={s.id} variant="destructive">
              <AlertTitle>{tx("Could not read {what}", { what: SOURCE_WORD[s.id] })}</AlertTitle>
              <AlertDescription>{errorText(s.error)}</AlertDescription>
              <AlertAction>
                <Button size="sm" variant="outline" onClick={s.retry}>
                  <RefreshCwIcon data-icon="inline-start" />
                  {tx("Retry")}
                </Button>
              </AlertAction>
            </Alert>
          ) : s.state === "partial" ? (
            <Alert key={s.id}>
              <AlertTitle>{tx("{label} arrived incomplete", { label: s.label })}</AlertTitle>
              <AlertDescription>{s.problems.join(" · ")}</AlertDescription>
            </Alert>
          ) : s.state === "off" ? (
            <Alert key={s.id}>
              <AlertTitle>
                {tx("{label} is turned off in this profile", { label: s.label })}
              </AlertTitle>
            </Alert>
          ) : (
            <Alert key={s.id}>
              <AlertTitle>{tx("Loading {what}…", { what: SOURCE_WORD[s.id] })}</AlertTitle>
            </Alert>
          ),
        )}
        {codexBlind && (
          <Alert>
            <AlertTitle>{tx("Codex does not warn when it asks permission")}</AlertTitle>
            <AlertDescription>
              {tx("If a Codex has been running for a while, check it in the Deck.")}
            </AlertDescription>
          </Alert>
        )}
      </div>
    </div>
  );
}

// The same problems in one line, in Home's left column under "Today": each says what failed in words,
// a failed read keeps its Retry.
export function SourceLine({ data }: { data: InboxData }) {
  const shown = data.sources.filter((s) => s.state !== "ok");
  if (shown.length === 0 && !data.coverage.needs.codexBlind) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs text-ink-2">
      {shown.map((s) =>
        s.state === "error" ? (
          <InlineError key={s.id} as="span" className="flex items-center gap-1">
            <span title={errorText(s.error)}>
              {tx("Could not read {what}", { what: SOURCE_WORD[s.id] })}
            </span>
            <button type="button" className="btn-ghost text-xs text-ink" onClick={s.retry}>
              {tx("Retry")}
            </button>
          </InlineError>
        ) : (
          <span key={s.id} className={s.state === "partial" ? "text-warn" : undefined}>
            {s.state === "partial"
              ? tx("{label} arrived incomplete: {problems}", {
                  label: s.label,
                  problems: s.problems.join(" · "),
                })
              : s.state === "off"
                ? tx("{label} is turned off", { label: s.label })
                : tx("Loading {what}…", { what: SOURCE_WORD[s.id] })}
          </span>
        ),
      )}
      {data.coverage.needs.codexBlind && (
        <span>{tx("Codex does not warn when it asks permission: check it in the Deck")}</span>
      )}
    </p>
  );
}

// The state in its source's own word with the colour that goes with it. A Jira status keeps
// Jira's colour; everything else takes the tone of its level.
export function State({ c, className }: { c: Case; className?: string }) {
  const { s } = c;
  const jira = s.stateColor ? { color: s.stateColor } : undefined;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium",
        !jira && TONE_TEXT[s.tone],
        className,
      )}
      style={jira}
    >
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", !jira && TONE_DOT[s.tone])}
        style={jira && { background: s.stateColor }}
      />
      {s.state}
    </span>
  );
}

// How long the case has been where it is, in the word that fits it: a wait for what waits on
// the user, a run time for what works, a last change for tickets and PRs.
export function ageText(c: Case, now: number): string {
  const { item } = c;
  if (item.kind === "agent" && c.level === "running")
    return tx("running {time}", { time: duration(now - Date.parse(item.t.startedAt)) });
  if (item.kind === "agent" || item.kind === "outside")
    return c.waitMs === null ? "—" : tx("waiting {time}", { time: waitText(c) });
  return ago(c.s.when, now);
}
