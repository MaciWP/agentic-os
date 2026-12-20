import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { Meeting } from "../../../shared/meetings.ts";
import { clockTime } from "../../format.ts";
import { plural, t } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { ErrorState, errorText, InlineError, SkeletonRows } from "../../ui.tsx";
import { Editor } from "../memory/editor.tsx";
import { docQuery, useMemoryDoc } from "../memory/queries.ts";
import { tasksBySource, useObjectiveActions, useTasksBySource } from "../objectives/queries.ts";
import { useMeetingActions } from "../today/queries.ts";
import { checklist, noteSource, pendingLines, tasksFromNote } from "./today-model.ts";

// A meeting's note in Home's center (one Markdown note in Notes per meeting), with the two
// things a meeting ends in: its `- [ ]` lines passed to tasks, and its close. Closing with
// lines not passed asks first and lets the user close anyway.

export const SOURCE_NAME = { google: "Google", outlook: "Outlook" } as const;

// Where a meeting is joined: its video call (`meet`), or else its event's own page.
export type Join = { href: string; meet: boolean };

export function MeetingNoteView({
  meeting,
  noteId,
  join = null,
  onBack,
}: {
  meeting: Meeting;
  noteId: string;
  // The block on the line carries no actions, so its link is offered here.
  join?: Join | null;
  onBack: () => void;
}) {
  const doc = useMemoryDoc(noteId);
  const made = useTasksBySource(noteSource(meeting.id));
  const act = useObjectiveActions();
  const meet = useMeetingActions();
  const [closed, setClosed] = useState(meeting.closedAt !== null);
  const [warn, setWarn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // Read from the saved note: a line typed and not saved yet is not counted.
  const pending =
    doc.data && made.data ? pendingLines(checklist(doc.data.doc.body), made.data.tasks) : [];

  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      const done = await fn();
      if (done) setMessage({ ok: true, text: done });
    } catch (err) {
      setMessage({ ok: false, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const pass = async () => {
    const { tasks } = await act.createMany(tasksFromNote(meeting.id, pending));
    return plural(tasks.length, {
      one: "{n} task moved to Today.",
      other: "{n} tasks moved to Today.",
    });
  };
  const close = async () => {
    await meet.close(meeting.id);
    setClosed(true);
    setWarn(false);
    return t("Meeting closed.");
  };

  const start = new Date(meeting.start);
  return (
    <article
      aria-label={t("Note for {title}", { title: meeting.title ?? t("the meeting") })}
      className="mx-auto flex w-full max-w-[760px] flex-col gap-3 px-5 py-5 md:px-8"
    >
      <div className="flex items-center gap-2 text-xs text-ink-2">
        <button type="button" className="btn-ghost -ml-2" onClick={onBack}>
          ← {t("Back to Today")}
        </button>
      </div>
      <header>
        <h1
          data-i18n={meeting.title ? "server" : undefined}
          className="text-xl leading-7 font-semibold text-balance"
        >
          {meeting.title ?? t("(untitled)")}
        </h1>
        <p className="text-xs text-ink-2">
          {start.toLocaleDateString(LOCALE, { weekday: "long", day: "numeric", month: "long" })}
          {!meeting.allDay && ` · ${clockTime(meeting.start)}–${clockTime(meeting.end)}`} ·{" "}
          {SOURCE_NAME[meeting.source]}
          {closed && <> · {t("closed", { ctx: "meeting" })}</>}
        </p>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        {join && (
          <a href={join.href} target="_blank" rel="noreferrer" className="btn text-xs">
            {join.meet ? t("Join") : t("Open in calendar")}
          </a>
        )}
        <button
          type="button"
          className="btn text-xs"
          disabled={busy || pending.length === 0}
          title={t("Reads the saved version of the note")}
          onClick={() => run(pass)}
        >
          {pending.length === 0
            ? t("Nothing to move to tasks")
            : t("Move {n} to tasks", { n: pending.length })}
        </button>
        {closed ? (
          <button
            type="button"
            className="btn-ghost text-xs"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await meet.reopen(meeting.id);
                setClosed(false);
                return t("Meeting reopened.");
              })
            }
          >
            {t("Reopen meeting")}
          </button>
        ) : (
          <button
            type="button"
            className="btn-ghost text-xs"
            disabled={busy}
            onClick={() => (pending.length > 0 ? setWarn(true) : run(close))}
          >
            {t("Close meeting")}
          </button>
        )}
      </div>
      {warn && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-warn">
            {plural(pending.length, {
              one: "{n} line not yet moved to tasks.",
              other: "{n} lines not yet moved to tasks.",
            })}
          </span>
          <button
            type="button"
            className="btn text-xs"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const passed = await pass();
                await close();
                return t("{passed} Meeting closed.", { passed });
              })
            }
          >
            {t("Move and close")}
          </button>
          <button
            type="button"
            className="btn-ghost text-xs"
            disabled={busy}
            onClick={() => run(close)}
          >
            {t("Close anyway")}
          </button>
          <button type="button" className="btn-ghost text-xs" onClick={() => setWarn(false)}>
            {t("Cancel")}
          </button>
        </div>
      )}
      {message &&
        (message.ok ? (
          <p role="status" className="text-xs text-ok">
            {message.text}
          </p>
        ) : (
          <InlineError className="text-xs">{message.text}</InlineError>
        ))}
      {doc.isPending ? (
        <SkeletonRows count={6} />
      ) : doc.isError ? (
        <ErrorState error={doc.error} onRetry={() => doc.refetch()} />
      ) : (
        <Editor key={doc.data.doc.id} doc={doc.data.doc} onDeleted={onBack} />
      )}
      {made.isError && (
        <InlineError className="text-xs">
          {t("Could not read the tasks of this meeting: {error}", { error: errorText(made.error) })}
        </InlineError>
      )}
    </article>
  );
}

// "Notes" and "Close" on a meeting's row in "Today". Closing a meeting whose note still has
// lines not passed to tasks says so first, and lets the user open the note or close anyway.
export function MeetingActions({
  meeting,
  title,
  onNote,
  run,
}: {
  meeting: Meeting;
  title: string;
  onNote: () => void;
  run: (p: Promise<unknown>) => void;
}) {
  const client = useQueryClient();
  const meet = useMeetingActions();
  const [left, setLeft] = useState<number | null>(null);
  const closed = meeting.closedAt !== null;

  // Lines of the note not passed yet; a note that cannot be read holds nothing back.
  const pendingOf = async () => {
    if (!meeting.noteId) return 0;
    try {
      const [doc, made] = await Promise.all([
        client.fetchQuery(docQuery(meeting.noteId)),
        client.fetchQuery(tasksBySource(noteSource(meeting.id))),
      ]);
      return pendingLines(checklist(doc.doc.body), made.tasks).length;
    } catch {
      return 0;
    }
  };

  if (left !== null)
    return (
      // Wraps where the row is too narrow for its three parts: the row grows, nothing is cut.
      <span role="status" className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
        <span className="text-warn">{t("{n} not moved", { n: left })}</span>
        <button type="button" className="btn-ghost text-xs" onClick={onNote}>
          {t("Open note")}
        </button>
        <button
          type="button"
          className="btn-ghost text-xs"
          onClick={() => {
            setLeft(null);
            run(meet.close(meeting.id));
          }}
        >
          {t("Close anyway")}
        </button>
      </span>
    );
  return (
    <span className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        className="btn-ghost text-xs"
        aria-label={t("Notes for {title}", { title })}
        onClick={onNote}
      >
        {meeting.noteId ? t("Note") : t("Notes")}
      </button>
      <button
        type="button"
        className="btn-ghost text-xs"
        aria-label={closed ? t("Reopen {title}", { title }) : t("Close {title}", { title })}
        onClick={() =>
          closed
            ? run(meet.reopen(meeting.id))
            : run(
                pendingOf().then(async (n) => {
                  if (n > 0) setLeft(n);
                  else await meet.close(meeting.id);
                }),
              )
        }
      >
        {closed ? t("Reopen") : t("Close")}
      </button>
    </span>
  );
}
