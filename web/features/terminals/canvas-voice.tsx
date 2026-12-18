import { useEffect, useRef, useState } from "react";
import { t as tr } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { DictationKeys } from "../voice/hotkey.ts";
import { type Dictation, useDictation, useVoice } from "../voice/use-dictation.ts";
import { draftTranscriptions } from "./composer.tsx";

// Dictation on the Canvas: hold ⌃⌘ with the pointer on an agent's card (or the focus in it),
// or press Dictate on an open card. The card is pinned when the recording starts, so the text
// reaches it however the pointer moves, and it lands in that card's draft, never sent (the
// phone's draft store). While a dictation runs its Esc comes first: it cancels, and nothing
// else (an open card, a follow) sees the key.
// ponytail: ⌃⌘ is Ctrl+Win off a Mac, which Windows keeps; there the open card's button is the
// way, as in the terminal. Add a chord for it once one is checked on that PC.
export function useCanvasVoice(target: () => string | null) {
  const configured = useVoice().data?.configured === true;
  const [pinned, setPinned] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  // Started by holding the keys (released to stop) or by the button (pressed again).
  const [held, setHeld] = useState(false);
  const dictation = useDictation(
    pinned ?? "",
    () => {},
    setNotice,
    draftTranscriptions,
    () => setNotice(tr("the field had closed when the text came back: it is in the card's draft")),
  );
  // What the key listener, added once, reads: the latest of each.
  const latest = useRef({ dictation, configured, target });
  latest.current = { dictation, configured, target };

  const begin = (id: string, keys = false) => {
    setNotice("");
    setHeld(keys);
    setPinned(id);
    latest.current.dictation.start();
  };
  const latestBegin = useRef(begin);
  latestBegin.current = begin;

  useEffect(() => {
    const keys = new DictationKeys(
      (action) => {
        const { dictation: d, target: pick } = latest.current;
        if (action === "start") {
          const id = pick();
          if (id) latestBegin.current(id, true);
        } else if (action === "stop") void d.stop();
        else d.cancel();
      },
      {
        enabled: () => latest.current.configured && latest.current.target() !== null,
        busy: () => latest.current.dictation.phase !== "idle",
      },
    );
    // Before the page's own handlers, so a dictation's Esc reaches nothing else.
    const onKey = (e: KeyboardEvent) => {
      if (keys.handle(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const drop = () => keys.blur();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    window.addEventListener("blur", drop);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      window.removeEventListener("blur", drop);
    };
  }, []);

  // The open card's button: start for this card, stop its own recording, never another's.
  const toggle = (id: string) => {
    if (dictation.phase === "recording") {
      if (pinned === id) void dictation.stop();
    } else if (dictation.phase === "idle") begin(id);
  };
  return { configured, pinned, held, dictation, notice, toggle };
}

export type CanvasVoice = ReturnType<typeof useCanvasVoice>;

// What the dictation is doing, and for which card, at the top of the Canvas.
export function VoiceStatus({
  dictation,
  name,
  notice,
  held,
}: {
  dictation: Dictation;
  name: string;
  notice: string;
  held: boolean;
}) {
  if (dictation.phase === "idle")
    return notice ? (
      <p
        role="alert"
        className="absolute top-3 left-1/2 z-20 -translate-x-1/2 rounded-lg border border-line bg-[var(--panel)] px-2.5 py-1 text-[12px] text-bad shadow-sm"
      >
        {tr("Dictation: {notice}.", { notice })}
      </p>
    ) : null;
  const recording = dictation.phase === "recording";
  return (
    <p
      role="status"
      data-dictation={dictation.phase}
      className="absolute top-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-line bg-[var(--panel)] px-2.5 py-1 text-[12px] shadow-sm"
    >
      <Icon name="mic" size={13} className={recording ? "text-bad" : "text-ink-2"} />
      {recording
        ? held
          ? tr("Dictating to {name}: release to add it to the draft, Esc discards it", { name })
          : tr(
              "Dictating to {name}: press Stop dictation to add it to the draft, Esc discards it",
              { name },
            )
        : tr("Transcribing for {name}…", { name })}
    </p>
  );
}
