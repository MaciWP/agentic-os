import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type CanvasNote, NOTE_MAX_CHARS } from "../../../shared/notes.ts";
import type { CanvasPoint } from "../../../shared/workspace.ts";
import { errorDetail } from "../../api.ts";
import { InlineError, Modal } from "../../ui.tsx";
import { ARROWS, DRAG_START_PX, KEY_STEP } from "./canvas-drag.ts";
import { NOTE } from "./canvas-layout.ts";
import { type FirstMessage, firstMessages, forgetFirst } from "./canvas-notes.ts";

// Arrows move it, with Shift or without (Shift moves a card or a frame).
const MOVE_KEYS = Object.keys(ARROWS)
  .flatMap((k) => [k, `Shift+${k}`])
  .join(" ");

// A note on the Canvas, at `at` (canvas units). Dragged by its handle (or moved with the arrows
// on it, the camera keeping it in sight through `onStep`) it goes where it is let go; let go on a card, it is that card's prompt (`onDrop` gets
// the pointer's place to tell). Out of the camera's drag (data-no-pan).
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
      aria-label={`Note: ${firstLine(note.text)}`}
      className="absolute flex flex-col gap-1 rounded-[10px] border border-[var(--warn-line,var(--line))] bg-[var(--panel-2,var(--panel))] p-2 text-[12px] shadow-md"
      style={{ left: from.x + by.x, top: from.y + by.y, width: NOTE.w, minHeight: NOTE.h }}
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="btn-ghost cursor-grab px-1 text-ink-2 active:cursor-grabbing"
          aria-label="Move note"
          title="Drag it, or use the arrows; let go on a card to send it there"
          aria-keyshortcuts={MOVE_KEYS}
          aria-describedby={`note-keys-${note.id}`}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => {
            grab.current = null;
            setBy({ x: 0, y: 0 });
          }}
          onKeyDown={key}
          onKeyUp={keyUp}
        >
          ⠿
        </button>
        <span id={`note-keys-${note.id}`} className="sr-only">
          Arrows move the note; let go on a card, it is sent there as a prompt.
        </span>
        <span className="flex-1" />
        <button
          type="button"
          className="btn-ghost px-1"
          disabled={busy}
          onClick={() => onRemove(note)}
          aria-label="Delete note"
          title="Delete note"
        >
          ×
        </button>
      </div>
      <NoteText note={note} disabled={busy} onEdit={onEdit} />
      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          className="btn px-1.5 py-0.5 text-[11px]"
          disabled={!canSend || busy}
          title={canSend ? undefined : "Pick cards first (Shift+drag, or S on a card)"}
          onClick={() => onSend(note)}
        >
          Send to picked
        </button>
        <button
          type="button"
          className="btn px-1.5 py-0.5 text-[11px]"
          disabled={busy}
          onClick={() => onLaunch(note)}
        >
          Launch an agent with it
        </button>
      </div>
      <FirstStatus note={note.id} first={first} name={name} />
    </article>
  );
}

const firstLine = (text: string) => {
  const line = text.split("\n")[0] ?? "";
  return line.length > 40 ? `${line.slice(0, 40)}…` : line;
};

// The text, edited in place; it is kept when the field is left, if it changed.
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
  // Another device changed it: shown, unless this one is being written.
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setDraft(note.text);
  }, [note.text]);
  return (
    <>
      <textarea
        aria-label="Note text"
        className="min-h-14 w-full resize-none rounded border border-line bg-transparent p-1 text-[12px]"
        value={draft}
        maxLength={NOTE_MAX_CHARS}
        disabled={disabled}
        onFocus={() => {
          editing.current = true;
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          editing.current = false;
          const text = draft.trim();
          if (!text) return setDraft(note.text);
          if (text === note.text) return;
          setError(null);
          // Refused, what was typed stays, to try again or to discard.
          onEdit(note, text).catch((e: Error) => setError(errorDetail(e)));
        }}
      />
      {error && (
        <div className="flex items-start gap-1">
          <InlineError className="flex-1 text-[11px]">Not saved: {error}</InlineError>
          <button
            type="button"
            className="btn-ghost px-1 text-[11px]"
            onClick={() => {
              setDraft(note.text);
              setError(null);
            }}
          >
            Discard
          </button>
        </div>
      )}
    </>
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
  const act = first?.state === "waiting" ? "Cancel" : first?.state === "failed" ? "Dismiss" : null;
  return (
    <div className="flex items-start gap-1 text-[11px] text-ink-2">
      <p role="status" className="flex-1 empty:hidden">
        {first?.state === "waiting" && `Waiting for ${name(first.terminal)} to be free…`}
        {first?.state === "sending" && `Sending to ${name(first.terminal)}…`}
        {first?.state === "failed" && `Not sent to ${name(first.terminal)}: ${first.reason}.`}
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
  return (
    <Modal title="New note" onClose={onClose}>
      <form
        className="space-y-2 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim() || saving) return;
          setSaving(true);
          setError(null);
          onSave(text.trim())
            .then(onClose)
            .catch((err: Error) => setError(errorDetail(err)))
            .finally(() => setSaving(false));
        }}
      >
        <textarea
          data-autofocus
          aria-label="Note text"
          className="min-h-24 w-full rounded border border-line bg-transparent p-2 text-[13px]"
          value={text}
          maxLength={NOTE_MAX_CHARS}
          onChange={(e) => setText(e.target.value)}
        />
        {error && <InlineError className="text-[12px]">{error}</InlineError>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn" disabled={!text.trim() || saving}>
            Add note
          </button>
        </div>
      </form>
    </Modal>
  );
}
