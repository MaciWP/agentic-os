import { useState } from "react";
import type { AgendaEvent } from "../../../server/features/google/client.ts";
import { clockTime } from "../../format.ts";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import { errorText, InlineError, isOff } from "../../ui.tsx";
import { captureTarget, entryLine } from "../memory/journal.ts";
import { appendToNote, useInvalidateMemory } from "../memory/queries.ts";
import { useWaiting } from "../terminals/attention.tsx";
import { waitCount } from "../terminals/panel.tsx";
import { useTerminals } from "../terminals/queries.ts";
import { useAgenda, useMail, useOutlookAgenda, useOutlookInbox } from "../today/queries.ts";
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
    ? `${what}: reading…`
    : r.isError
      ? `${what}: could not be read`
      : `${what}: not connected`;

// "3 unread", with each inbox that gave no number named after it.
export function mailText(mail: MailCount[]): string | null {
  const on = mail.filter((m) => m.unread !== "off");
  if (on.length === 0) return null;
  if (on.some((m) => m.unread === "reading")) return "Mail: reading…";
  const counted = on.flatMap((m) => (typeof m.unread === "number" ? [m.unread] : []));
  const failed = on.filter((m) => m.unread === "failed").map((m) => `${m.name} mail`);
  if (counted.length === 0) return "Mail: could not be read";
  const unread = `${counted.reduce((a, b) => a + b, 0)} unread`;
  return failed.length ? `${unread} · ${failed.join(", ")} could not be read` : unread;
}

export function SummaryView({ agenda, asking, mail, now }: SummaryInput) {
  const events = agenda.data && !isOff(agenda.data) ? agenda.data.events : undefined;
  const next = events && nextMeeting(events, now);
  const unread = mailText(mail);
  const meeting = !events
    ? gap(agenda, "Agenda")
    : !next
      ? "No more meetings today"
      : `${next.live ? "Now" : `Next ${clockTime(next.e.start)}`} ${next.e.title ?? "(untitled)"}`;
  const agents =
    asking === null
      ? "Agents: reading…"
      : asking === "failed"
        ? "Agents: could not be read"
        : `${asking} asking`;
  return (
    <section
      aria-label="Summary of the day"
      // Its text is cut when the bar is narrow: the title holds every word of it.
      title={[meeting, agents, unread].filter(Boolean).join(" · ")}
      className="flex min-w-0 flex-1 items-baseline gap-x-2 truncate text-[12px] text-ink-2"
    >
      {!next ? (
        <span>{meeting}</span>
      ) : (
        <a
          href={next.e.meet ?? next.e.link ?? undefined}
          target="_blank"
          rel="noreferrer"
          className="min-w-0 truncate hover:underline"
        >
          {next.live ? "Now" : `Next ${clockTime(next.e.start)}`}{" "}
          <span className="font-medium text-ink">{next.e.title ?? "(untitled)"}</span>
        </a>
      )}
      <span aria-hidden>{" · "}</span>
      <span
        className={
          typeof asking === "number" && asking > 0 ? "shrink-0 font-medium text-warn" : "shrink-0"
        }
      >
        {agents}
      </span>
      {unread && (
        <>
          <span aria-hidden>{" · "}</span>
          <span className="shrink-0">{unread}</span>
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
      <PageTitle>Home</PageTitle>
      <SummaryView
        agenda={agenda}
        asking={asking}
        mail={[
          countOf("Work", outlook, (d) => d.messages.filter((m) => m.unread).length),
          countOf("Personal", gmail, (d) => d.threads.filter((t) => t.unread).length),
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
        <InlineError as="span" className="text-[12px]">
          Not saved: {errorText(error)}
        </InlineError>
      )}
      <button
        type="button"
        className="btn text-[12px]"
        disabled={pending}
        title="Writes the time in today's journal; “Since” counts from it"
        onClick={close}
      >
        {pending ? "Closing…" : "Close the day"}
      </button>
    </span>
  );
}
