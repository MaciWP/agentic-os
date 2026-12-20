import { Link, useNavigate } from "@tanstack/react-router";
import type { Pr } from "../../../server/features/github/prs.ts";
import { relativeTime } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { cn } from "../../lib/utils.ts";
import { LOCALE } from "../../locale.ts";
import { errorText, GroupHead, InlineError } from "../../ui.tsx";
import { type Kickoff, kickoffText, useKickoffStart } from "../kickoff/kickoff.tsx";
import { ageWords, type ColumnAge } from "./age.ts";
import { groupByStatus, type TicketRow } from "./groups.ts";
import { JiraStatus, StatusIcon, TypeIcon } from "./icons.tsx";
import { Estimate } from "./list.tsx";
import { Avatar } from "./people.tsx";

// Whose tickets the board shows: the user's own (no `w`), the whole team's, one person's
// (their Jira accountId), or nobody's. `b` is the Jira board, the first configured one when
// absent.
export type Who = undefined | "all" | "none" | (string & {});
export type TicketsSearch = { w?: string; b?: string };

// A board column as data/config.json copies it from Jira: its name and the status ids it holds.
export type Column = { name: string; statuses: string[] };

export const shownBy = (who: Who, t: TicketRow) =>
  who === "all" ? true : who === "none" ? !t.assignee : t.assignee?.accountId === who;

// What the board needs to say about a ticket beside the ticket itself.
export type BoardFacts = {
  isMine: (t: TicketRow) => boolean;
  prsOf: (key: string) => Pr[];
  envOf: (key: string) => string | null;
  // The ticket's last "Start ticket" or "Review ticket", while it runs or after it failed.
  kickoffOf?: (key: string) => Kickoff | undefined;
  // Since when it sits in its column, once read; a failed read is said in the age map.
  ageOf?: (key: string) => ColumnAge | undefined;
  // Whether its row offers "Start": the user's or nobody's ticket, with envs configured.
  canStart?: (t: TicketRow) => boolean;
  now?: number;
};

// The board's tickets as the filter sees it: loaded, still loading, or not there (off, or
// failed: the page says why below, with its retry).
export type TeamRead =
  | { state: "ok"; tickets: TicketRow[]; isMine: (t: TicketRow) => boolean }
  | { state: "loading" }
  | { state: "off" };

// Goes to the board view, or to the open ticket, with this search.
function useGo(ticketKey: string | undefined) {
  const navigate = useNavigate();
  return (search: TicketsSearch) =>
    ticketKey
      ? void navigate({ to: "/tickets/$key", params: { key: ticketKey }, search })
      : void navigate({ to: "/tickets", search });
}

// One filter: pressed while it holds, its count beside it, one click to switch.
function Chip({
  pressed,
  onClick,
  label,
  count,
  name,
}: {
  pressed: boolean;
  onClick: () => void;
  label: string;
  count: number | null;
  name?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      title={name}
      className="nav-item max-w-[220px] shrink-0 gap-1.5 text-xs"
    >
      {name && <Avatar name={name} />}
      <span className="truncate">{label}</span>
      {count !== null && <span className="text-ink-2 tabular-nums">{count}</span>}
    </button>
  );
}

// Which Jira board the page shows; switching keeps `w`.
export function BoardSwitch({
  boards,
  shown,
  who,
  ticketKey,
}: {
  boards: { id: string; name: string }[];
  shown: string | undefined;
  who: Who;
  ticketKey: string | undefined;
}) {
  const go = useGo(ticketKey);
  if (boards.length < 2) return null;
  return (
    <div role="toolbar" aria-label={tx("Board")} className="bar-seg flex-wrap">
      {boards.map((b) => (
        <Chip
          key={b.id}
          pressed={b.id === shown}
          onClick={() => go({ w: who, b: b.id })}
          label={b.name}
          count={null}
        />
      ))}
    </div>
  );
}

// Whose tickets: the user's, the whole team's, one person's or nobody's, each with its count.
export function WhoFilter({
  who,
  board,
  mine,
  team,
  ticketKey,
}: {
  who: Who;
  board: string | undefined;
  mine: number | null;
  team: TeamRead;
  ticketKey: string | undefined;
}) {
  const go = useGo(ticketKey);
  const chip = (id: Who, label: string, count: number | null, name?: string) => (
    <Chip
      key={id ?? "me"}
      pressed={who === id}
      onClick={() => go({ w: id, b: board })}
      label={label}
      count={count}
      name={name}
    />
  );
  const people = new Map<string, { id: string; name: string; count: number }>();
  if (team.state === "ok")
    for (const t of team.tickets) {
      if (!t.assignee || team.isMine(t)) continue;
      const p = people.get(t.assignee.accountId);
      if (p) p.count++;
      else
        people.set(t.assignee.accountId, {
          id: t.assignee.accountId,
          name: t.assignee.displayName,
          count: 1,
        });
    }
  const sorted = [...people.values()].sort((a, b) => a.name.localeCompare(b.name, LOCALE));
  const unassigned = team.state === "ok" ? team.tickets.filter((t) => !t.assignee).length : 0;
  const offered = new Set(["all", ...sorted.map((p) => p.id), ...(unassigned ? ["none"] : [])]);
  return (
    <div role="toolbar" aria-label={tx("Whose")} className="flex flex-wrap items-center gap-0.5">
      {chip(undefined, tx("Mine"), mine)}
      {team.state === "ok" && (
        <>
          {chip("all", tx("Whole team"), team.tickets.length)}
          <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-[var(--border-subtle)]" />
          {sorted.map((p) => chip(p.id, p.name.split(" ")[0] ?? p.name, p.count, p.name))}
          {unassigned > 0 && chip("none", tx("Unassigned"), unassigned)}
          {/* A link's filter the board no longer offers stays named, so nothing looks unfiltered. */}
          {who !== undefined &&
            !offered.has(who) &&
            chip(who, who === "none" ? tx("Unassigned") : tx("Someone not on this board"), 0)}
        </>
      )}
      {team.state === "loading" && (
        <span className="px-2 text-xs text-ink-2">{tx("Loading the board…")}</span>
      )}
    </div>
  );
}

// The fact a row closes with: a kickoff running or failed, a PR waiting for a reviewer first, then the PR, the env that
// works on the ticket, or when it last changed.
function cardFact(t: TicketRow, f: BoardFacts) {
  const k = f.kickoffOf?.(t.key);
  if (k && k.state !== "ok")
    return {
      text: k.state === "running" ? tx("starting…") : tx("start failed"),
      warn: k.state === "failed",
      title: kickoffText(k),
    };
  const pr = f.prsOf(t.key)[0];
  if (pr && !pr.draft && t.reviewers.length === 0)
    return {
      text: tx("no reviewer"),
      warn: true,
      title: tx("{pr} has no reviewer in Jira", { pr: `${pr.repo}#${pr.number}` }),
    };
  if (pr) {
    const text = `#${pr.number}${pr.draft ? ` · ${tx("draft")}` : ""}`;
    return { text, warn: false, title: `${pr.repo}#${pr.number} ${pr.title}` };
  }
  const env = f.envOf(t.key);
  if (env) return { text: env, warn: false, title: tx("Environment {env}", { env }) };
  return {
    text: relativeTime(t.updated),
    warn: false,
    title: new Date(t.updated).toLocaleString(LOCALE),
  };
}

// The board's columns in Jira's order, every one even when empty, each with its tickets in
// the order they came (the board's rank). Tickets in no column are not on the board.
export function boardColumns<T extends Pick<TicketRow, "status">>(
  columns: Column[],
  tickets: T[],
): { name: string; statuses: string[]; tickets: T[] }[] {
  return columns.map((c) => ({
    ...c,
    tickets: tickets.filter((t) => c.statuses.includes(t.status.id)),
  }));
}

// The board's groups: its columns, or one per Jira status in the workflow's order when the
// board has none.
export function columnsOf(tickets: TicketRow[], columns: Column[] | null) {
  return columns
    ? boardColumns(columns, tickets)
    : groupByStatus(tickets).map((g) => ({
        name: g.status,
        statuses: [g.status],
        tickets: g.tickets,
      }));
}

// "Start ticket" from the row, the same request as the panel's button; its steps show in the
// row's fact ("starting…", "start failed") and in the panel.
function RowStart({ ticketKey, busy }: { ticketKey: string; busy: boolean }) {
  const start = useKickoffStart(ticketKey, "start");
  return (
    <>
      <button
        type="button"
        aria-label={tx("Start {key}", { key: ticketKey })}
        title={tx("Start ticket: environment, services and Claude in plan mode")}
        className="btn-ghost shrink-0 text-xs opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100"
        disabled={busy || start.isPending}
        onClick={() => start.mutate()}
      >
        {tx("Start")}
      </button>
      {start.error && (
        <InlineError className="flex basis-full items-center gap-2 px-2 pb-1 text-xs">
          <span>
            {tx("Start failed:")} {errorText(start.error)}
          </span>
          <button
            type="button"
            className="btn-ghost shrink-0 text-xs text-ink"
            disabled={busy || start.isPending}
            onClick={() => start.mutate()}
          >
            {tx("Retry")}
          </button>
        </InlineError>
      )}
    </>
  );
}

function Row({
  t,
  multi,
  picked,
  search,
  facts,
}: {
  t: TicketRow;
  multi: boolean;
  picked: boolean;
  search: TicketsSearch;
  facts: BoardFacts;
}) {
  const fact = cardFact(t, facts);
  const age = facts.ageOf?.(t.key);
  const words = age && !("error" in age) ? ageWords(age, facts.now ?? Date.now()) : null;
  const failed = age && "error" in age ? age.error : null;
  const mine = facts.isMine(t);
  return (
    <li
      className={cn(
        "group/row flex flex-wrap items-center gap-x-1 rounded-md pr-1",
        picked ? "bg-[var(--glass-selected)]" : "hover:bg-[var(--glass-hover)]",
      )}
    >
      <Link
        to="/tickets/$key"
        params={{ key: t.key }}
        search={search}
        data-ticket={t.key}
        aria-current={picked ? "page" : undefined}
        title={[t.key, t.summary, !mine && t.assignee?.displayName].filter(Boolean).join(" · ")}
        className="flex min-h-9 min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1 text-ui sm:h-9 sm:py-0"
      >
        <TypeIcon type={t.issuetype} />
        <span className="w-[76px] shrink-0 truncate font-mono text-xs text-ink-2">{t.key}</span>
        <span className="line-clamp-2 min-w-0 flex-1 sm:truncate">{t.summary}</span>
        {multi && (
          <span className="hidden max-w-36 shrink-0 text-xs text-ink-2 sm:flex">
            <JiraStatus status={t.status} />
          </span>
        )}
        <span className="hidden w-28 shrink-0 items-center gap-1.5 text-xs text-ink-2 sm:flex @4xl:w-36">
          {mine ? null : t.assignee ? (
            <>
              <Avatar name={t.assignee.displayName} />
              <span className="truncate">{t.assignee.displayName}</span>
            </>
          ) : (
            <span>{tx("Unassigned")}</span>
          )}
        </span>
        <span className="hidden w-14 shrink-0 justify-end sm:flex">
          <Estimate points={t.points} size={t.size} />
        </span>
        <span
          className={cn(
            "w-20 shrink-0 truncate text-right text-xs",
            // On a phone only a warning keeps its place; "updated…" or a PR number can go.
            fact.warn ? "text-warn" : "hidden text-ink-2 sm:block",
          )}
          title={fact.title}
        >
          {fact.text}
        </span>
        <span
          className={cn(
            "w-14 shrink-0 truncate text-right text-xs tabular-nums @4xl:w-32",
            failed ? "text-bad" : "text-ink-2",
          )}
          title={failed ? tx("Days in column not read: {error}", { error: failed }) : words?.long}
        >
          {failed
            ? tx("not read")
            : words && (
                <>
                  <span className="@4xl:hidden">{words.short}</span>
                  <span className="hidden @4xl:inline">{words.long}</span>
                </>
              )}
        </span>
      </Link>
      <span className="flex shrink-0 justify-end sm:w-14">
        {facts.canStart?.(t) && (
          <RowStart ticketKey={t.key} busy={facts.kickoffOf?.(t.key)?.state === "running"} />
        )}
      </span>
    </li>
  );
}

// One group per board column that holds tickets, in Jira's order, each a list of one-line
// rows; the empty columns go on one line below. A column of several statuses names each
// row's status.
export function Board({
  tickets,
  columns,
  picked,
  search,
  facts,
}: {
  tickets: TicketRow[];
  columns: Column[] | null;
  picked: string | undefined;
  search: TicketsSearch;
  facts: BoardFacts;
}) {
  const groups = columnsOf(tickets, columns);
  const empty = groups.filter((g) => g.tickets.length === 0);
  return (
    <div className="@container flex flex-col gap-3">
      {groups
        .filter((g) => g.tickets.length > 0)
        .map((g) => (
          <section key={g.name} aria-label={g.name} className="surface-card flex flex-col p-2">
            <div className="px-2 pb-1">
              <GroupHead
                as="h2"
                title={g.name}
                count={g.tickets.length}
                mark={
                  g.statuses.length === 1 && g.tickets[0] ? (
                    <StatusIcon status={g.name} category={g.tickets[0].status.category} />
                  ) : undefined
                }
              />
            </div>
            <ul className="flex flex-col divide-y divide-white/[0.04]">
              {g.tickets.map((t) => (
                <Row
                  key={t.key}
                  t={t}
                  multi={g.statuses.length > 1}
                  picked={t.key === picked}
                  search={search}
                  facts={facts}
                />
              ))}
            </ul>
          </section>
        ))}
      {empty.length > 0 && (
        <p className="px-2 text-xs text-ink-2">
          {tx("Empty:")} {empty.map((g) => g.name).join(" · ")}
        </p>
      )}
    </div>
  );
}
