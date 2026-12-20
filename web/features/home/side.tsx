import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { clockTime } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import {
  DisabledState,
  ErrorState,
  errorText,
  GroupHead,
  InlineError,
  isOff,
  SkeletonRows,
} from "../../ui.tsx";
import { dayKey } from "../memory/journal.ts";
import { docQuery, HARNESS_SOURCES, useMemoryDocs, useSourcesDocs } from "../memory/queries.ts";
import { useWaiting } from "../terminals/attention.tsx";
import { deckSearch } from "../terminals/decks.ts";
import { phaseOf, standingLabel, waitCount, waitKindOf, waitWords } from "../terminals/panel.tsx";
import { HARNESS_LABEL, nodeKey, type TerminalInfo } from "../terminals/queries.ts";
import { useTickets } from "../tickets/queries.ts";
import { Quiet } from "../today/parts.tsx";
import { useMail, useOutlookInbox } from "../today/queries.ts";
import { Action } from "./actions.tsx";
import { casesOf } from "./cases.tsx";
import type { InboxData } from "./data.ts";
import { closedAt, journalsOf, LOOK_BACK, lastClosed } from "./day-close.ts";
import { byTicket } from "./join.ts";
import { ItemAction, show, Who } from "./parts.tsx";
import { type Day, fromGmail, fromOutlook, type MailItem, ticketOrder } from "./today-model.ts";

// Home's left column under "Today": what changed since the day was last closed (agents, mail,
// notes), the user's tickets, and the PRs asking for a review.

// When the day was last closed: the last "Day closed" line in the newest journals, else today's
// midnight. A journal that cannot be read is an error, never a silent midnight.
function useSince(day: Day) {
  const docs = useMemoryDocs("notes");
  const client = useQueryClient();
  const journals = docs.data
    ? journalsOf(docs.data.docs)
        .filter((j) => j.day <= day.day)
        .slice(0, LOOK_BACK)
    : null;
  const close = useQuery({
    queryKey: ["memory", "day-closed", journals?.map((j) => `${j.id}@${j.mtime}`) ?? []],
    enabled: journals !== null,
    queryFn: async () => {
      for (const j of journals ?? []) {
        const { doc } = await client.fetchQuery(docQuery(j.id));
        const hm = lastClosed(doc.body);
        if (hm) return closedAt(j.day, hm);
      }
      return null;
    },
  });
  return {
    at: close.data ?? Date.parse(day.from),
    closed: close.data != null,
    isPending: docs.isPending || (journals !== null && close.isPending),
    error: docs.error ?? close.error,
    retry: () => (docs.isError ? docs.refetch() : close.refetch()),
  };
}

// "19:40", or "Fri 19:40" for a close on an earlier day.
function sinceText(at: number, day: Day) {
  if (dayKey(at) === day.day) return clockTime(at);
  const weekday = new Intl.DateTimeFormat(LOCALE, { weekday: "short" }).format(at);
  return `${weekday} ${clockTime(at)}`;
}

export function Since({ day, data }: { day: Day; data: InboxData }) {
  const since = useSince(day);
  // The close writes its own journal within that minute: a change counts from the next one.
  // Until the close is read, nothing is counted from midnight in its place.
  const edge: Edge = since.isPending
    ? "reading"
    : since.error != null
      ? "failed"
      : since.closed
        ? since.at + 60_000
        : since.at;
  return (
    <section aria-label={tx("Since the day was closed")} className="flex flex-col gap-1">
      <GroupHead
        as="h2"
        // A close not read yet, or not readable, is never shown as midnight.
        title={
          since.isPending
            ? tx("Since …")
            : since.error != null
              ? tx("Since —")
              : tx("Since {time}", { time: sinceText(since.at, day) })
        }
        action={
          !since.isPending && !since.closed && !since.error ? (
            <span className="text-2xs text-ink-2">{tx("No close recorded")}</span>
          ) : undefined
        }
      />
      {since.error != null && (
        <InlineError className="flex items-center gap-2 px-1 text-xs">
          {tx("Could not read when the day was closed: {error}", { error: errorText(since.error) })}
          <button type="button" className="btn-ghost text-xs text-ink" onClick={since.retry}>
            {tx("Retry")}
          </button>
        </InlineError>
      )}
      <div className="grid grid-cols-2 gap-2">
        <AgentsCard data={data} edge={edge} />
        <MailCard edge={edge} />
        <NotesCard edge={edge} />
      </div>
    </section>
  );
}

// Where the cards count from: the close's minute, or why it is not known yet.
type Edge = number | "reading" | "failed";

// A small card keeps the height of its figure and two lines while it reads, so the mail under
// the cards does not move when they arrive.
function Card({
  title,
  wide = false,
  action,
  children,
}: {
  title: string;
  wide?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={`flex min-w-0 flex-col rounded-lg border border-[var(--border-subtle)] bg-white/[0.025] px-3 py-2 ${wide ? "col-span-2" : ""}`}
    >
      <GroupHead title={title} action={action} />
      <div className={`flex min-w-0 flex-col ${wide ? "" : "min-h-16"}`}>{children}</div>
    </section>
  );
}

// A card's quiet line, a size under a section's (`Quiet`).
const Hint = ({ children }: { children: ReactNode }) => (
  <p className="text-xs text-ink-2">{children}</p>
);

// A big figure and its word, the one number a card is about.
const Figure = ({ n, word }: { n: number; word: string }) => (
  <p className="flex items-baseline gap-1.5">
    <span className="text-[1.375rem] leading-tight font-medium tracking-[-0.015em] tabular-nums">
      {n}
    </span>
    <span className="text-xs text-ink-2">{word}</span>
  </p>
);

type Wait = { t: TerminalInfo; kind: "failed" | "asks" | "turn" };
const KIND_RANK = { failed: 0, asks: 1, turn: 2 } as const;
const ROWS = 4;

// The Deck's waits (the same set its counts come from), then the turns that ended since the
// close and were looked at. An asking agent shows its question; an ended turn its last words.
function AgentsCard({ data, edge }: { data: InboxData; edge: Edge }) {
  const waiting = useWaiting();
  const source = data.sources.find((s) => s.id === "agents");
  const waits: Wait[] = data.terminals
    .filter((t) => waiting.has(t.id))
    .map((t) => ({ t, kind: waitKindOf(t) }));
  const ended: Wait[] = data.terminals
    .filter(
      (t) =>
        !waiting.has(t.id) &&
        phaseOf(t).key === "turn" &&
        typeof edge === "number" &&
        Date.parse(t.lastOutputAt ?? t.startedAt) >= edge,
    )
    .map((t) => ({ t, kind: "turn" }));
  const all = [...waits.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind]), ...ended];
  // The Deck's own count, then the turns that ended since and were already looked at: idle, not
  // done.
  const counts = [
    waitWords(waitCount(data.terminals, waiting)),
    ended.length > 0 && tx("{n} idle", { n: ended.length }),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Card
      title={tx("Agents")}
      wide
      action={counts && <span className="text-2xs text-ink-2 tabular-nums">{counts}</span>}
    >
      {source?.state === "loading" && all.length === 0 ? (
        <Hint>{tx("Reading the agents…")}</Hint>
      ) : source?.state === "error" && all.length === 0 ? (
        <InlineError className="text-xs">{tx("The agents could not be read.")}</InlineError>
      ) : all.length === 0 ? (
        <Hint>{tx("No agent needs you.")}</Hint>
      ) : (
        <ol className="flex flex-col">
          {all.slice(0, ROWS).map((w) => (
            <AgentRow key={w.t.id} w={w} />
          ))}
        </ol>
      )}
      {all.length > ROWS && (
        <Link to="/terminals" className="btn-ghost self-start text-xs">
          {tx("{n} more in the Deck", { n: all.length - ROWS })}
        </Link>
      )}
    </Card>
  );
}

function AgentRow({ w }: { w: Wait }) {
  const { t, kind } = w;
  const phase = phaseOf(t);
  const waiting = useWaiting();
  const item = { kind: "agent" as const, id: t.id, label: standingLabel(t, waiting), t };
  const text =
    kind === "asks"
      ? (t.agent?.question ?? phase.label)
      : kind === "failed"
        ? (t.error ?? phase.label)
        : (t.agent?.lastMessage ?? tx("finished its turn"));
  return (
    <li className="flex min-h-7 items-center gap-2 text-ui">
      <Who s={show(item)} />
      <span
        className={`min-w-0 flex-1 truncate ${kind === "asks" ? "" : "text-ink-2"}`}
        title={kind === "failed" ? tx("Failed: {text}", { text }) : text}
      >
        {kind === "failed" && <span className="text-bad">{tx("Failed:")} </span>}
        {text}
      </span>
      <ItemAction
        item={item}
        className="btn-ghost shrink-0 text-xs text-ink"
        label={kind === "asks" ? tx("Reply") : kind === "failed" ? tx("See error") : tx("Open")}
      />
    </li>
  );
}

// Unread mail in both inboxes, and who wrote since the close.
function MailCard({ edge }: { edge: Edge }) {
  const outlook = useOutlookInbox();
  const gmail = useMail();
  const reads = [
    {
      name: tx("Work"),
      q: outlook,
      items: outlook.data && !isOff(outlook.data) ? outlook.data.messages.map(fromOutlook) : null,
    },
    {
      name: tx("Personal"),
      q: gmail,
      items: gmail.data && !isOff(gmail.data) ? gmail.data.threads.map(fromGmail) : null,
    },
  ];
  const read: MailItem[] = reads.flatMap((r) => r.items ?? []);
  const unread = read.filter((m) => m.unread);
  const failed = reads.filter((r) => r.q.isError).map((r) => r.name);
  const pending = reads.some((r) => r.q.isPending);
  const senders = [
    ...new Set(
      unread
        .filter((m) => typeof edge === "number" && Date.parse(m.at) >= edge)
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .map((m) => m.from || tx("(no sender)")),
    ),
  ];
  return (
    <Card title={tx("Mail")}>
      {pending ? (
        <Hint>{tx("Reading the inboxes…")}</Hint>
      ) : failed.length === reads.length ? (
        <InlineError className="text-xs">{tx("The mail could not be read.")}</InlineError>
      ) : (
        <>
          <Figure n={unread.length} word={tx("unread")} />
          {/* Who wrote since the close: nothing said while the close is not known. */}
          {typeof edge !== "number" ? null : senders.length === 0 ? (
            <p className="text-xs text-ink-2">{tx("Nothing new")}</p>
          ) : (
            <p className="flex min-w-0 gap-1 text-xs text-ink-2">
              <span className="min-w-0 truncate" title={senders.join(", ")}>
                {senders.slice(0, 2).join(", ")}
              </span>
              {senders.length > 2 && <span className="shrink-0">+{senders.length - 2}</span>}
            </p>
          )}
          {failed.length > 0 && (
            <InlineError className="text-xs">
              {tx("{failed} could not be read", { failed: failed.join(", ") })}
            </InlineError>
          )}
        </>
      )}
    </Card>
  );
}

// Notes and agent memory written since the close, newest first.
function NotesCard({ edge }: { edge: Edge }) {
  const docs = useSourcesDocs(["notes", "memory", ...HARNESS_SOURCES]);
  const changed = docs.docs.filter((d) => typeof edge === "number" && d.mtime >= edge);
  return (
    <Card title={tx("Notes")}>
      {edge === "reading" || (docs.isPending && !docs.hasData) ? (
        <Hint>{tx("Reading the notes…")}</Hint>
      ) : edge === "failed" ? (
        <Hint>{tx("Not counted: the close could not be read.")}</Hint>
      ) : docs.error && !docs.hasData ? (
        <InlineError className="flex items-center gap-1 text-xs">
          {tx("The notes could not be read.")}
          <button type="button" className="btn-ghost text-xs text-ink" onClick={docs.refetch}>
            {tx("Retry")}
          </button>
        </InlineError>
      ) : (
        <>
          <Figure n={changed.length} word={tx("changed")} />
          <ol className="flex min-w-0 flex-col">
            {changed.slice(0, 2).map((d) => (
              <li key={d.id} className="min-w-0">
                <Link
                  to="/docs"
                  search={{ id: d.id }}
                  data-i18n="server"
                  className="block truncate text-xs text-ink-2 hover:text-ink hover:underline"
                  title={d.title}
                >
                  {d.title}
                </Link>
              </li>
            ))}
          </ol>
        </>
      )}
    </Card>
  );
}

// The tickets assigned to the user, in progress first, with Jira's status names as Jira gives
// them. A ticket an agent works on shows that agent's colour, which opens it; one with none
// offers "Open", the ticket page where it is started.
export function MyTickets({ data, onLanes }: { data: InboxData; onLanes: () => void }) {
  const q = useTickets();
  const rows = q.data && !isOff(q.data) ? ticketOrder(q.data.tickets) : [];
  // A failed list with nothing read reads "pending" again on each read: the error stays until a
  // read comes back, so the column under it does not jump to a skeleton and back.
  const [lastError, setLastError] = useState<unknown>(null);
  if (q.isError && q.error !== lastError) setLastError(q.error);
  if (!q.isError && q.data !== undefined && lastError !== null) setLastError(null);
  const error = q.isError ? q.error : lastError;
  const { work } = byTicket(rows, data.inbox);
  const agentsOf = new Map(
    work.map((w) => [
      w.ticket.key,
      w.items.flatMap((l) => (l.item.kind === "agent" ? [l.item.t] : [])),
    ]),
  );
  return (
    <section aria-label={tx("My tickets")} className="flex flex-col gap-1">
      <GroupHead
        as="h2"
        title={tx("My tickets")}
        // Counted only from a list read: a list reading or failing is not 0.
        count={error === null && q.data && !isOff(q.data) ? rows.length : undefined}
        action={
          <button type="button" className="btn-ghost text-xs" onClick={onLanes}>
            {tx("Ticket by ticket")}
          </button>
        }
      />
      {error !== null ? (
        <ErrorState error={error} provider="jira" onRetry={() => q.refetch()} />
      ) : q.isPending ? (
        <SkeletonRows count={2} />
      ) : q.data && isOff(q.data) ? (
        <DisabledState provider="Jira" />
      ) : rows.length === 0 ? (
        <Quiet>{tx("No open tickets assigned.")}</Quiet>
      ) : (
        <ol className="flex flex-col">
          {rows.map((t) => {
            const agents = agentsOf.get(t.key) ?? [];
            return (
              <li
                key={t.key}
                className="flex h-7 items-center gap-2 rounded-md px-1 text-ui hover:bg-[var(--glass-hover)]"
              >
                <span data-i18n="server" className="shrink-0 font-mono text-xs text-ink-2">
                  {t.key}
                </span>
                <span data-i18n="server" className="min-w-0 flex-1 truncate" title={t.summary}>
                  {t.summary}
                </span>
                {/* A long status gives way before the row's action, whole in its title. */}
                <span
                  data-i18n="server"
                  className="max-w-[40%] min-w-0 truncate text-2xs text-ink-2"
                  title={t.status.name}
                >
                  {t.status.name}
                </span>
                {agents.length === 0 ? (
                  <Link
                    to="/tickets/$key"
                    params={{ key: t.key }}
                    className="btn-ghost shrink-0 text-xs"
                    aria-label={tx("Open {key}", { key: t.key })}
                  >
                    {tx("Open")}
                  </Link>
                ) : (
                  <span className="flex shrink-0 items-center gap-1">
                    {agents.map((a) => (
                      <Link
                        key={a.id}
                        to="/terminals"
                        search={deckSearch({ node: nodeKey(a), t: a.id })}
                        className="grid size-6 place-items-center rounded-[5px] hover:bg-[var(--glass-selected)]"
                        aria-label={tx("{harness} on {key}: open in the Deck", {
                          harness: HARNESS_LABEL[a.harness],
                          key: t.key,
                        })}
                        title={`${HARNESS_LABEL[a.harness]} · ${phaseOf(a).label}`}
                      >
                        <span className="harness-dot" data-harness={a.harness} />
                      </Link>
                    ))}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

// The PRs whose review is asked of the user, only while there is one.
export function Reviews({ data }: { data: InboxData }) {
  const cases = casesOf(data).filter((c) => c.item.kind === "pr" && c.level === "review");
  if (cases.length === 0) return null;
  return (
    <section aria-label={tx("Reviews")} className="flex flex-col gap-1">
      <GroupHead as="h2" title={tx("Reviews")} count={cases.length} />
      <ol className="flex flex-col">
        {cases.map((c) => (
          <li
            key={c.id}
            className="flex h-7 items-center gap-2 rounded-md px-1 text-ui hover:bg-[var(--glass-hover)]"
          >
            <Who s={c.s} />
            <span data-i18n="server" className="min-w-0 flex-1 truncate" title={c.s.title}>
              {c.s.title}
            </span>
            <Action c={c} className="btn-ghost text-xs text-ink" />
          </li>
        ))}
      </ol>
    </section>
  );
}
