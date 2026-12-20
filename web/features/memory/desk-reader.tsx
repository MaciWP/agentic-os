import { useState } from "react";
import { barOf, withBar } from "../../../shared/work-bar.ts";
import { ApiError } from "../../api.ts";
import { t as tx } from "../../i18n.ts";
import { ErrorState, errorText, InlineError, SkeletonRows, StaleNotice } from "../../ui.tsx";
import { Related } from "./desk-lists.tsx";
import { ago } from "./desk-model.ts";
import { TicketMark } from "./desk-rail.tsx";
import type { Tk } from "./desk-tickets.ts";
import { Editor, hasDraft } from "./editor.tsx";
import { withoutTitle } from "./journal.ts";
import { SOURCE_LABEL } from "./panel.tsx";
import { Prose } from "./prose.tsx";
import { type Doc, saveDoc, useInvalidateMemory, useMemoryDoc } from "./queries.ts";

// A note that is just its heading opens in the editor: there is nothing to read yet.
export const isEmptyNote = (d: Doc) =>
  d.writable && d.body.replace(/^#[^\n]*\n?/, "").trim() === "";

// A saved prompt among the rituals every tile offers, or out of them: rewrites its `bar:` field on disk. A
// file changed since it was read is refused (409 stale), so nothing is lost.
function BarToggle({ doc }: { doc: Doc }) {
  const invalidate = useInvalidateMemory();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = barOf(doc.body).bar;
  return (
    <button
      type="button"
      className={`btn ${error ? "text-bad" : ""}`}
      aria-pressed={on}
      disabled={pending}
      title={error ?? (on ? tx("Remove it from the Deck’s bar") : tx("Put it on the Deck’s bar"))}
      onClick={async () => {
        setPending(true);
        try {
          await saveDoc(doc.id, withBar(doc.body, !on), doc.mtime);
          setError(null);
          await invalidate();
        } catch (err) {
          setError(errorText(err));
        } finally {
          setPending(false);
        }
      }}
    >
      {on ? tx("On the bar ✓") : tx("On the bar")}
    </button>
  );
}

export function Reader({
  id,
  tk,
  now,
  editing,
  setEditing,
  onTicket,
  onOpen,
  hasDocs,
}: {
  id: string | undefined;
  tk: Tk;
  now: number;
  editing: boolean;
  setEditing: (on: boolean) => void;
  onTicket: (k: string) => void;
  onOpen: (id: string | null) => void;
  hasDocs: boolean;
}) {
  const q = useMemoryDoc(id ?? "");
  if (!id)
    return (
      <p className="grid h-full place-items-center text-ui text-ink-2">
        {hasDocs
          ? tx("Pick a note, or move with j and k.")
          : tx("What you write shows up here, already formatted.")}
      </p>
    );
  if (!q.data) {
    if (q.isPending) return <SkeletonRows count={6} />;
    if (q.error instanceof ApiError && q.error.status === 404)
      return <InlineError>{tx("That note no longer exists or cannot be opened.")}</InlineError>;
    return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  }
  const doc = q.data.doc;
  const keys = tk.in(doc);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* A failed background refetch keeps the open note, so unsaved text survives. */}
      {q.isError && (
        <StaleNotice error={q.error} className="mb-4">
          {tx("Could not check whether the note has changed")}
        </StaleNotice>
      )}
      <header className="flex flex-col gap-2 pb-6">
        <div className="flex items-start gap-3">
          <p
            className="min-w-0 truncate pt-1 text-xs text-ink-2"
            title={tx("{source} · {path} · {ago}", {
              source: SOURCE_LABEL[doc.source],
              path: doc.rel,
              ago: ago(doc, now),
            })}
          >
            {SOURCE_LABEL[doc.source]} ·{" "}
            <span data-i18n="server" className="font-mono">
              {doc.rel}
            </span>{" "}
            · {ago(doc, now)}
          </p>
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {doc.writable && !editing && hasDraft(doc.id) && (
              <span className="pill text-warn" title={tx("Press Edit to recover them")}>
                {tx("Unsaved changes")}
              </span>
            )}
            {doc.writable && doc.source === "prompts" && !editing && <BarToggle doc={doc} />}
            {doc.writable ? (
              <button
                type="button"
                className="btn"
                aria-pressed={editing}
                onClick={() => setEditing(!editing)}
                title={tx("Shortcut: e")}
              >
                {editing ? tx("Read") : tx("Edit")}
              </button>
            ) : (
              <span
                className="pill text-ink-2"
                title={tx("This is harness memory: the app shows it but never changes it")}
              >
                {tx("Read only")}
              </span>
            )}
          </span>
        </div>
        <h1
          data-i18n="server"
          title={doc.title}
          className="line-clamp-3 text-xl leading-7 font-semibold text-balance"
        >
          {doc.title}
        </h1>
        {doc.description && (
          <p data-i18n="server" className="text-ui text-ink-2">
            {doc.description}
          </p>
        )}
        {keys.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {keys.map((k) => {
              const t = tk.of(k);
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => onTicket(k)}
                  title={tx("See the notes of {key}", { key: k })}
                  className="flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs hover:bg-[var(--hover)]"
                >
                  <TicketMark k={k} t={t} />
                  <span data-i18n="server" className="shrink-0 font-mono whitespace-nowrap">
                    {k}
                  </span>
                  <span
                    data-i18n={t ? "server" : undefined}
                    className="truncate text-ink-2"
                    title={t ? `${t.status.name} · ${t.summary}` : tk.absent}
                  >
                    {t ? `${t.status.name} · ${t.summary}` : tk.absent}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </header>
      {editing && doc.writable ? (
        // Its own block, so the editor keeps its full height above the related notes.
        <div className="flex flex-col">
          <Editor key={doc.id} doc={doc} onDeleted={() => onOpen(null)} />
        </div>
      ) : (
        <Prose text={withoutTitle(doc.body, doc.title)} />
      )}
      <Related doc={doc} keys={keys} tk={tk} now={now} onOpen={onOpen} />
    </div>
  );
}
