import { useId, useState } from "react";
import type { Meeting } from "../../../shared/meetings.ts";
import type { Task } from "../../../shared/objectives.ts";
import { t } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { LOCALE } from "../../locale.ts";
import { ErrorState, errorText, GroupHead, InlineError, SkeletonRows } from "../../ui.tsx";
import { useMemoryDoc } from "../memory/queries.ts";
import { useObjectiveActions, useTasksBySource } from "../objectives/queries.ts";
import { useMeetingActions, useOpenMeetings } from "../today/queries.ts";
import { useRecordings } from "../transcripts/queries.ts";
import { Review, STATUS } from "../transcripts/tile.tsx";
import { MeetingActions, SOURCE_NAME } from "./meeting-note.tsx";
import { type MailLink, type Run, TaskItem } from "./task-row.tsx";
import {
  checklist,
  type Day,
  noteSource,
  pendingLines,
  type TaskRow,
  tasksFromNote,
} from "./today-model.ts";

// What earlier days left, under today's tasks: overdue tasks and meetings never closed. A
// meeting opens in place to what it ended in: the review of its recording (summary, proposals
// to accept or dismiss) or, with no recording, the open lines of its note, to add as tasks.

type Recording = {
  id: string;
  meetingId: number | null;
  status: string;
  error: string | null;
  createdAt: string;
};

type Known = "pending" | "error" | "success";

const shortDay = (iso: string) =>
  new Intl.DateTimeFormat(LOCALE, { weekday: "short", day: "numeric", month: "short" }).format(
    new Date(iso),
  );

// Show the newest unclosed meetings by default so a backlog of old standups never buries
// today's tasks, tickets and reviews (Von Restorff / Hick, A6).
const RECENT_MEETINGS = 5;

export function CarriedOver({
  day,
  overdue,
  mailOf,
  run,
  onNote,
}: {
  day: Day;
  overdue: TaskRow[];
  mailOf: (task: Task) => MailLink;
  run: Run;
  onNote: (m: Meeting) => void;
}) {
  const earlier = useOpenMeetings(day.from);
  const meet = useMeetingActions();
  const meetings = earlier.data?.meetings ?? [];
  const [allMeetings, setAllMeetings] = useState(false);
  const hiddenCount = allMeetings ? 0 : Math.max(0, meetings.length - RECENT_MEETINGS);
  const shownMeetings = hiddenCount > 0 ? meetings.slice(-RECENT_MEETINGS) : meetings;
  const recordings = useRecordings(meetings.length > 0);
  const head = useId();
  if (overdue.length === 0 && meetings.length === 0 && !earlier.isError) return null;
  return (
    <section aria-labelledby={head} className="mt-2 flex flex-col">
      <GroupHead
        id={head}
        title={t("Carried over")}
        count={overdue.length + meetings.length}
        action={
          meetings.length > 1 && (
            <button
              type="button"
              className="btn-ghost text-xs"
              onClick={() => run(meet.closeBefore(day.from))}
            >
              {t("Close those from earlier days")}
            </button>
          )
        }
      />
      {earlier.isError && <ErrorState error={earlier.error} onRetry={() => earlier.refetch()} />}
      {recordings.isError && (
        <InlineError className="px-1 text-xs">
          {t("Could not read the recordings: {error}", { error: errorText(recordings.error) })}
        </InlineError>
      )}
      {meetings.length > RECENT_MEETINGS && (
        <button
          type="button"
          className="btn-ghost my-0.5 self-start text-xs text-ink-2"
          aria-expanded={allMeetings}
          onClick={() => setAllMeetings((v) => !v)}
        >
          {allMeetings ? t("Show fewer") : t("Show {n} earlier meetings", { n: hiddenCount })}
        </button>
      )}
      <ol className="flex flex-col">
        {shownMeetings.map((m) => (
          <MeetingRow
            key={m.id}
            meeting={m}
            recording={latest(recordings.data?.recordings, m.id)}
            known={recordings.status}
            run={run}
            onNote={() => onNote(m)}
          />
        ))}
        {overdue.map((r) => (
          <TaskItem key={r.key} r={r} day={day} mail={mailOf(r.task)} run={run} />
        ))}
      </ol>
    </section>
  );
}

// The meeting's newest recording, or null when it has none.
export function latest(list: Recording[] | undefined, meetingId: number): Recording | null {
  return (
    (list ?? [])
      .filter((r) => r.meetingId === meetingId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
  );
}

function MeetingRow({
  meeting: m,
  recording,
  known,
  run,
  onNote,
}: {
  meeting: Meeting;
  recording: Recording | null;
  // Whether the recordings were read: until then a note's lines are not offered, since a
  // recording found later would offer the same work twice.
  known: Known;
  run: Run;
  onNote: () => void;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const title = m.title ?? t("(untitled)");
  const opens = recording !== null || m.noteId !== null;
  const head = (
    <>
      <Icon
        name="chevron"
        size={14}
        className={cn(
          "shrink-0 text-ink-2 transition-transform duration-150 ease-out",
          open && "rotate-90",
          !opens && "invisible",
        )}
      />
      <Icon name="today" size={14} className="shrink-0 text-ink-2" />
      <span
        className="min-w-0 flex-1 truncate"
        title={t("{title} · {day} · {source}", {
          title,
          day: shortDay(m.start),
          source: SOURCE_NAME[m.source],
        })}
      >
        <span data-i18n={m.title ? "server" : undefined} className="font-medium">
          {title}
        </span>
        <span className="text-xs text-ink-2">
          {" "}
          · {shortDay(m.start)} · {SOURCE_NAME[m.source]}
        </span>
      </span>
    </>
  );
  return (
    <li className="flex flex-col">
      <div className="group flex min-h-8 items-center gap-2 rounded-md px-2 text-sm hover:bg-[var(--hover)]">
        {opens ? (
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-primary"
            aria-expanded={open}
            aria-controls={panel}
            onClick={() => setOpen(!open)}
          >
            {head}
          </button>
        ) : (
          <span className="flex min-w-0 flex-1 items-center gap-2">{head}</span>
        )}
        <MeetingActions meeting={m} title={title} onNote={onNote} run={run} />
      </div>
      {open && (
        <div
          id={panel}
          className="mb-2 ml-8 rounded-md border border-line bg-panel px-3 py-2 text-xs"
        >
          <MeetingDetail meeting={m} recording={recording} known={known} run={run} />
        </div>
      )}
    </li>
  );
}

// What a meeting ended in, from its real sources only: never a summary of our own.
export function MeetingDetail({
  meeting,
  recording,
  known,
  run,
}: {
  meeting: Meeting;
  recording: Recording | null;
  known: Known;
  run: Run;
}) {
  if (recording?.status === "ready") return <Review id={recording.id} />;
  if (recording?.status === "failed")
    return <InlineError>{recording.error ?? t("The recording failed.")}</InlineError>;
  if (recording)
    return (
      <p className="text-ink-2">
        {t("Recording: {status}", { status: STATUS[recording.status] ?? recording.status })}
      </p>
    );
  if (known === "pending") return <SkeletonRows count={2} />;
  if (known === "error")
    return (
      <p className="text-ink-2">{t("The note's lines show once the recordings can be read.")}</p>
    );
  if (meeting.noteId) return <NoteLines meeting={meeting} noteId={meeting.noteId} run={run} />;
  return null;
}

// The note's `- [ ]` lines not made into tasks yet, each one added on its own or all at once.
function NoteLines({ meeting, noteId, run }: { meeting: Meeting; noteId: string; run: Run }) {
  const doc = useMemoryDoc(noteId);
  const made = useTasksBySource(noteSource(meeting.id));
  const act = useObjectiveActions();
  const [busy, setBusy] = useState(false);
  if (doc.isPending || made.isPending) return <SkeletonRows count={2} />;
  if (doc.isError) return <ErrorState error={doc.error} onRetry={() => doc.refetch()} />;
  if (made.isError) return <ErrorState error={made.error} onRetry={() => made.refetch()} />;
  const pending = pendingLines(checklist(doc.data.doc.body), made.data.tasks);
  const add = (lines: string[]) => {
    setBusy(true);
    run(act.createMany(tasksFromNote(meeting.id, lines)).finally(() => setBusy(false)));
  };
  if (pending.length === 0)
    return <p className="text-ink-2">{t("No open lines left in the note.")}</p>;
  return (
    <section aria-label={t("From the note")} className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 font-semibold text-ink">{t("From the note")}</h3>
        {pending.length > 1 && (
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => add(pending)}>
            {t("Add all as tasks")}
          </button>
        )}
      </div>
      <ul className="flex flex-col gap-1">
        {pending.map((line) => (
          <li
            key={line}
            className="flex items-center gap-2 rounded-sm border border-line px-2 py-1 text-ui"
          >
            <span className="min-w-0 flex-1">{line}</span>
            <button
              type="button"
              className="btn shrink-0 text-xs"
              aria-label={t("Add as task: {line}", { line })}
              disabled={busy}
              onClick={() => add([line])}
            >
              {t("Add as task")}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
