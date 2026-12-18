import {
  type KeyboardEvent as BoxKeyEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import type { ConversationMessage } from "../../../shared/terminals.ts";
import { minSec } from "../../format.ts";
import { t } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { storageFamily } from "../../storage.ts";
import { createStore, useStore } from "../../store.ts";
import { joinDictated } from "../voice/field-target.ts";
import { DictationKeys } from "../voice/hotkey.ts";
import { createPendingStore } from "../voice/pending.ts";
import { type Dictation, transcribe, voiceErrorText } from "../voice/use-dictation.ts";
import {
  AttachButton,
  AttachStrip,
  attachDrop,
  attachedTo,
  attachPaste,
  detach,
  useAttached,
} from "./attachments.tsx";
import { bringErrorText, sendWithImages } from "./bring.ts";
import { useDriving } from "./driving.ts";
import { keepFocus } from "./mobile.tsx";

// What the phone's composer holds per terminal, kept across reloads. Its own key: the agent's
// coordination draft (`aos.message.draft:`) is another text, sent another way. The store only
// tells the open composer that a draft changed (a dictation landing while it shows).
const saved = storageFamily("aos.terminal.draft:", { schema: z.string(), fallback: "" });
const changed = createStore(0);

export const draftOf = (id: string) => saved.get(id);
export function setDraft(id: string, text: string) {
  const kept = text ? saved.set(id, text) : saved.remove(id);
  changed.update((n) => n + 1);
  return kept;
}
export const appendDraft = (id: string, text: string) =>
  setDraft(id, joinDictated(draftOf(id), text));
export function useDraft(id: string) {
  useStore(changed);
  return draftOf(id);
}

// What the user wrote to this agent, oldest first, for ↑ to bring back: their own messages
// only (not a plugin's, a task's or another session's), the words only. An image marker
// ("[Image #1]") goes: the image it named is not attached again. A repeat in a row counts once.
export function sentHistory(messages: readonly ConversationMessage[]): string[] {
  const out: string[] = [];
  for (const m of messages) {
    if (m.role !== "user" || m.from) continue;
    const text = m.text.replace(/\[Image #\d+\]\s?/g, "").trim();
    if (text && text !== out.at(-1)) out.push(text);
  }
  return out;
}

// One step through that history from `at` (an index in it; null is the draft being written):
// back goes to the message before, forward to the one after and past the newest to the draft.
// A step past the oldest stays.
export function recall(length: number, at: number | null, dir: "back" | "forward") {
  if (dir === "back") return at === null ? (length > 0 ? length - 1 : null) : Math.max(0, at - 1);
  return at === null || at + 1 >= length ? null : at + 1;
}

// Phone dictations: the text lands in the draft, for the user to read and send, never straight
// in the terminal. Like the terminal's, it outlives the view that dictated.
export const draftTranscriptions = createPendingStore({
  transcribe,
  send: async (terminal, text) => {
    if (!appendDraft(terminal, text)) throw new Error("the browser cannot keep the text");
  },
  message: voiceErrorText,
});

// What a caller adds to the box (reader-controls.tsx): a list its text points into, above it;
// the agent's controls, below it; and the first say on the box's keys.
export type ComposerAssist = {
  // A key of the box, before the composer takes it; true when it was taken.
  onKeyDown: (e: BoxKeyEvent<HTMLTextAreaElement>) => boolean;
  onFocus: (focused: boolean) => void;
  // What the box says of the list above it: it stays a text box, and points there while open.
  box?: {
    "aria-autocomplete": "list";
    "aria-keyshortcuts"?: string;
    "aria-controls"?: string;
    "aria-activedescendant"?: string;
  };
  above?: ReactNode;
  below?: ReactNode;
  // The box drawn as one frame (the desktop reader of a Claude terminal): `top` is its first
  // row, the text follows with no border of its own, and a last row holds `foot` at the left and
  // attach, dictate, `beforeSend` and Send at the right. `className` colours its border.
  frame?: { className: string; top: ReactNode; foot: ReactNode; beforeSend?: ReactNode };
  // The text a Send took, once the terminal has it.
  onSent?: (text: string) => void;
  // A Send the reader takes itself before anything goes (a command typed whole that must pass its
  // own checks); true when it took it.
  onSubmit?: (text: string) => boolean;
};

export type ComposerProps = {
  id: string;
  enabled: boolean;
  dictation: Dictation;
  // Whether dictation is set up on the server; undefined while not known.
  voice: boolean | undefined;
  dense?: boolean;
  held?: boolean;
  label?: string;
  assist?: ComposerAssist;
  // What the user sent this terminal, oldest first: ↑ at the start of the box brings it back.
  history?: readonly string[];
};

// The way to answer from the reader: a box that grows to four lines and Send, which pastes
// the text and presses Enter, as the desktop bar does. On a phone, Send with nothing written
// is a bare Enter, which confirms what the program asks, and the keyboard's Enter writes a new
// line. `dense` is the desktop tile's: Enter sends, Shift+Enter is a new line, and Send needs
// words, so nothing confirms a prompt the reader does not show. `held` (a permission is open)
// holds Send until it is answered, in the reader's permission card or in the terminal.
export function Composer({
  id,
  enabled,
  dictation,
  voice,
  dense = false,
  held = false,
  label = t("Type in the terminal"),
  assist,
  history,
}: ComposerProps) {
  const draft = useDraft(id);
  // Where ↑ and ↓ are in the history, and the draft they left. A step lands the caret at the
  // start (back) or the end (forward), where the next step is taken.
  const browse = useRef<{ at: number | null; saved: string; shown: string }>({
    at: null,
    saved: "",
    shown: "",
  });
  const caret = useRef<"start" | "end" | null>(null);
  // Another terminal, another history.
  useEffect(() => {
    browse.current = { at: null, saved: "", shown: "" };
    // Left while browsing (another terminal, a remount): the draft written before comes back,
    // not the message last recalled.
    return () => {
      const b = browse.current;
      if (b.at !== null && draftOf(id) === b.shown) setDraft(id, b.saved);
    };
  }, [id]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the recalled text is drawn
  useLayoutEffect(() => {
    const box = form.current?.querySelector("textarea");
    const to = caret.current;
    caret.current = null;
    if (!box || !to) return;
    const n = to === "start" ? 0 : box.value.length;
    box.setSelectionRange(n, n);
  }, [draft]);
  function step(e: BoxKeyEvent<HTMLTextAreaElement>) {
    if (!history?.length || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    if (e.nativeEvent.isComposing) return false;
    const b = browse.current;
    // A recalled message that was edited (typed, dictated into) is a draft again.
    if (b.at !== null && draft !== history[b.at]) b.at = null;
    const box = e.currentTarget;
    const { selectionStart: from, selectionEnd: to } = box;
    const dir =
      e.key === "ArrowUp" && from === 0 && to === 0
        ? "back"
        : e.key === "ArrowDown" && b.at !== null && from === draft.length && to === draft.length
          ? "forward"
          : null;
    if (!dir) return false;
    const next = recall(history.length, b.at, dir);
    if (next === b.at) return false;
    if (b.at === null) b.saved = draft;
    b.at = next;
    e.preventDefault();
    const text = next === null ? b.saved : (history[next] ?? "");
    b.shown = text;
    // The same text draws nothing new, so the caret moves here and not after the render.
    if (text === draft) {
      const n = dir === "back" ? 0 : text.length;
      box.setSelectionRange(n, n);
      return true;
    }
    caret.current = dir === "back" ? "start" : "end";
    edit(text);
    return true;
  }
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  function edit(text: string) {
    if (!setDraft(id, text)) setNotice(t("The browser cannot keep the draft."));
  }
  // The images waiting in the box (attachments.tsx), keyed by the terminal. Send waits for an
  // image still uploading, so the words never leave without it.
  const attached = useAttached(id);
  // While the reader drives the terminal (a model change, a walk through its modes), a message
  // would start a turn in a mode between: it waits for the drive to end.
  const driving = useDriving(id);
  const ready =
    enabled &&
    !held &&
    !driving &&
    !attached.uploading &&
    !attached.blocked &&
    !(dense && !draft.trim() && !attached.ids.length);
  // Holding ⌃⌘ dictates while reading as it does in the terminal (hotkey.ts); the text lands
  // in the draft.
  const live = useRef({ dictation, can: false });
  live.current = { dictation, can: enabled && Boolean(voice) };
  const keys = useMemo(
    () =>
      new DictationKeys(
        (action) => {
          const d = live.current.dictation;
          if (action === "start") d.start();
          else if (action === "stop") void d.stop();
          else d.cancel();
        },
        {
          enabled: () => live.current.can,
          busy: () => live.current.dictation.phase !== "idle",
        },
      ),
    [],
  );
  // The tile listens, not the box: after a click on a post or on a tool's row the focus is
  // elsewhere in the tile, and the keys must still dictate, as they do over the terminal.
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const tile = dense ? form.current?.closest<HTMLElement>("[data-terminal-id]") : null;
    if (!tile) return;
    const onKey = (e: KeyboardEvent) => {
      if (keys.handle(e)) return;
      // The dictation's key: neither the browser nor the box (Enter would send) takes it.
      e.preventDefault();
      e.stopPropagation();
    };
    const onOut = (e: FocusEvent) => {
      if (!(e.relatedTarget instanceof Node) || !tile.contains(e.relatedTarget)) keys.blur();
    };
    tile.addEventListener("keydown", onKey, true);
    tile.addEventListener("keyup", onKey, true);
    tile.addEventListener("focusout", onOut);
    return () => {
      tile.removeEventListener("keydown", onKey, true);
      tile.removeEventListener("keyup", onKey, true);
      tile.removeEventListener("focusout", onOut);
      keys.blur();
    };
  }, [dense, keys]);
  async function submit() {
    if (assist?.onSubmit?.(draft)) return;
    if (driving) return setNotice(t("Another change is under way here: nothing was sent."));
    if (pending || !ready) return;
    setPending(true);
    setNotice("");
    try {
      // Only the images sent leave the strip: one added while they were typed stays.
      const images = attachedTo(id);
      const problem = await sendWithImages(id, images, draft, () => {
        for (const image of images) detach(id, image);
      });
      if (problem) return setNotice(problem);
      if (draft) assist?.onSent?.(draft);
      edit("");
    } catch (error) {
      setNotice(t("Could not send: {error}.", { error: bringErrorText(error) }));
    } finally {
      setPending(false);
    }
  }
  const { phase } = dictation;
  const size = dense ? "min-h-8" : "min-h-11";
  const frame = assist?.frame;
  const box = (
    <textarea
      {...assist?.box}
      aria-label={label}
      name="message"
      autoComplete="off"
      rows={1}
      value={draft}
      onChange={(e) => edit(e.target.value)}
      onFocus={() => assist?.onFocus(true)}
      onBlur={() => assist?.onFocus(false)}
      onKeyDown={(e) => {
        if (assist?.onKeyDown(e)) return;
        if (step(e)) return;
        if (!dense || e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
        e.preventDefault();
        void submit();
      }}
      autoCapitalize="sentences"
      className={
        frame
          ? // The frame shows the focus (its `has-` rule): the ring here would cut it in two.
            "field-sizing-content block max-h-[7.5rem] min-h-10 w-full min-w-0 max-w-full resize-none bg-transparent px-3 py-2.5 text-sm leading-5 placeholder:text-white/50 focus-visible:outline-none!"
          : dense
            ? "field-sizing-content max-h-[7.5rem] min-h-8 min-w-0 flex-1 resize-none rounded-md border border-white/15 bg-term-bar px-2.5 py-1.5 text-sm leading-5 placeholder:text-white/50"
            : "field-sizing-content max-h-[7.5rem] min-h-11 min-w-0 flex-1 resize-none rounded-lg border border-white/20 bg-term-bar px-3 py-2 text-base leading-6"
      }
      placeholder={
        held
          ? t("Answer the permission above first")
          : dense
            ? `${label}${voice ? t(" · hold ⌃⌘ to dictate") : ""}`
            : t("Type…")
      }
    />
  );
  const attach = (
    <AttachButton
      attachKey={id}
      disabled={!enabled}
      className={
        frame
          ? "bar-item bar-icon"
          : `btn ${size} ${dense ? "min-w-8 justify-center px-0" : "min-w-11"} shrink-0`
      }
    />
  );
  const mic =
    phase === "recording" ? (
      <button
        type="button"
        className={`${frame ? "bar-item" : `btn ${size}`} shrink-0 gap-1.5 bg-bad/20 text-bad`}
        aria-label={t("Stop dictation")}
        onPointerDown={keepFocus}
        onClick={() => void dictation.stop()}
      >
        <Icon name="mic" size={16} />
        <span className="font-mono tabular-nums">{minSec(dictation.seconds)}</span>
      </button>
    ) : phase === "transcribing" ? (
      <button
        type="button"
        className={`${frame ? "bar-item" : `btn ${size}`} shrink-0`}
        aria-label={t("Discard dictation")}
        onClick={dictation.cancel}
      >
        {t("Transcribing…")}
      </button>
    ) : (
      voice !== false && (
        <button
          type="button"
          className={
            frame
              ? "bar-item bar-icon"
              : `btn ${size} ${dense ? "min-w-8 justify-center px-0" : "min-w-11"} shrink-0`
          }
          aria-label={t("Dictate")}
          disabled={!enabled || !voice}
          onPointerDown={keepFocus}
          onClick={dictation.start}
        >
          <Icon name="mic" size={16} />
        </button>
      )
    );
  const send = (
    <button
      type="submit"
      disabled={!ready || pending}
      className={`btn ${frame ? "h-7 min-h-7 rounded-[10px] px-3.5" : size} shrink-0 bg-term-accent font-medium text-[var(--on-accent)] disabled:opacity-50`}
      onPointerDown={keepFocus}
    >
      {t("Send")}
    </button>
  );
  return (
    <form
      ref={form}
      data-composer
      className={
        dense
          ? "space-y-1 border-t border-term-line bg-term-header px-2 py-1.5"
          : "space-y-1 px-2 py-2"
      }
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      // Images pasted or dropped here wait in the strip until Send; text pastes as usual.
      onPaste={enabled ? attachPaste(id) : undefined}
      {...(enabled && attachDrop(id))}
    >
      {assist?.above}
      {frame ? (
        // One unified box: HUD strip, attachments, textarea and action row live inside one rounded
        // container with a soft 1px agent focus halo (`comp=unico`, 12-18). The HUD remains the
        // first child of `data-composer-frame` right above the attachments and textarea.
        <div className="@container min-w-0">
          <div
            data-composer-frame
            className={`min-w-0 rounded-xl border bg-[rgb(12_15_21/0.78)] shadow-[var(--border-specular)] transition-[border-color,box-shadow] duration-150 has-[textarea:focus-visible]:border-[color-mix(in_oklab,var(--agent,var(--term-ink))_60%,transparent)] has-[textarea:focus-visible]:shadow-[0_0_0_1px_color-mix(in_oklab,var(--agent,var(--term-ink))_22%,transparent),0_0_20px_-6px_color-mix(in_oklab,var(--agent,var(--term-ink))_35%,transparent)] ${frame.className}`}
          >
            {frame.top}
            <AttachStrip attachKey={id} dense={dense} />
            {box}
            <div className="flex min-w-0 items-center gap-2 border-t border-white/[0.06] bg-white/[0.015] px-2 py-1 [&_.bar-icon]:w-[22px] [&_.bar-item]:h-[22px] [&_.bar-seg]:h-7 [&_.bar-seg]:border-transparent [&_.bar-seg]:bg-transparent">
              {frame.foot && <span className="bar-seg min-w-0">{frame.foot}</span>}
              <span className="min-w-0 flex-1" />
              <span className="bar-seg">
                {attach}
                {mic}
              </span>
              {frame.beforeSend}
              {send}
            </div>
          </div>
        </div>
      ) : (
        <>
          <AttachStrip attachKey={id} dense={dense} />
          <div className="flex items-end gap-1.5">
            {box}
            {attach}
            {mic}
            {send}
          </div>
        </>
      )}
      {assist?.below}
      {phase === "recording" && (
        <button type="button" className="text-xs text-ink-2" onClick={dictation.cancel}>
          {t("Discard the recording")}
        </button>
      )}
      {notice && (
        <p role="status" className="text-xs">
          {notice}
        </p>
      )}
    </form>
  );
}
