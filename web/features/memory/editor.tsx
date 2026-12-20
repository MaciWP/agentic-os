import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ApiError, api, unwrap } from "../../api.ts";
import { createDrafts } from "../../drafts.ts";
import { t } from "../../i18n.ts";
import { ConfirmDialog, errorText } from "../../ui.tsx";
import { type Doc, deleteDoc, saveDoc, useInvalidateMemory } from "./queries.ts";

// Unsaved text by note, kept while the editor is closed: opening another note, switching to
// reading, or the page redrawing never drops it. A reload of the page asks first.
type Draft = { text: string; base: { body: string; mtime: number } };
const drafts = createDrafts<Draft>();
export const hasDraft = (id: string) => drafts.get(id) !== undefined;

// Edits a note of the user's, saving only over the version it opened. `onDeleted` says where to
// go once it is gone; by default the notes page.
export function Editor({ doc, onDeleted }: { doc: Doc; onDeleted?: () => void }) {
  const draft = drafts.get(doc.id);
  const [text, setText] = useState(draft?.text ?? doc.body);
  // The version on disk this text started from: what a save must still match.
  const [base, setBase] = useState(draft?.base ?? { body: doc.body, mtime: doc.mtime });
  const [status, setStatus] = useState<{ kind: "saved" | "stale" | "error"; text: string } | null>(
    null,
  );
  const [pending, setPending] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const client = useQueryClient();
  const invalidate = useInvalidateMemory();
  const navigate = useNavigate();
  const dirty = text !== base.body;
  useEffect(() => {
    drafts.keep(doc.id, dirty ? { text, base } : null);
  }, [doc.id, dirty, text, base]);

  async function save() {
    setPending(true);
    try {
      const { doc: saved } = await saveDoc(doc.id, text, base.mtime);
      setBase({ body: saved.body, mtime: saved.mtime });
      client.setQueryData(["memory", "doc", doc.id], { doc: saved });
      await invalidate();
      setStatus({ kind: "saved", text: t("Saved.") });
    } catch (err) {
      setStatus(
        err instanceof ApiError && err.code === "stale"
          ? {
              kind: "stale",
              text: t(
                "The note has changed on disk since you opened it. Copy your text and reload to see the new version.",
              ),
            }
          : { kind: "error", text: errorText(err) },
      );
    } finally {
      setPending(false);
    }
  }

  // Drops the user's text for the version on disk; offered only after a stale save.
  async function reload() {
    const fresh = await client.fetchQuery({
      queryKey: ["memory", "doc", doc.id],
      queryFn: async () => unwrap(await api.api.memory.doc.$get({ query: { id: doc.id } })),
    });
    setText(fresh.doc.body);
    setBase({ body: fresh.doc.body, mtime: fresh.doc.mtime });
    setStatus(null);
  }

  async function remove() {
    setPending(true);
    try {
      await deleteDoc(doc.id, base.mtime, base.body);
      drafts.keep(doc.id, null);
      await invalidate();
      if (onDeleted) onDeleted();
      else await navigate({ to: "/docs", search: {} });
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
      setPending(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <textarea
        aria-label={t("Content")}
        className="glass-input min-h-[50vh] flex-1 resize-none p-3.5 font-mono text-ui leading-relaxed"
        value={text}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          if (status?.kind === "saved") setStatus(null);
        }}
      />
      {status && (
        <p
          role={status.kind === "saved" ? "status" : "alert"}
          className={`text-xs ${status.kind === "saved" ? "text-ok" : "text-bad"}`}
        >
          {status.text}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary" disabled={pending} onClick={save}>
          {pending ? t("Saving…") : t("Save")}
        </button>
        {status?.kind === "stale" && (
          <button type="button" className="btn" onClick={reload}>
            {t("Reload")}
          </button>
        )}
        {dirty && <span className="self-center text-xs text-ink-2">{t("Unsaved changes")}</span>}
        <span className="ml-auto flex gap-2">
          <button
            type="button"
            className="btn"
            disabled={pending}
            onClick={() => setConfirmDelete(true)}
          >
            {t("Delete")}
          </button>
        </span>
      </div>
      {confirmDelete && (
        <ConfirmDialog
          title={t("Delete")}
          body={t("Delete “{title}” permanently?", { title: doc.title })}
          confirmLabel={t("Delete permanently")}
          danger
          onConfirm={() => {
            void remove();
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}
