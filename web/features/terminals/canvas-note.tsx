import {
  type KeyboardEvent,
  memo,
  type PointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Components } from "react-markdown";
import { Tip } from "@/components/ui/tooltip";
import { type CanvasNote, NOTE_MAX_CHARS } from "../../../shared/notes.ts";
import type { CanvasPoint } from "../../../shared/workspace.ts";
import { errorDetail } from "../../api.ts";
import { t as tr } from "../../i18n.ts";
import { Icon, type IconName } from "../../icons.tsx";
import { shortcut } from "../../keys.ts";
import { InlineError, Modal } from "../../ui.tsx";
import { Prose, SERVER_TEXT } from "../memory/prose.tsx";
import { bringErrorText, carriesFiles, imagesIn, uploadImage } from "./bring.ts";
import { ARROWS, DRAG_START_PX, KEY_STEP } from "./canvas-drag.ts";
import { NOTE } from "./canvas-layout.ts";
import { type FirstMessage, firstMessages, forgetFirst } from "./canvas-notes.ts";
import { continueList, type Edit, type Format, format, formatKey } from "./note-format.ts";

// Arrows move it, with Shift or without (Shift moves a card or a frame).
const MOVE_KEYS = Object.keys(ARROWS)
  .flatMap((k) => [k, `Shift+${k}`])
  .join(" ");

// A note on the Canvas, at `at` (canvas units). Dragged by its handle (or moved with the arrows
// on it, the camera keeping it in sight through `onStep`) it goes where it is let go; let go on a card, it is that card's prompt (`onDrop` gets
// the pointer's place to tell). Out of the camera's drag (data-no-pan).
const PICK_FIRST = tr("Pick cards first (Shift+drag, or S on a card)");
// While the note is on its way (sent, launched or deleted), it waits.
const BUSY = tr("Wait: the note is on its way");

export function NoteCard({
  note,
  at,
  z,
  name,
  onDrop,
  onStep,
  onEdit,
  onRemove,
  onSend,
  canSend,
  onLaunch,
}: {
  note: CanvasNote;
  at: CanvasPoint;
  z: number;
  // The terminal a first message waits for, by its name.
  name: (terminal: string) => string;
  onDrop: (note: CanvasNote, to: CanvasPoint, pointer: CanvasPoint | null) => Promise<unknown>;
  onStep: (at: CanvasPoint) => void;
  onEdit: (note: CanvasNote, text: string) => Promise<unknown>;
  onRemove: (note: CanvasNote) => void;
  onSend: (note: CanvasNote) => void;
  canSend: boolean;
  onLaunch: (note: CanvasNote) => void;
}) {
  const [by, setBy] = useState({ x: 0, y: 0 });
  // Where it was last sent, shown until the server's list says so (or the move fails), so a
  // second move starts from there and it never jumps back meanwhile.
  const [goal, setGoal] = useState<CanvasPoint | null>(null);
  const from = goal ?? at;
  const send = (to: CanvasPoint, pointer: CanvasPoint | null) => {
    setGoal(to);
    setBy({ x: 0, y: 0 });
    void onDrop(note, to, pointer).finally(() =>
      setGoal((g) => (g?.x === to.x && g?.y === to.y ? null : g)),
    );
  };
  const grab = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(
    null,
  );
  const first = useSyncExternalStore(firstMessages.subscribe, () => firstMessages.get()[note.id]);
  const down = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const r = e.currentTarget.closest("[data-note]")?.getBoundingClientRect();
    grab.current = {
      x: e.clientX,
      y: e.clientY,
      ox: r ? (e.clientX - r.left) / z : 0,
      oy: r ? (e.clientY - r.top) / z : 0,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    const g = grab.current;
    if (!g) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) < DRAG_START_PX) return;
    g.moved = true;
    setBy({ x: dx / z, y: dy / z });
  };
  const up = () => {
    const g = grab.current;
    grab.current = null;
    if (!g?.moved) return;
    const to = { x: Math.max(0, from.x + by.x), y: Math.max(0, from.y + by.y) };
    send(to, { x: to.x + g.ox, y: to.y + g.oy });
  };
  // Arrows step it while held; it lands when they are let go, one move.
  const key = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = ARROWS[e.key];
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const next = { x: by.x + step[0] * KEY_STEP, y: by.y + step[1] * KEY_STEP };
    setBy(next);
    onStep({ x: Math.max(0, from.x + next.x), y: Math.max(0, from.y + next.y) });
  };
  const keyUp = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!ARROWS[e.key] || (!by.x && !by.y)) return;
    send({ x: Math.max(0, from.x + by.x), y: Math.max(0, from.y + by.y) }, null);
  };
  const busy = first !== undefined && first.state !== "failed";
  return (
    <article
      data-note={note.id}
      data-no-pan
      aria-label={tr("Note: {line}", { line: firstLine(note.text) })}
      className="note-paper absolute flex flex-col gap-1 rounded-md p-2 text-ui shadow-[var(--shadow-2)]"
      style={{ left: from.x + by.x, top: from.y + by.y, width: NOTE.w, minHeight: NOTE.h }}
    >
      <div className="flex items-center gap-1">
        <Tip label={tr("Drag it, or use the arrows; let go on a card to send it there")}>
          <button
            type="button"
            className="btn-ghost touch-none cursor-grab px-0.5 text-ink-2 active:cursor-grabbing"
            aria-label={tr("Move note")}
            aria-keyshortcuts={MOVE_KEYS}
            aria-describedby={`note-keys-${note.id}`}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={() => {
              grab.current = null;
              setBy({ x: 0, y: 0 });
            }}
            onLostPointerCapture={() => {
              grab.current = null;
              setBy({ x: 0, y: 0 });
            }}
            onKeyDown={key}
            onKeyUp={keyUp}
          >
            <Icon name="grip" size={14} />
          </button>
        </Tip>
        <span id={`note-keys-${note.id}`} className="sr-only">
          {tr("Arrows move the note; let go on a card, it is sent there as a prompt.")}
        </span>
        <span className="flex-1" />
        <Tip label={busy ? BUSY : tr("Delete note")}>
          <button
            type="button"
            className="btn-ghost px-1 aria-disabled:opacity-60"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onRemove(note);
            }}
            aria-label={tr("Delete note")}
          >
            <Icon name="close" size={14} />
          </button>
        </Tip>
      </div>
      <NoteText note={note} disabled={busy} onEdit={onEdit} />
      <div className="flex flex-wrap gap-1">
        {/* Off but reachable with Tab, so the reason is heard (as Summarize does). */}
        <Tip label={canSend ? tr("Send it to the picked cards") : PICK_FIRST}>
          <button
            type="button"
            className="btn px-1.5 py-0.5 text-xs aria-disabled:opacity-60"
            aria-disabled={!canSend || busy || undefined}
            aria-describedby={canSend ? undefined : `note-pick-${note.id}`}
            onClick={() => {
              if (canSend && !busy) onSend(note);
            }}
          >
            {tr("Send to picked")}
          </button>
        </Tip>
        {!canSend && (
          <span id={`note-pick-${note.id}`} className="sr-only">
            {PICK_FIRST}
          </span>
        )}
        <button
          type="button"
          className="btn px-1.5 py-0.5 text-xs"
          disabled={busy}
          onClick={() => onLaunch(note)}
        >
          {tr("Launch an agent with it")}
        </button>
      </div>
      <FirstStatus note={note.id} first={first} name={name} />
    </article>
  );
}

// Markdown on a line of its own at the end of the text.
const onOwnLine = (text: string, md: string) =>
  `${text}${text && !text.endsWith("\n") ? "\n" : ""}${md}`;

const firstLine = (text: string) => {
  const line = text.split("\n")[0] ?? "";
  return line.length > 40 ? `${line.slice(0, 40)}…` : line;
};

// The text, read as Markdown; edited in its place (a double click, Enter, or the pencil) with
// the format bar and ⌘B, ⌘I, ⌘K. It is kept when the editor and its bar are left, if it
// changed; Esc leaves it too, back on the text.
function NoteText({
  note,
  disabled,
  onEdit,
}: {
  note: CanvasNote;
  disabled: boolean;
  onEdit: (note: CanvasNote, text: string) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(note.text);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const read = useRef<HTMLDivElement>(null);
  // Another device changed it: shown, unless this one is being written. A ref, so leaving the
  // editor while the save is on its way does not put the old text back.
  const writing = useRef(false);
  // The text last sent, so an image that lands after the editor closed goes on after it.
  const sent = useRef(note.text);
  useEffect(() => {
    if (!writing.current) setDraft(note.text);
  }, [note.text]);
  const start = () => {
    if (disabled) return;
    writing.current = true;
    setEditing(true);
  };
  const finish = (back: boolean) => {
    writing.current = false;
    setEditing(false);
    if (back) requestAnimationFrame(() => read.current?.focus());
    const text = draft.trim();
    if (!text) return setDraft(note.text);
    if (text === note.text) return;
    save(text);
  };
  const save = (text: string) => {
    sent.current = text;
    setError(null);
    // Refused, what was typed stays, to try again or to discard.
    onEdit(note, text).catch((e: Error) => setError(errorDetail(e)));
  };
  // An upload that ends once the editor has closed: its image goes on the note's end, saved;
  // one that failed says so here, its editor gone.
  const late = (md: string | null, why?: string) => {
    if (md === null)
      return setError(tr("image not added: {why}", { why: why ?? tr("unknown error") }));
    if (writing.current) return setDraft((d) => onOwnLine(d, md));
    const text = onOwnLine(sent.current, md);
    setDraft(text);
    save(text);
  };
  return (
    <>
      {editing ? (
        <NoteEditor
          value={draft}
          onChange={setDraft}
          opened
          onLeave={() => finish(false)}
          onEscape={() => finish(true)}
          onLate={late}
        />
      ) : (
        <div className="group/text relative">
          {/* biome-ignore lint/a11y/useSemanticElements: the text is read here and opened with Enter, its links still links; no element has that role. */}
          <div
            ref={read}
            tabIndex={disabled ? -1 : 0}
            role="group"
            aria-label={tr("Note text")}
            aria-keyshortcuts="Enter"
            aria-describedby={`note-edit-${note.id}`}
            className="min-h-14 cursor-text rounded-sm p-1 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            onDoubleClick={start}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.target !== e.currentTarget) return;
              e.preventDefault();
              start();
            }}
          >
            <NoteProse
              text={draft}
              frontMatter={false}
              components={NOTE_PROSE}
              className="max-w-none text-ui leading-[1.5] [&>*+*]:mt-2 [&>h2]:mt-3 [&>h3]:mt-2"
            />
          </div>
          <span id={`note-edit-${note.id}`} className="sr-only">
            {tr("Enter or a double click edits it.")}
          </span>
          <Tip label={disabled ? BUSY : tr("Edit note")}>
            <button
              type="button"
              className="btn-ghost absolute top-0 right-0 px-1 opacity-0 group-hover/text:opacity-100 focus-visible:opacity-100 aria-disabled:cursor-default [@media(hover:none)]:opacity-100"
              aria-disabled={disabled || undefined}
              onClick={start}
              aria-label={tr("Edit note")}
            >
              <Icon name="pencil" size={13} />
            </button>
          </Tip>
        </div>
      )}
      {error && (
        <div className="flex items-start gap-1">
          <InlineError className="flex-1 text-xs">
            {tr("Not saved: {error}", { error })}
          </InlineError>
          <button
            type="button"
            className="btn-ghost px-1 text-xs"
            onClick={() => {
              setDraft(note.text);
              setError(null);
            }}
          >
            {tr("Discard", { ctx: "edit" })}
          </button>
        </div>
      )}
    </>
  );
}

// Markdown in a note: headings one size, images within its width.
// Parsed again only when its text changes: the Canvas renders every note on each camera frame,
// with fresh callbacks, so a memo on NoteCard itself would never hold.
const NoteProse = memo(Prose);

const NOTE_PROSE: Components = {
  h1: ({ node: _, ...p }) => <h2 {...SERVER_TEXT} className="font-semibold text-sm" {...p} />,
  h2: ({ node: _, ...p }) => <h2 {...SERVER_TEXT} className="font-semibold text-ui" {...p} />,
  img: ({ node: _, alt, ...p }) => (
    <img {...p} alt={alt ?? ""} loading="lazy" className="max-w-full rounded-sm" />
  ),
};

const BAR: { kind: Format; icon: IconName; label: string; key?: string }[] = [
  { kind: "bold", icon: "bold", label: tr("Bold"), key: "B" },
  { kind: "italic", icon: "italic", label: tr("Italic"), key: "I" },
  { kind: "list", icon: "list", label: tr("List") },
  { kind: "link", icon: "hyperlink", label: tr("Link"), key: "K" },
  { kind: "code", icon: "code", label: tr("Code") },
];

// A note's text being written: the format bar over the field, ⌘B, ⌘I and ⌘K on the selection,
// Enter going on with a list. An image pasted or dropped is kept on the server and goes in at
// the caret as `![image](/api/images/note:…)`; its upload says how it goes apart from the
// note's save, and one that fails can be tried again, the text untouched. The bar's buttons
// never take the focus, so the field keeps its selection and stays the one being edited. `onLeave`: the focus left field and bar together.
// `opened`: focused as it shows, at the end of the text, since the user just asked to write.
export function NoteEditor({
  value,
  onChange,
  opened = false,
  onLeave,
  onEscape,
  onLate,
  onBusy,
  className = "min-h-20",
}: {
  value: string;
  onChange: (text: string) => void;
  opened?: boolean;
  onLeave?: () => void;
  onEscape?: () => void;
  // An upload that ended after the editor closed: its Markdown, or null and why it failed.
  onLate?: (md: string | null, why?: string) => void;
  // Whether an image is on its way, so a form holds its save until it lands.
  onBusy?: (busy: boolean) => void;
  className?: string;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  // The selection to put back once React has written the new text.
  const select = useRef<Edit | null>(null);
  useLayoutEffect(() => {
    const at = select.current;
    if (!at || !field.current) return;
    select.current = null;
    field.current.setSelectionRange(at.start, at.end);
  });
  useEffect(() => {
    const el = field.current;
    if (!opened || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [opened]);
  const apply = (next: Edit | null) => {
    if (!next) return false;
    select.current = next;
    onChange(next.text);
    return true;
  };
  const now = (el: HTMLTextAreaElement): Edit => ({
    text: el.value,
    start: el.selectionStart,
    end: el.selectionEnd,
  });
  const [uploading, setUploading] = useState(0);
  const [failed, setFailed] = useState<{ files: File[]; why: string } | null>(null);
  const busy = uploading > 0;
  useEffect(() => onBusy?.(busy), [busy, onBusy]);
  // Unmounted, the callbacks below go to the note instead of a field that is gone.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  // At the caret while the field has the focus, else at the end; on a line of its own.
  const insert = (md: string) => {
    const el = field.current;
    if (!el) return onLate?.(md);
    const here = document.activeElement === el;
    const start = here ? el.selectionStart : el.value.length;
    const end = here ? el.selectionEnd : el.value.length;
    const before = el.value.slice(0, start);
    const add = `${before && !before.endsWith("\n") ? "\n" : ""}${md}\n`;
    const at = start + add.length;
    apply({ text: before + add + el.value.slice(end), start: at, end: at });
  };
  const upload = async (files: File[]) => {
    setFailed(null);
    setUploading((n) => n + files.length);
    const left: File[] = [];
    let why = "";
    for (const file of files) {
      try {
        const { item } = await uploadImage(file, "note");
        const alt = file.name && file.name !== "image.png" ? file.name.replace(/[[\]]/g, "") : "";
        insert(`![${alt || tr("Pasted image")}](/api/images/${item.id})`);
      } catch (err) {
        left.push(file);
        why = bringErrorText(err);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    if (!left.length) return;
    if (gone.current) onLate?.(null, why);
    else setFailed({ files: left, why });
  };
  return (
    <fieldset
      aria-label={tr("Edit note")}
      className="flex min-w-0 flex-col gap-1"
      onBlur={(e) => {
        // The window losing the focus (another app, to copy an image) is no leave: the
        // browser gives the field its focus back on return.
        if (!document.hasFocus()) return;
        if (!e.currentTarget.contains(e.relatedTarget)) onLeave?.();
      }}
    >
      <FormatBar
        field={field}
        onFormat={(kind) => field.current && apply(format(kind, now(field.current)))}
      />
      <textarea
        ref={field}
        data-note-editor
        // A Modal focuses it once the dialog shows; in place, `opened` does.
        data-autofocus
        aria-label={tr("Note text")}
        className={`w-full resize-y rounded-sm border border-line bg-transparent p-1.5 text-ui ${className}`}
        value={value}
        maxLength={NOTE_MAX_CHARS}
        onChange={(e) => onChange(e.target.value)}
        onPaste={(e) => {
          const { images } = imagesIn(e.clipboardData);
          if (!images.length) return;
          e.preventDefault();
          void upload(images);
        }}
        onDragOver={(e) => {
          if (carriesFiles(e.dataTransfer)) e.preventDefault();
        }}
        onDrop={(e) => {
          const { images } = imagesIn(e.dataTransfer);
          if (!images.length) return;
          e.preventDefault();
          e.stopPropagation();
          void upload(images);
        }}
        onKeyDown={(e) => {
          const kind = formatKey(e);
          if (kind) {
            e.preventDefault();
            apply(format(kind, now(e.currentTarget)));
            return;
          }
          if (e.key === "Escape" && onEscape) {
            e.preventDefault();
            e.stopPropagation();
            onEscape();
            return;
          }
          if (
            e.key === "Enter" &&
            !e.nativeEvent.isComposing &&
            !e.shiftKey &&
            !e.metaKey &&
            !e.ctrlKey &&
            !e.altKey
          )
            if (apply(continueList(now(e.currentTarget)))) e.preventDefault();
        }}
      />
      {uploading > 0 && (
        <p role="status" className="text-xs text-ink-2">
          {tr("Adding the image…")}
        </p>
      )}
      {failed && (
        <div className="flex items-start gap-1">
          <InlineError className="flex-1 text-xs">
            {tr("Image not added: {why}", { why: failed.why })}
          </InlineError>
          <button
            type="button"
            className="btn-ghost px-1 text-xs"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void upload(failed.files)}
          >
            {tr("Retry")}
          </button>
          <button
            type="button"
            className="btn-ghost px-1 text-xs"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setFailed(null)}
          >
            {tr("Dismiss")}
          </button>
        </div>
      )}
    </fieldset>
  );
}

function FormatBar({
  field,
  onFormat,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  onFormat: (kind: Format) => void;
}) {
  // A toolbar: Tab reaches one button, the arrows the others. A click never takes the focus.
  const [at, setAt] = useState(0);
  return (
    <div
      role="toolbar"
      aria-label={tr("Format", { ctx: "toolbar" })}
      className="flex min-w-0 items-center gap-0.5"
      onKeyDown={(e) => {
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const next = (at + step + BAR.length) % BAR.length;
        setAt(next);
        e.currentTarget.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
      }}
    >
      {BAR.map((b, i) => {
        const name = b.key ? `${b.label} (${shortcut(b.key)})` : b.label;
        return (
          <Tip key={b.kind} label={name}>
            <button
              type="button"
              tabIndex={i === at ? 0 : -1}
              className="btn-ghost size-6 justify-center p-0"
              aria-label={name}
              // The field keeps the focus and its selection.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onFormat(b.kind);
                field.current?.focus();
              }}
            >
              <Icon name={b.icon} size={14} />
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

// Where the note's launch stands: waiting for the agent, sending, or why it did not go. Its
// button sits outside the live region, so only the words are announced.
function FirstStatus({
  note,
  first,
  name,
}: {
  note: string;
  first: FirstMessage | undefined;
  name: (terminal: string) => string;
}) {
  const act =
    first?.state === "waiting" ? tr("Cancel") : first?.state === "failed" ? tr("Dismiss") : null;
  return (
    <div className="flex items-start gap-1 text-2xs text-ink-2">
      <p role="status" className="flex-1 empty:hidden">
        {first?.state === "waiting" &&
          tr("Waiting for {name} to be free…", { name: name(first.terminal) })}
        {first?.state === "sending" && tr("Sending to {name}…", { name: name(first.terminal) })}
        {first?.state === "failed" &&
          tr("Not sent to {name}: {reason}.", { name: name(first.terminal), reason: first.reason })}
      </p>
      {act && (
        <button type="button" className="underline" onClick={() => forgetFirst(note)}>
          {act}
        </button>
      )}
    </div>
  );
}

// A new note's text, asked in a dialog; it lands where it was asked for.
export function NewNoteDialog({
  onSave,
  onClose,
}: {
  onSave: (text: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={tr("New note")} onClose={onClose}>
      <form
        className="space-y-2 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim() || saving || busy) return;
          setSaving(true);
          setError(null);
          onSave(text.trim())
            .then(onClose)
            .catch((err: Error) => setError(errorDetail(err)))
            .finally(() => setSaving(false));
        }}
      >
        <NoteEditor value={text} onChange={setText} onBusy={setBusy} className="min-h-24" />
        {error && <InlineError className="text-xs">{error}</InlineError>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            {tr("Cancel")}
          </button>
          <button type="submit" className="btn" disabled={!text.trim() || saving || busy}>
            {tr("Add note")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
