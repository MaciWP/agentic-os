import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { OutsideAgent } from "../../../server/features/monitor/monitor.ts";
import { relativeTime } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { SkeletonRows } from "../../ui.tsx";
import { deckSearch, ownerOf, readDecks } from "../terminals/decks.ts";
import { MAX_TILES } from "../terminals/grid-state.ts";
import { shortPath, type WaitKind } from "../terminals/panel.tsx";
import { HARNESS_LABEL, nodeKey, type TerminalInfo } from "../terminals/queries.ts";
import {
  type AgentsSnapshot,
  type AppAgent,
  type Bucket,
  type boardState,
  cpuText,
  duration,
  memText,
} from "./queries.ts";

// What both views of Agents share: a terminal as a row, its activity strip, its facts and its
// four actions, and the notes under the lists.

export type Row = {
  t: TerminalInfo;
  a: AppAgent | undefined;
  state: ReturnType<typeof boardState>;
  // Why it waits, read only while it does.
  kind: WaitKind;
  place: { node: string; label: string } | undefined;
  where: string;
};

// What the page hands to either view: the rows already filtered and sorted, the sessions outside
// the app, the calls per agent, and what an action does.
export type AgentsView = {
  rows: Row[];
  outside: OutsideAgent[];
  snapshot: { pending: boolean; data: AgentsSnapshot | undefined };
  calls: (key: string) => number[] | undefined;
  now: number;
  grid: string[];
  act: (r: Row, action: "stop" | "remove") => void;
};

export const placeText = (r: Row) => r.place?.label ?? shortPath(r.t.cwd);

// Each state's colour as a fill: the bar of a lane.
export const BUCKET_FILL: Record<Bucket, string> = {
  working: "bg-ok",
  waiting: "bg-warn",
  idle: "bg-ink-2",
  failed: "bg-bad",
  unknown: "bg-ink-2",
  ended: "bg-ink-2",
};

// One terminal, as the rows of either view need it: TerminalInfo and the agent from the poll.
type Run = { t: TerminalInfo; a?: AppAgent | undefined };

export const usageText = (cpu: number | null, rssKb: number | null) =>
  cpu === null || rssKb === null ? null : `${cpuText(cpu)} · ${memText(rssKb)}`;

// How long the terminal has run (or ran).
export function runFact(r: Run, now: number): string | null {
  const end = r.t.endedAt ? Date.parse(r.t.endedAt) : r.t.state === "running" ? now : null;
  return end === null
    ? null
    : r.t.endedAt
      ? tx("ran {time}", { time: duration(end - Date.parse(r.t.startedAt)) })
      : tx("running {time}", { time: duration(end - Date.parse(r.t.startedAt)) });
}

export function timeFacts(r: Run, now: number): string[] {
  const last = r.a?.lastOutputAt ?? r.t.lastOutputAt;
  const run = runFact(r, now);
  return [
    ...(last ? [tx("last output {when}", { when: relativeTime(last, now) })] : []),
    ...(run ? [run] : []),
  ];
}

// What it costs, then how long it ran. A running terminal the snapshot has not reached yet says
// so with a dash, never with a zero.
export function costFacts(r: Run, now: number): string[] {
  const use = usageText(r.a?.cpu ?? null, r.a?.rssKb ?? null);
  const run = runFact(r, now);
  return [...(use ? [use] : r.t.state === "running" && !r.a ? ["—"] : []), ...(run ? [run] : [])];
}

export type Span = { start: number; end: number; last: number | null };

// When a terminal ran and last wrote, in ms; `last` is null when it never wrote.
export function spanOf(r: Run, now: number): Span {
  const start = Date.parse(r.t.startedAt);
  const end = r.t.endedAt ? Date.parse(r.t.endedAt) : now;
  const lastRaw = r.a?.lastOutputAt ?? r.t.lastOutputAt;
  return { start, end, last: lastRaw ? Math.min(Date.parse(lastRaw), end) : null };
}

const STRIP_MS = 2 * 3_600_000;
// A wait this long since the last output shows in the warning colour.
export const QUIET_MS = 10 * 60_000;

// The last two hours of one agent. With a count of model calls, a bar per five minutes in the
// harness's colour; without one (a shell, an env, or no count from the server), the span it
// ran, solid up to its last output and pale after. A long silence while it waits for the user
// shows in the warning colour.
export function ActivityStrip({
  calls,
  harness,
  span,
  now,
  waiting,
  compact,
  variant = "default",
  state,
}: {
  calls: number[] | undefined;
  harness: string;
  span: Span;
  now: number;
  waiting?: boolean;
  compact?: boolean;
  variant?: "default" | "performance";
  state?: Bucket;
}) {
  const from = now - STRIP_MS;
  const pos = (ms: number) => (Math.min(Math.max(ms, from), now) - from) / STRIP_MS;
  const max = Math.max(1, ...(calls ?? []));
  const total = (calls ?? []).reduce((n, c) => n + c, 0);
  const last = span.last ?? span.start;
  const color = `var(--h-${harness}, var(--ink-2))`;
  const barAccent =
    state === "working"
      ? "var(--ok)"
      : state === "waiting"
        ? "var(--warn)"
        : state === "failed"
          ? "var(--bad)"
          : color;
  const solid =
    ((pos(last) - pos(span.start)) / Math.max(0.001, pos(span.end) - pos(span.start))) * 100;
  const footer = (
    <span className="flex justify-between gap-2 text-2xs whitespace-nowrap text-ink-2 tabular-nums">
      <span>{calls ? tx("{n} calls · 2 h", { n: total }) : tx("last 2 h")}</span>
      <span className={cn(waiting && span.last !== null && now - last > QUIET_MS && "text-warn")}>
        {span.last === null
          ? tx("no output")
          : tx("last output {when}", { when: relativeTime(new Date(last).toISOString(), now) })}
      </span>
    </span>
  );
  if (variant === "performance") {
    const startPct = pos(span.start) * 100;
    const widthPct = Math.max(4, (pos(span.end) - pos(span.start)) * 100);
    return (
      <span className="flex flex-col gap-1">
        <span
          aria-hidden
          className="relative flex h-[22px] items-stretch overflow-hidden rounded-md border border-white/[0.08] bg-black/40"
        >
          {/* The agent's span in the last two hours, solid up to its last output. */}
          <span
            className="absolute inset-y-[3px] rounded-[4px]"
            style={{
              left: `${startPct}%`,
              width: `${Math.min(100 - startPct, widthPct)}%`,
              background: `linear-gradient(90deg, color-mix(in oklab, ${barAccent} 45%, transparent) 0%, color-mix(in oklab, ${barAccent} 85%, transparent) ${Math.round(solid)}%, color-mix(in oklab, ${barAccent} 22%, transparent) ${Math.round(solid)}%)`,
              boxShadow: `inset 0 1px 0 rgb(255 255 255 / 0.2)`,
            }}
          />
          {calls && (
            <span className="relative z-[1] flex w-full items-end gap-[2px] px-1 py-[3px]">
              {calls.map((c, i) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: fixed five-minute slots
                  key={i}
                  className="flex min-w-0 flex-1 flex-col items-center justify-end"
                >
                  {c > 0 && (
                    <span
                      className="w-full rounded-[2px]"
                      style={{
                        height: `${Math.max(25, (c / max) * 100)}%`,
                        background: `color-mix(in oklab, ${barAccent} 92%, white)`,
                        boxShadow:
                          c >= max * 0.65
                            ? `0 0 8px color-mix(in oklab, ${barAccent} 65%, transparent)`
                            : undefined,
                      }}
                    />
                  )}
                </span>
              ))}
            </span>
          )}
        </span>
        {footer}
      </span>
    );
  }
  return (
    <span className="flex flex-col gap-1">
      <span
        aria-hidden
        className={cn(
          "relative flex items-end gap-px border-b border-line",
          compact ? "h-4" : "h-7",
        )}
      >
        {calls ? (
          calls.map((c, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed five-minute slots
              key={i}
              className="min-w-0 flex-1 rounded-t-[1px]"
              style={{ height: c ? `${Math.max(12, (c / max) * 100)}%` : 0, background: color }}
            />
          ))
        ) : (
          <span
            className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full"
            style={{
              left: `${pos(span.start) * 100}%`,
              width: `${(pos(span.end) - pos(span.start)) * 100}%`,
              background: `linear-gradient(to right, ${color} ${solid}%, color-mix(in oklab, ${color} 25%, transparent) 0)`,
            }}
          />
        )}
      </span>
      {!compact && footer}
    </span>
  );
}

// See it in the Deck, bring it to the grid, stop it, or take an ended one off the list. `fold`
// puts Stop in a "More" menu, so a row's quick actions are the ones that cannot hurt.
export function AgentActions({
  r,
  grid,
  onAction,
  fold,
}: {
  r: Row;
  grid: string[];
  onAction: (action: "stop" | "remove") => void;
  fold?: boolean;
}) {
  // Stop always confirms through the page's dialog before it runs.
  const stop = () => onAction("stop");
  const navigate = useNavigate();
  const full = grid.length >= MAX_TILES && !grid.includes(r.t.id) && !ownerOf(readDecks(), r.t.id);
  return (
    <span className="flex shrink-0 gap-0.5">
      <Link
        to="/terminals"
        search={deckSearch({ node: r.place?.node ?? nodeKey(r.t), t: r.t.id })}
        className="btn-ghost"
        aria-label={tx("View {where}", { where: r.where })}
      >
        {tx("View", { ctx: "open" })}
      </Link>
      <button
        type="button"
        className="btn-ghost"
        disabled={full}
        title={full ? tx("The grid already has {max} terminals", { max: MAX_TILES }) : undefined}
        aria-label={tx("Bring to the grid {where}", { where: r.where })}
        onClick={() => void navigate({ to: "/terminals", search: deckSearch({ t: r.t.id }) })}
      >
        {tx("Grid")}
      </button>
      {r.t.state === "running" && fold ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="btn-ghost"
              aria-label={tx("More actions for {where}", { where: r.where })}
              title={tx("More actions")}
            >
              <Icon name="more" size={16} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              variant="destructive"
              aria-label={tx("Stop {where}", { where: r.where })}
              onSelect={stop}
            >
              {tx("Stop")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : r.t.state === "running" ? (
        <button
          type="button"
          className="btn-ghost"
          aria-label={tx("Stop {where}", { where: r.where })}
          onClick={stop}
        >
          {tx("Stop")}
        </button>
      ) : (
        <button
          type="button"
          className="btn-ghost"
          aria-label={tx("Remove {where}", { where: r.where })}
          onClick={() => onAction("remove")}
        >
          {tx("Remove")}
        </button>
      )}
    </span>
  );
}

export const STATE_NOTE = tx(
  "Claude reports its own state; the others are judged by what they write. Grok redraws constantly, so it has no data, and a command that writes nothing (like sleep) shows as idle. Waiting on you means it asks, or its turn ended and nobody looked yet. CPU and memory add up the process and its children.",
);

export function outsideNote(missing: AgentsSnapshot["missing"]): string {
  const names = missing.map((h) => HARNESS_LABEL[h]).join(", ");
  return `${tx("View only. Codex does not keep its process, so it shows no usage.")}${names ? tx(" No data for {names}.", { names }) : ""}`;
}

// The sessions outside the app, read-only, or why there are none.
export function OutsideState({
  v,
  children,
}: {
  v: AgentsView;
  children: (list: OutsideAgent[]) => ReactNode;
}) {
  if (v.snapshot.pending) return <SkeletonRows count={2} />;
  if (!v.snapshot.data)
    return <p className="text-xs text-ink-2">{tx("No data for the sessions outside.")}</p>;
  if (v.outside.length === 0)
    return (
      <p className="text-xs text-ink-2">
        {tx("No Claude Code, Codex or Grok session open outside the app.")}
      </p>
    );
  return <>{children(v.outside)}</>;
}

// Above this many outside sessions a view shows the first ones and says how many remain.
export const OUTSIDE_FIRST = 40;
