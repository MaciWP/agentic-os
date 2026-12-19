import { useCallback, useEffect, useMemo, useState } from "react";
import type { MailThreadFull } from "../../../server/features/google/client.ts";
import type { MailAccount } from "../../../shared/mail-sort.ts";
import type { Meeting } from "../../../shared/meetings.ts";
import type { Task } from "../../../shared/objectives.ts";
import { t as tx } from "../../i18n.ts";
import { cn } from "../../lib/utils.ts";
import { errorText, GroupHead, InlineError, isOff } from "../../ui.tsx";
import { useObjectiveActions, useTasks } from "../objectives/queries.ts";
import { CleanupView } from "../today/cleanup.tsx";
import {
  useMail,
  useMailProfile,
  useMeetingActions,
  useOutlookInbox,
  useOutlookMessage,
  useThread,
} from "../today/queries.ts";
import { ThreadView, useEscape } from "../today/thread.tsx";
import { TicketLanes } from "./actions.tsx";
import { SourceLine } from "./cases.tsx";
import { useInboxData } from "./data.ts";
import { MailColumn, macTitle } from "./mail-column.tsx";
import { ProposalView, SortActions } from "./mail-sort.tsx";
import { type Join, MeetingNoteView } from "./meeting-note.tsx";
import { MyTickets, Reviews, Since } from "./side.tsx";
import { AttentionStrip, HomeBar } from "./summary.tsx";
import { Agenda, type MailLink, TodayList } from "./today-list.tsx";
import {
  type Day,
  fromGmail,
  fromOutlook,
  localDay,
  type MailItem,
  taskFromMail,
} from "./today-model.ts";

// Home, the day at a glance, in three even columns from lg that fill the height under the bar:
// Today | Agenda | Mail. The left one is "Today" (the tasks, what was carried over), then what
// changed since the day was last closed, the user's tickets and the reviews; a mail, a meeting
// note, the lanes or a mail review open there in its place until closed, so the agenda stays in
// view. It scrolls as one only when its content does not fit. The middle one is the agenda alone,
// its day by the clock filling the column's height. The right one is the unread mail of both
// accounts (Work is Outlook through the Mac, Personal is Gmail), each list scrolling on its own.
// An open mail stops at READABLE wide, centred. Below lg the columns stack, "Today" first, with
// the agenda inside it.

// The widest a column's content gets (960px), centred: the 13px rows and the reading panel stay
// scannable on a 3840 or 5120 screen, where a column is 1900 to 2500px wide.
const READABLE = "mx-auto w-full max-w-[60rem]";

// From this width (Tailwind's lg) Home has three columns and the agenda its own.
const WIDE = "(min-width: 1024px)";
function useWide() {
  const [wide, setWide] = useState(
    () => typeof matchMedia !== "undefined" && matchMedia(WIDE).matches,
  );
  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const query = matchMedia(WIDE);
    const change = () => setWide(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  return wide;
}

type Centre =
  | { kind: "today" }
  | { kind: "mail"; account: "outlook" | "gmail"; id: string }
  | { kind: "cleanup" }
  | { kind: "lanes" }
  | { kind: "note"; meeting: Meeting; noteId: string; join: Join | null }
  | { kind: "sort"; account: MailAccount };

// Today, which moves on at local midnight for a tab left open overnight. The same object while
// the day holds, so the queries keyed by it stay put.
function useToday(): Day {
  const [day, setDay] = useState(() => localDay(0));
  useEffect(() => {
    const timer = setInterval(() => {
      const now = localDay(0);
      setDay((d) => (d.day === now.day ? d : now));
    }, 60_000);
    return () => clearInterval(timer);
  }, []);
  return day;
}

export function HomePage() {
  const day = useToday();
  const wide = useWide();
  const outlook = useOutlookInbox();
  const gmail = useMail();
  const tasks = useTasks(day);
  const act = useObjectiveActions();
  const meet = useMeetingActions();
  const [center, setCentre] = useState<Centre>({ kind: "today" });
  const [error, setError] = useState<string | null>(null);
  const opened = center.kind === "mail" ? center : null;
  const thread = useThread(opened?.account === "gmail" ? opened.id : null);
  const message = useOutlookMessage(opened?.account === "outlook" ? opened.id : null);
  const profile = useMailProfile(center.kind === "cleanup");
  const data = useInboxData();

  const outlookItems = useMemo(
    () =>
      outlook.data && !isOff(outlook.data) ? outlook.data.messages.map(fromOutlook) : undefined,
    [outlook.data],
  );
  const gmailItems = useMemo(
    () => (gmail.data && !isOff(gmail.data) ? gmail.data.threads.map(fromGmail) : undefined),
    [gmail.data],
  );
  const linked = useMemo(
    () =>
      new Set(
        (tasks.data?.tasks ?? []).flatMap((t) =>
          t.source?.startsWith("mail:") && t.sourceKey ? [t.sourceKey] : [],
        ),
      ),
    [tasks.data],
  );

  const open = (m: Pick<MailItem, "account" | "id">) =>
    setCentre({ kind: "mail", account: m.account, id: m.id });
  const close = useCallback(() => {
    // The focus goes back to the row that opened the mail.
    if (opened) document.querySelector<HTMLElement>(`[data-thread="${opened.id}"]`)?.focus();
    setCentre({ kind: "today" });
  }, [opened]);
  const openNote = (m: Meeting, attendees: string[], join: Join | null = null) => {
    setError(null);
    meet
      .note(m.id, attendees)
      .then(({ meeting, noteId }) => setCentre({ kind: "note", meeting, noteId, join }))
      .catch((err) => setError(tx("Could not open the note: {error}", { error: errorText(err) })));
  };
  const toTask = (m: MailItem) => {
    setError(null);
    act
      .create(taskFromMail(m))
      .catch((err) =>
        setError(tx("Could not create the task: {error}", { error: errorText(err) })),
      );
  };
  // A Gmail thread opens by its id wherever it went; an Outlook mail only while it is in the
  // inbox this page read, since Mail's own id changes when it moves.
  const mailOf = (t: Task): MailLink => {
    if (!t.sourceKey) return null;
    if (t.source === "mail:gmail")
      return { open: () => open({ account: "gmail", id: t.sourceKey ?? "" }) };
    if (t.source !== "mail:outlook" || !outlookItems) return null;
    const m = outlookItems.find((o) => o.key === t.sourceKey);
    return m ? { open: () => open(m) } : "moved";
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <HomeBar />
      {error && (
        <InlineError className="border-b border-glass-line px-4 py-1 text-xs">{error}</InlineError>
      )}
      <AttentionStrip data={data} onLanes={() => setCentre({ kind: "lanes" })} />
      <div
        className={cn(
          "grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto p-3 lg:grid-cols-3 lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden",
        )}
      >
        {/* relative: what is drawn out of flow (sr-only) is clipped by this scroller, not the page.
            scroll-pb: a row reached by Tab stops above the sticky "New task", not under it, also
            with its chips or its error line under it (96px). */}
        <section
          aria-label={tx("Center")}
          className="surface-card scroll-shadows relative min-w-0 lg:scroll-pb-24 lg:overflow-y-auto"
        >
          <div
            className={cn(
              center.kind === "today" && "flex flex-col lg:min-h-full",
              // Three columns are narrow enough to read across; an open mail keeps its measure.
              ((center.kind === "today" && !wide) || center.kind === "mail") && READABLE,
            )}
          >
            {center.kind === "sort" ? (
              <ProposalView
                key={center.account}
                account={center.account}
                onClose={() => setCentre({ kind: "today" })}
              />
            ) : center.kind === "note" ? (
              <MeetingNoteView
                key={center.noteId}
                meeting={center.meeting}
                noteId={center.noteId}
                join={center.join}
                onBack={() => setCentre({ kind: "today" })}
              />
            ) : center.kind === "lanes" ? (
              <LanesView onClose={() => setCentre({ kind: "today" })} />
            ) : center.kind === "cleanup" ? (
              <CleanupView
                q={profile.q}
                onClose={() => setCentre({ kind: "today" })}
                onReload={profile.reload}
              />
            ) : center.kind === "mail" && center.account === "gmail" ? (
              <ThreadView key={center.id} q={thread} onClose={close} />
            ) : center.kind === "mail" ? (
              <ThreadView
                key={center.id}
                q={{ ...message, data: message.data && asThread(message.data) }}
                onClose={close}
                app="Mail"
                errorTitle={macTitle}
              />
            ) : (
              <>
                <TodayList day={day} mailOf={mailOf} onNote={openNote} agenda={!wide} />
                <div className="flex flex-col gap-5 px-4 pb-6">
                  {/* "My tickets" says its own failure with its Retry: said once, not twice. */}
                  <SourceLine
                    data={{ ...data, sources: data.sources.filter((s) => s.id !== "tickets") }}
                  />
                  <Since day={day} data={data} />
                  <MyTickets data={data} onLanes={() => setCentre({ kind: "lanes" })} />
                  <Reviews data={data} />
                </div>
              </>
            )}
          </div>
        </section>
        {wide && (
          <section
            aria-label={tx("Agenda column")}
            className="surface-card scroll-shadows relative flex min-w-0 flex-col px-4 pt-4 pb-4 lg:min-h-0 lg:overflow-y-auto"
          >
            <Agenda day={day} mailOf={mailOf} onNote={openNote} fill />
          </section>
        )}
        {/* Mail only: each inbox as tall as its rows, Personal up to half; when they do not fit,
            Work's list shrinks and scrolls on its own, and free height falls below them. */}
        <div className="surface-card scroll-shadows flex min-w-0 flex-col px-4 pt-4 pb-4 lg:min-h-0 lg:overflow-y-auto">
          <section
            aria-label={tx("Mail")}
            className={cn(!wide && READABLE, "flex flex-col gap-1 lg:min-h-0 lg:flex-1")}
          >
            <GroupHead as="h2" title={tx("Mail")} />
            <div className="flex flex-col gap-4 lg:min-h-0 lg:flex-1">
              <aside aria-label={tx("Work")} className="flex flex-col lg:min-h-0">
                <MailColumn
                  label={tx("Work")}
                  provider="Outlook"
                  q={outlook}
                  read={(d) => ({ items: d.messages.map(fromOutlook), total: d.total })}
                  open={opened?.account === "outlook" ? opened.id : null}
                  linked={linked}
                  onOpen={open}
                  onTask={toTask}
                  errorTitle={macTitle}
                  footer={
                    <SortActions
                      account="work"
                      newest={newestAt(outlookItems)}
                      onReview={() => setCentre({ kind: "sort", account: "work" })}
                    />
                  }
                />
              </aside>
              {/* shrink-0: only Work's list gives way, so an error card here never runs under
                  its footer. */}
              <aside
                aria-label={tx("Personal")}
                className="flex flex-col lg:max-h-[50%] lg:min-h-0 lg:shrink-0"
              >
                <MailColumn
                  label={tx("Personal")}
                  provider="Google"
                  q={gmail}
                  read={(d) => ({ items: d.threads.map(fromGmail), total: d.total })}
                  open={opened?.account === "gmail" ? opened.id : null}
                  linked={linked}
                  onOpen={open}
                  onTask={toTask}
                  footer={
                    <div className="flex flex-col gap-2">
                      <SortActions
                        account="personal"
                        newest={newestAt(gmailItems)}
                        onReview={() => setCentre({ kind: "sort", account: "personal" })}
                      />
                      <button
                        type="button"
                        className="btn-ghost self-start text-xs"
                        aria-pressed={center.kind === "cleanup"}
                        onClick={() => setCentre({ kind: "cleanup" })}
                      >
                        {tx("See your mail profile")}
                      </button>
                    </div>
                  }
                />
              </aside>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

// An Outlook mail as a thread of one, so one reader draws both accounts. `message:` opens it
// in Mail by its Message-ID.
function asThread(
  m: NonNullable<ReturnType<typeof useOutlookMessage>["data"]>,
): MailThreadFull | { disabled: true } {
  if (isOff(m)) return m;
  return {
    id: m.id,
    subject: m.subject,
    link: `message://${encodeURIComponent(`<${m.messageId}>`)}`,
    messages: [
      {
        id: m.id,
        from: m.from,
        to: m.to,
        cc: m.cc,
        at: m.at,
        body: m.body,
        truncated: m.truncated,
      },
    ],
  };
}

// "Ticket by ticket" in the center: the lanes, with the way back to "Today".
function LanesView({ onClose }: { onClose: () => void }) {
  useEscape(onClose);
  return (
    <div className="flex min-h-0 flex-col">
      <button
        type="button"
        className="btn-ghost mx-4 mt-3 self-start text-xs"
        onClick={onClose}
        title="Esc"
      >
        ← {tx("Back to Today")}
      </button>
      <TicketLanes />
    </div>
  );
}

// The newest mail in a column, so the categorizer starts on its own when one lands.
const newestAt = (items: MailItem[] | undefined) =>
  items?.reduce<string | null>((max, m) => (!max || m.at > max ? m.at : max), null) ?? null;
