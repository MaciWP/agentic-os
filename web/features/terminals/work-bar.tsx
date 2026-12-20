import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  type BarButton,
  FRONTMATTER,
  frontmatterFields,
  PROMPT_VARIABLES,
  variablesIn,
  withBody,
  withField,
} from "../../../shared/work-bar.ts";
import { t as tr } from "../../i18n.ts";
import { errorText, Modal } from "../../ui.tsx";
import { type Doc, saveDoc, useInvalidateMemory, useMemoryDoc } from "../memory/queries.ts";

const FIELD = "glass-input w-full min-w-0 px-3 py-2 text-ui";

// The rituals are the saved prompts marked "On the bar"; each tile offers them (TurnReplies).
// A ritual opened from a tile's ritual menu: what it sends, edited in place. The button's name, its
// description and the text are saved back to the saved prompt, the rest of its frontmatter
// kept; a file changed since it was read is refused (409 stale), so nothing is lost.
export function RitualEditor({ button, onClose }: { button: BarButton; onClose: () => void }) {
  const doc = useMemoryDoc(button.id);
  const loaded = doc.data?.doc;
  return (
    <Modal title={tr("Ritual “{name}”", { name: button.label ?? button.title })} onClose={onClose}>
      {doc.isError ? (
        <p className="p-4 text-ui text-bad">
          {tr("Could not read the prompt.")}{" "}
          <button type="button" className="btn" onClick={() => doc.refetch()}>
            {tr("Retry")}
          </button>
        </p>
      ) : loaded ? (
        <RitualForm key={loaded.mtime} doc={loaded} onClose={onClose} />
      ) : (
        <p className="p-4 text-ui text-ink-2">{tr("Loading…")}</p>
      )}
    </Modal>
  );
}

function RitualForm({ doc, onClose }: { doc: Doc; onClose: () => void }) {
  const invalidate = useInvalidateMemory();
  const fields = Object.fromEntries(frontmatterFields(doc.body));
  const [label, setLabel] = useState(fields.label ?? "");
  const [description, setDescription] = useState(fields.description ?? "");
  const [body, setBody] = useState(doc.body.replace(FRONTMATTER, ""));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  // The cursor starts at the end, where something added most often goes.
  useEffect(() => {
    const end = text.current?.value.length ?? 0;
    text.current?.setSelectionRange(end, end);
  }, []);
  const used = variablesIn(body);
  const changed =
    label !== (fields.label ?? "") ||
    description !== (fields.description ?? "") ||
    body !== doc.body.replace(FRONTMATTER, "");
  // A variable goes in at the cursor, as the drop will fill it.
  const insert = (name: string) => {
    const el = text.current;
    const at = el?.selectionStart ?? body.length;
    const to = el?.selectionEnd ?? at;
    const token = `{{${name}}}`;
    setBody(body.slice(0, at) + token + body.slice(to));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };
  const save = async () => {
    setPending(true);
    try {
      let next = withField(doc.body, "label", label);
      next = withField(next, "description", description);
      await saveDoc(doc.id, withBody(next, body), doc.mtime);
      await invalidate();
      onClose();
    } catch (err) {
      setError(errorText(err));
      setPending(false);
    }
  };
  return (
    <form
      className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4 text-ui"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="text-xs text-ink-2">{tr("Button name")}</span>
        <input
          className={FIELD}
          value={label}
          maxLength={40}
          placeholder={doc.title}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-ink-2">{tr("What it does")}</span>
        <input
          className={FIELD}
          value={description}
          placeholder={tr("One line for the tooltip")}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-ink-2">{tr("What is sent to the agent")}</span>
        <textarea
          ref={text}
          data-autofocus
          className={`${FIELD} min-h-48 resize-y font-mono text-xs leading-relaxed`}
          rows={12}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-ink-2">{tr("Add terminal data:")}</span>
        {PROMPT_VARIABLES.map((v) => (
          <button
            key={v}
            type="button"
            className={`pill h-6 px-2 font-mono text-2xs ${used.includes(v) ? "border-primary text-primary" : "text-ink-2"}`}
            title={tr("Inserts {token}: when sent it is replaced by {what}", {
              token: `{{${v}}}`,
              what: VARIABLE_TEXT[v],
            })}
            onClick={() => insert(v)}
          >
            {`{{${v}}}`}
          </button>
        ))}
      </div>
      {error && <p className="text-xs text-bad">{error}</p>}
      <div className="flex items-center gap-2">
        <Link to="/docs" search={{ id: doc.id }} className="btn-ghost text-xs">
          {tr("Open in Prompts")}
        </Link>
        <button type="button" className="btn ml-auto" onClick={onClose}>
          {tr("Cancel")}
        </button>
        <button type="submit" className="btn btn-primary" disabled={!changed || pending}>
          {pending ? tr("Saving…") : tr("Save")}
        </button>
      </div>
    </form>
  );
}

const VARIABLE_TEXT: Record<(typeof PROMPT_VARIABLES)[number], string> = {
  ticket: tr("the terminal's ticket"),
  objective: tr("its goal"),
  branch: tr("its folder's branch"),
  cwd: tr("its folder"),
  location: tr("its location"),
};
