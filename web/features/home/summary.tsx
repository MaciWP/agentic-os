import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { AgendaEvent } from "../../../server/features/google/client.ts";
import { clockTime } from "../../format.ts";
import { plural, t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import { errorText, InlineError, isOff } from "../../ui.tsx";
import { captureTarget, entryLine } from "../memory/journal.ts";
import { appendToNote, useInvalidateMemory } from "../memory/queries.ts";
import { useWaiting } from "../terminals/attention.tsx";
import { waitCount, waitWords } from "../terminals/panel.tsx";
import { useTerminals } from "../terminals/queries.ts";
import { useAgenda, useMail, useOutlookAgenda, useOutlookInbox } from "../today/queries.ts";
import type { InboxData } from "./data.ts";
import { DAY_CLOSED } from "./day-close.ts";
import { mergedAgenda } from "./today-model.ts";

// Home's page bar: its title, one line with the next meeting, the agents asking and the unread
// mail, and "Close the day". Fixed rules, no AI. A source that was not read says so, never a
// count of zero. The asking count is the Deck's own (`waitCount`), never a second count.

type Read<T> = { isPending: boolean; isError: boolean; data?: T | { disabled: true } };

// What one inbox gave the line: its unread mails, or why there is no number.
type MailCount = { name: string; unread: number | "reading" | "failed" | "off" };

export type SummaryInput = {
  agenda: Read<{ events: AgendaEvent[] }>;
  // null while the terminals are read, "failed" when they could not be.
  asking: number | null | "failed";
  mail: MailCount[];
  now: number;
};

// The meeting going on, else the next one today that has not ended.
export function nextMeeting(events: AgendaEvent[], now: number) {
  const timed = events.filter((e) => !e.allDay && Date.parse(e.end) > now);
  const e = timed[0];
  if (!e) return null;
  return { e, live: Date.parse(e.start) <= now };
}

const gap = (r: Read<unknown>, what: string) =>
  r.isPending
    ? tx("{what}: reading…", { what })
    : r.isError
      ? tx("{what}: could not be read", { what })
      : tx("{what}: not connected", { what });

// "3 unread", with each inbox that gave no number named after it.
export function mailText(mail: MailCount[]): string | null {
  const on = mail.filter((m) => m.unread !== "off");
  if (on.length === 0) return null;
  if (on.some((m) => m.unread === "reading")) return tx("Mail: reading…");
  const counted = on.flatMap((m) => (typeof m.unread === "number" ? [m.unread] : []));
  const failed = on
    .filter((m) => m.unread === "failed")
    .map((m) => tx("{name} mail", { name: m.name }));
  if (counted.length === 0) return tx("Mail: could not be read");
  const unread = tx("{n} unread", { n: counted.reduce((a, b) => a + b, 0) });
  return failed.length
    ? tx("{unread} · {failed} could not be read", { unread, failed: failed.join(", ") })
    : unread;
}

const when = (next: { e: AgendaEvent; live: boolean }) =>
  next.live ? tx("Now") : tx("Next {time}", { time: clockTime(next.e.start) });

export function SummaryView({ agenda, asking, mail, now }: SummaryInput) {
  const events = agenda.data && !isOff(agenda.data) ? agenda.data.events : undefined;
  const next = events && nextMeeting(events, now);
  const unread = mailText(mail);
  const meeting = !events
    ? gap(agenda, tx("Agenda"))
    : !next
      ? tx("No more meetings today")
      : `${when(next)} ${next.e.title ?? tx("(untitled)")}`;
  const agents =
    asking === null
      ? tx("Agents: reading…")
      : asking === "failed"
        ? tx("Agents: could not be read")
        : tx("{n} asking", { n: asking });
  return (
    <section
      aria-label={tx("Summary of the day")}
      // Its text is cut when the bar is narrow: the title holds every word of it. The meeting and
      // the mail end in "…" (each its own box: a flex row draws no ellipsis); how many agents ask
      // is never cut.
      title={[meeting, agents, unread].filter(Boolean).join(" · ")}
      className="flex min-w-0 flex-1 items-center gap-x-2 truncate text-xs text-ink-2"
    >
      {!next ? (
        <span className="min-w-0 truncate">{meeting}</span>
      ) : (
        <a
          href={next.e.meet ?? next.e.link ?? undefined}
          target="_blank"
          rel="noreferrer"
          className="min-w-0 truncate hover:underline"
        >
          {when(next)}{" "}
          <span data-i18n={next.e.title ? "server" : undefined} className="font-medium text-ink">
            {next.e.title ?? tx("(untitled)")}
          </span>
        </a>
      )}
      <span aria-hidden>{" · "}</span>
      {typeof asking === "number" && asking > 0 ? (
        <Link
          to="/agents"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-warn/45 bg-warn/14 px-2 py-0.5 font-medium text-warn no-underline transition-colors duration-120 hover:bg-warn/22"
        >
          <span aria-hidden className="size-1.5 rounded-full bg-warn" />
          {agents}
        </Link>
      ) : (
        <span className="shrink-0">{agents}</span>
      )}
      {unread && (
        <>
          <span aria-hidden>{" · "}</span>
          <span className="min-w-0 truncate">{unread}</span>
        </>
      )}
    </section>
  );
}

// One inbox's unread mails among those it read.
function countOf<T extends object>(
  name: string,
  q: Read<T>,
  unread: (data: T) => number,
): MailCount {
  if (q.isPending) return { name, unread: "reading" };
  if (q.isError || !q.data) return { name, unread: "failed" };
  return { name, unread: isOff(q.data) ? "off" : unread(q.data) };
}

export function HomeBar() {
  // Both calendars: the next meeting is whichever comes first.
  const agenda = mergedAgenda(useAgenda(), useOutlookAgenda());
  const outlook = useOutlookInbox();
  const gmail = useMail();
  const terminals = useTerminals();
  const waiting = useWaiting();
  const asking = terminals.isError
    ? "failed"
    : terminals.data
      ? waitCount(terminals.data.terminals, waiting).asks
      : null;
  return (
    <PageBar>
      <PageTitle>{tx("Home")}</PageTitle>
      <SummaryView
        agenda={agenda}
        asking={asking}
        mail={[
          countOf(tx("Work"), outlook, (d) => d.messages.filter((m) => m.unread).length),
          countOf(tx("Personal"), gmail, (d) => d.threads.filter((t) => t.unread).length),
        ]}
        now={Date.now()}
      />
      <CloseDay />
    </PageBar>
  );
}

// Writes "HH:MM Day closed" to today's journal, the same way a quick note does. "Since" on the
// page reads it back once the notes are read again.
function CloseDay() {
  const invalidate = useInvalidateMemory();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const close = async () => {
    const now = Date.now();
    const target = captureTarget(DAY_CLOSED, new Set(), () => undefined, now);
    setPending(true);
    setError(null);
    try {
      await appendToNote(target.name, target.title, entryLine(now, DAY_CLOSED));
      await invalidate();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2">
      {error !== null && (
        <InlineError as="span" className="text-xs">
          {tx("Not saved: {error}", { error: errorText(error) })}
        </InlineError>
      )}
      <button
        type="button"
        className="bar-btn text-xs text-ink"
        disabled={pending}
        title={tx("Writes the time in today's journal; “Since” counts from it")}
        onClick={close}
      >
        {pending ? tx("Closing…") : tx("Close the day")}
      </button>
    </span>
  );
}

// Compact top obsidian band on Home answering "what needs me now?" from live Deck waits,
// the active/next calendar event, and pending PR reviews — zero invented counts.
export function AttentionStrip({ data, onLanes }: { data: InboxData; onLanes: () => void }) {
  const agenda = mergedAgenda(useAgenda(), useOutlookAgenda());
  const terminals = useTerminals();
  const waiting = useWaiting();
  const now = Date.now();

  const counts = terminals.data ? waitCount(terminals.data.terminals, waiting) : null;
  const waits = counts ? waitWords(counts) : "";
  const urgentAgents = counts ? counts.asks + counts.failed : 0;

  const events = agenda.data && !isOff(agenda.data) ? agenda.data.events : undefined;
  const next = events ? nextMeeting(events, now) : null;

  const prSource = data.sources.find((s) => s.id === "prs");
  const reviewCount = data.inbox.needs.filter((i) => i.kind === "pr").length;

  return (
    <section
      aria-label={tx("Waiting on you now")}
      className="surface-card mx-3 mt-3 flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          className={`size-2 shrink-0 rounded-full ${
            terminals.isError
              ? "bg-bad"
              : urgentAgents > 0
                ? "bg-warn"
                : waits
                  ? "bg-ok"
                  : "bg-ink-2/50"
          }`}
        />
        {terminals.isPending ? (
          <span className="text-ink-2">{tx("Agents: reading…")}</span>
        ) : terminals.isError ? (
          <span className="text-bad">{tx("Agents: could not be read")}</span>
        ) : waits ? (
          <Link
            to="/terminals"
            className={`font-medium no-underline hover:underline ${urgentAgents > 0 ? "text-warn" : "text-ink"}`}
          >
            {waits}
          </Link>
        ) : (
          <Link to="/terminals" className="text-ink-2 no-underline hover:text-ink">
            {tx("No agent needs you.")}
          </Link>
        )}
      </div>

      <span aria-hidden className="hidden h-3.5 w-px bg-[var(--border-subtle)] sm:block" />

      <div className="flex min-w-0 items-center gap-2">
        <Icon name="today" size={13} className="shrink-0 text-ink-2" />
        {!events ? (
          <span className="truncate text-ink-2">{gap(agenda, tx("Agenda"))}</span>
        ) : !next ? (
          <span className="truncate text-ink-2">{tx("No more meetings today")}</span>
        ) : (
          <a
            href={next.e.meet ?? next.e.link ?? undefined}
            target="_blank"
            rel="noreferrer"
            className="flex min-w-0 items-center gap-1.5 truncate text-ink no-underline hover:underline"
          >
            <span className={next.live ? "font-medium text-ok" : "text-ink-2"}>{when(next)}</span>
            <span data-i18n={next.e.title ? "server" : undefined} className="truncate font-medium">
              {next.e.title ?? tx("(untitled)")}
            </span>
          </a>
        )}
      </div>

      <span aria-hidden className="hidden h-3.5 w-px bg-[var(--border-subtle)] sm:block" />

      <div className="flex min-w-0 items-center gap-2">
        <Icon name="pr" size={13} className="shrink-0 text-ink-2" />
        {prSource?.state === "loading" ? (
          <span className="text-ink-2">
            {tx("Loading {what}…", { what: tx("the GitHub PRs") })}
          </span>
        ) : prSource?.state === "error" ? (
          <span className="text-bad">
            {tx("Could not read {what}", { what: tx("the GitHub PRs") })}
          </span>
        ) : prSource?.state === "off" ? (
          <span className="text-ink-2">{tx("GitHub is not configured")}</span>
        ) : reviewCount > 0 ? (
          <button
            type="button"
            className="cursor-pointer font-medium text-ink hover:underline"
            onClick={onLanes}
          >
            {plural(reviewCount, {
              one: "{n} review requested",
              other: "{n} reviews requested",
            })}
          </button>
        ) : (
          <span className="text-ink-2">{tx("No pending reviews")}</span>
        )}
      </div>
    </section>
  );
}
