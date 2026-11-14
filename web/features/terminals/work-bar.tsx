import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type BarButton,
  FRONTMATTER,
  frontmatterFields,
  PROMPT_VARIABLES,
  variablesIn,
  withBody,
  withField,
} from "../../../shared/work-bar.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover.tsx";
import { Icon } from "../../icons.tsx";
import { errorText, Modal } from "../../ui.tsx";
import { field } from "../coordination/queries.ts";
import {
  type Doc,
  saveDoc,
  useInvalidateMemory,
  useMemoryDoc,
  useWorkBar,
} from "../memory/queries.ts";
import { startBring } from "./bring.ts";

// A ritual opened from the bar: what it sends, edited in place. The button's name, its
// description and the text are saved back to the saved prompt, the rest of its frontmatter
// kept; a file changed since it was read is refused (409 stale), so nothing is lost.
function RitualEditor({ button, onClose }: { button: BarButton; onClose: () => void }) {
  const doc = useMemoryDoc(button.id);
  const loaded = doc.data?.doc;
  return (
    <Modal title={`Ritual “${button.label ?? button.title}”`} onClose={onClose}>
      {doc.isError ? (
        <p className="p-4 text-[13px] text-bad">
          Could not read the prompt.{" "}
          <button type="button" className="btn" onClick={() => doc.refetch()}>
            Retry
          </button>
        </p>
      ) : loaded ? (
        <RitualForm key={loaded.mtime} doc={loaded} onClose={onClose} />
      ) : (
        <p className="p-4 text-[13px] text-ink-2">Loading…</p>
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
      className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4 text-[13px]"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="text-[12px] text-ink-2">Button name</span>
        <input
          className={field}
          value={label}
          maxLength={40}
          placeholder={doc.title}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-[12px] text-ink-2">What it does</span>
        <input
          className={field}
          value={description}
          placeholder="One line for the tooltip"
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-[12px] text-ink-2">What is sent to the agent</span>
        <textarea
          ref={text}
          data-autofocus
          className={`${field} min-h-48 resize-y font-mono text-[12px] leading-relaxed`}
          rows={12}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[12px] text-ink-2">Add terminal data:</span>
        {PROMPT_VARIABLES.map((v) => (
          <button
            key={v}
            type="button"
            className={`pill h-6 px-2 font-mono text-[11px] ${used.includes(v) ? "border-primary text-primary" : "text-ink-2"}`}
            title={`Inserts {{${v}}}: when sent it is replaced by ${VARIABLE_TEXT[v]}`}
            onClick={() => insert(v)}
          >
            {`{{${v}}}`}
          </button>
        ))}
      </div>
      {error && <p className="text-[12px] text-bad">{error}</p>}
      <div className="flex items-center gap-2">
        <Link to="/docs" search={{ id: doc.id }} className="btn-ghost text-[12px]">
          Open in Prompts
        </Link>
        <button type="button" className="btn ml-auto" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={!changed || pending}>
          {pending ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}

const VARIABLE_TEXT: Record<(typeof PROMPT_VARIABLES)[number], string> = {
  ticket: "the terminal's ticket",
  objective: "its goal",
  branch: "its folder's branch",
  cwd: "its folder",
  location: "its location",
};

// One ritual as a borderless chip. Dragged onto an agent's tile it is sent there with its
// ticket, objective and branch filled in; a double click, or Enter or Space (detail 0), shows
// what it sends. One click does nothing, so grabbing it to drag never opens it.
function RitualChip({
  button: b,
  onOpen,
  onDragEnd,
}: {
  button: BarButton;
  onOpen: (b: BarButton) => void;
  onDragEnd?: () => void;
}) {
  return (
    <button
      type="button"
      draggable
      onDragStart={startBring({ prompt: b.id })}
      onDragEnd={onDragEnd}
      onClick={(e) => {
        if (e.detail === 0 || e.detail === 2) onOpen(b);
      }}
      aria-label={`Ritual ${b.label ?? b.title}: double click or Enter to view and edit what it sends`}
      title={`${b.description ?? b.title}. Double click to view and edit what it sends; drag it to a free agent to send it.`}
      className="group/chip inline-flex h-7 max-w-full cursor-grab items-center gap-1 rounded-md pr-2 pl-1 text-[12px] text-ink-2 whitespace-nowrap hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-2 focus-visible:outline-primary active:cursor-grabbing"
    >
      <span
        aria-hidden
        className="drag-grip opacity-0 group-hover/chip:opacity-60 group-focus-visible/chip:opacity-60"
      />
      <span className="min-w-0 truncate">{b.label ?? b.title}</span>
    </button>
  );
}

// The work bar: the user's rituals, saved prompts marked "On the bar", inside the Deck's page
// bar after the view switch. As many chips as fit in one line; the rest wait under "⋯", in a
// popover where they drag the same way. Drag only, so it is not on a phone.
export function WorkBar() {
  const q = useWorkBar();
  const [open, setOpen] = useState<BarButton | null>(null);
  const [more, setMore] = useState(false);
  const list = useRef<HTMLUListElement | null>(null);
  const [shown, setShown] = useState(Number.POSITIVE_INFINITY);
  const buttons = q.data?.buttons;
  // The list wraps inside a one-line box: the chips that fell to a second line are hidden and
  // go to "⋯"; a chip too long for the bar truncates its name. Measured after every render (a
  // renamed chip changes its width) and when the bar changes size; the same count does not
  // render again.
  const measure = useCallback(() => {
    const items = [...(list.current?.children ?? [])] as HTMLElement[];
    const top = items[0]?.offsetTop ?? 0;
    const fit = items.findIndex((li) => li.offsetTop > top);
    setShown(fit === -1 ? items.length : fit);
  }, []);
  useLayoutEffect(measure);
  const observe = useCallback(
    (ul: HTMLUListElement | null) => {
      list.current = ul;
      if (!ul) return;
      const ro = new ResizeObserver(measure);
      ro.observe(ul);
      return () => ro.disconnect();
    },
    [measure],
  );
  if (!q.isError && !buttons) return null;
  const hidden = buttons?.slice(shown) ?? [];
  return (
    <div className="hidden min-w-0 flex-1 items-center gap-1 border-l border-line pl-2 md:flex">
      {q.isError ? (
        <span className="flex items-center gap-2 text-[12px] text-bad">
          Rituals do not load
          <button type="button" className="btn" onClick={() => q.refetch()}>
            Retry
          </button>
        </span>
      ) : buttons?.length ? (
        <>
          <ul
            ref={observe}
            aria-label="Work bar"
            className="flex h-7 min-w-0 flex-1 flex-wrap items-center gap-0.5 overflow-hidden"
          >
            {buttons.map((b, i) => (
              // A chip on the hidden second line is out of the tab order and the tree.
              <li key={b.id} className="max-w-full shrink-0" inert={i >= shown}>
                <RitualChip button={b} onOpen={setOpen} />
              </li>
            ))}
          </ul>
          {hidden.length > 0 && (
            <Popover open={more} onOpenChange={setMore}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="btn-ghost h-7 shrink-0 px-2 text-[12px] text-ink-2"
                  aria-label={`${hidden.length} more rituals`}
                  title={`${hidden.length} more rituals`}
                >
                  ⋯
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-auto max-w-80 p-1">
                <ul aria-label="More rituals" className="flex flex-wrap gap-0.5">
                  {hidden.map((b) => (
                    <li key={b.id}>
                      <RitualChip
                        button={b}
                        onOpen={(x) => {
                          setMore(false);
                          setOpen(x);
                        }}
                        onDragEnd={() => setMore(false)}
                      />
                    </li>
                  ))}
                </ul>
              </PopoverContent>
            </Popover>
          )}
        </>
      ) : (
        <span className="flex-1 truncate text-[12px] text-ink-2">
          No rituals: mark a prompt “On the bar”
        </span>
      )}
      <Link
        to="/docs"
        aria-label="New ritual"
        title="Create or edit rituals in Prompts and mark them “On the bar”"
        className="btn-ghost size-7 shrink-0 justify-center p-0"
      >
        <Icon name="plus" size={14} />
      </Link>
      {open && <RitualEditor button={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
