import { type FormEvent, type Ref, useState } from "react";
import { t } from "../../i18n.ts";
import { errorText, InlineError } from "../../ui.tsx";
import type { Tk } from "./desk-tickets.ts";
import { captureTarget, entryLine } from "./journal.ts";
import { appendToNote, useInvalidateMemory } from "./queries.ts";

export function SearchBox({
  q,
  onSearch,
  ref,
}: {
  q: string;
  onSearch: (q: string) => void;
  ref?: Ref<HTMLInputElement>;
}) {
  return (
    <input
      ref={ref}
      type="search"
      aria-label={t("Search notes and memory")}
      className="btn h-8 min-w-0 flex-1 basis-40 md:max-w-80"
      placeholder={t("Search notes  /")}
      value={q}
      onChange={(e) => onSearch(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.currentTarget.blur();
      }}
    />
  );
}

// Quick note: one line, written at once. A line naming one of the user's tickets goes to that
// ticket's note, so it is listed under the ticket; any other line goes to the day's note.
export function Capture({ tk, onOpen }: { tk: Tk; onOpen: (id: string) => void }) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<
    { kind: "ok"; text: string; id: string } | { kind: "error"; text: string } | null
  >(null);
  const invalidate = useInvalidateMemory();
  const target = captureTarget(text, tk.projects, (k) => tk.of(k)?.summary, Date.now());
  // The note's own name: the ticket's note, or the day's ("Journal 2026-10-26").
  const where = target.key ? t("the {key} note", { key: target.key }) : target.name;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || pending) return;
    setPending(true);
    setResult(null);
    try {
      const doc = await appendToNote(target.name, target.title, entryLine(Date.now(), text));
      await invalidate();
      setText("");
      setResult({ kind: "ok", text: t("Added to {where}.", { where }), id: doc.id });
    } catch (err) {
      setResult({ kind: "error", text: t("Not saved: {error}", { error: errorText(err) }) });
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-1">
      <input
        aria-label={t("Quick note")}
        className="h-9 w-full rounded-md border border-line bg-panel px-3 text-sm placeholder:text-ink-2 focus-visible:border-ink-2 focus-visible:outline-none"
        placeholder={
          tk.projects.size > 0
            ? t("Quick note · name {project}-123 to file it under the ticket", {
                project: String([...tk.projects][0]),
              })
            : t("Quick note")
        }
        value={text}
        maxLength={500}
        disabled={pending}
        onChange={(e) => {
          setText(e.target.value);
          setResult(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") e.currentTarget.blur();
        }}
      />
      {text.trim() && !result && (
        <p className="px-1 text-2xs text-ink-2">
          {pending ? t("Saving…") : t("Enter adds it to {where}", { where })}
        </p>
      )}
      {result?.kind === "ok" && (
        <p role="status" className="flex items-center gap-2 px-1 text-2xs text-ok">
          {result.text}
          <button type="button" className="btn-ghost text-2xs" onClick={() => onOpen(result.id)}>
            {t("Open")}
          </button>
        </p>
      )}
      {result?.kind === "error" && (
        <InlineError className="px-1 text-2xs">{result.text}</InlineError>
      )}
    </form>
  );
}
