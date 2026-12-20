import { type KeyboardEvent, lazy, Suspense, useEffect, useRef, useState } from "react";
import { Tip } from "@/components/ui/tooltip";
import { t as tr } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { isMacClient } from "../../keys.ts";
import { GitView } from "../git/tile.tsx";
import { follow } from "./canvas-camera.ts";
import type { CanvasVoice } from "./canvas-voice.tsx";
import { HarnessLogo } from "./logos.tsx";
import { phaseOf, rowText } from "./panel.tsx";
import type { TerminalInfo } from "./queries.ts";
import { ConversationReader, canRead } from "./reader.tsx";
import { useInterrupt } from "./reader-controls.tsx";

// The open card's size on screen, whatever the zoom: room for a terminal of about 120 columns,
// which the PTY is fitted to while it shows here (and fitted back by the Deck).
export const EXPANDED = { w: 960, h: 600 };
// Never past the Canvas's viewport less reveal's margin on each side (canvas-layout.ts), with
// some slack: a small window still shows all of it, and the card it covers stays well in sight,
// so focusing that card moves no camera (a rounding at the very margin would) and ends no follow.
const ROOM = 2 * 24 + 16;
export const openSize = (view: { w: number; h: number }) => ({
  w: Math.max(320, Math.min(EXPANDED.w, view.w - ROOM)),
  h: Math.max(240, Math.min(EXPANDED.h, view.h - ROOM)),
});

const TerminalView = lazy(() => import("./window.tsx").then((m) => ({ default: m.TerminalView })));

type Tab = "screen" | "changes" | "conversation";
const TAB_TEXT: Record<Tab, string> = {
  screen: tr("Screen"),
  changes: tr("Changes"),
  conversation: tr("Conversation"),
};

// A card opened in its place (Space, a double click or a tap): the live terminal, typed into as
// in the Deck, never taken from another window that holds it ("Bring here" there); its
// checkout's changes; and an agent's conversation. Esc goes to the terminal, so ⌘Esc
// (Ctrl+Shift+Backspace off a Mac) closes it from anywhere in the card; outside the terminal Esc
// does too. The Deck stays one press away.
export function ExpandedCard({
  t,
  rect,
  box,
  z,
  following,
  voice,
  onClose,
  onOpen,
}: {
  t: TerminalInfo;
  rect: { x: number; y: number };
  // Its size on screen (openSize).
  box: { w: number; h: number };
  z: number;
  // The camera follows this card and the cards it launches.
  following: boolean;
  voice: CanvasVoice;
  onClose: () => void;
  onOpen: () => void;
}) {
  const name = rowText(t);
  const agent = canRead(t);
  const tabs: Tab[] = agent ? ["screen", "changes", "conversation"] : ["screen", "changes"];
  const [tab, setTab] = useState<Tab>("screen");
  // The focus goes into the open card, which covers the card's button: Esc then reaches it.
  const self = useRef<HTMLElement>(null);
  useEffect(() => {
    self.current
      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.focus({ preventScroll: true });
  }, []);
  const tabId = (k: Tab) => `tab-${t.id}-${k}`;
  const panelId = `panel-${t.id}`;
  // Another card's dictation is under way: this card's button waits for it.
  const mine = voice.pinned === t.id;
  const recording = mine && voice.dictation.phase === "recording";
  const close = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };
  // ⌘Esc (Ctrl+Shift+Backspace elsewhere) before the terminal sees it, which keeps a plain Esc.
  const leave = (e: KeyboardEvent<HTMLElement>) => {
    if (!LEAVE.is(e)) return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };
  const arrows = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length] ?? "screen";
    setTab(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };
  return (
    <section
      ref={self}
      data-no-pan
      data-expanded={t.id}
      aria-label={tr("{name}, open", { name })}
      aria-keyshortcuts={LEAVE.aria}
      onKeyDownCapture={leave}
      onKeyDown={close}
      className="float-glass enter-fade absolute z-[var(--z-canvas-float)] flex flex-col overflow-hidden rounded-xl border-[var(--accent)] text-xs"
      style={{
        left: rect.x,
        top: rect.y,
        width: box.w,
        height: box.h,
        transform: `scale(${1 / z})`,
        transformOrigin: "top left",
      }}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-glass-line bg-[var(--glass-surface-subtle)] px-2.5 py-1.5">
        <HarnessLogo kind={t.harness} size={14} />
        <span className="min-w-0 truncate text-ui font-medium">{name}</span>
        <span className={`shrink-0 text-2xs ${phaseOf(t).text}`}>{phaseOf(t).label}</span>
        <div
          role="tablist"
          aria-label={tr("Views")}
          className="ml-auto flex gap-0.5"
          onKeyDown={arrows}
        >
          {tabs.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              id={tabId(k)}
              aria-controls={panelId}
              data-tab={k}
              aria-selected={tab === k}
              tabIndex={tab === k ? 0 : -1}
              className={`btn-ghost h-7 px-2 ${tab === k ? "bg-[var(--glass-selected)] font-medium text-ink" : ""}`}
              onClick={() => setTab(k)}
            >
              {TAB_TEXT[k]}
            </button>
          ))}
        </div>
        {agent && voice.configured && (
          <button
            type="button"
            className={`btn h-7 gap-1 px-2 ${recording ? "text-bad" : ""}`}
            disabled={voice.dictation.phase !== "idle" && !recording}
            onClick={() => voice.toggle(t.id)}
          >
            <Icon name="mic" size={12} />
            {recording ? tr("Stop dictation") : tr("Dictate")}
          </button>
        )}
        <Tip label={tr("Keep this card and the agents it launches in sight")}>
          <button
            type="button"
            className={`btn h-7 px-2 ${following ? "bg-[var(--glass-selected)] text-[var(--accent)]" : ""}`}
            aria-pressed={following}
            onClick={() => follow(following ? null : t.id)}
          >
            {tr("Follow")}
          </button>
        </Tip>
        <button type="button" className="btn h-7 gap-1 px-2" onClick={onOpen}>
          <Icon name="external" size={12} />
          {tr("Open in the Deck")}
        </button>
        <Tip label={tr("Close ({key})", { key: LEAVE.text })}>
          <button
            type="button"
            className="btn-ghost size-7 justify-center p-0"
            aria-label={tr("Close ({key})", { key: LEAVE.text })}
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        </Tip>
      </header>
      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={tabId(tab)}
        className="relative flex min-h-0 flex-1 flex-col"
      >
        {tab === "screen" ? (
          <Screen t={t} onOpen={onOpen} />
        ) : tab === "changes" ? (
          <GitView location={t.location} />
        ) : (
          <ConversationReader
            info={t}
            font={11}
            status={false}
            onTerminal={() => setTab("screen")}
          />
        )}
      </div>
    </section>
  );
}

// The live terminal, fitted to the card, and an interrupt where it is safe.
function Screen({ t, onOpen }: { t: TerminalInfo; onOpen: () => void }) {
  // One interrupt at a time, on the state read now (reader-controls.tsx).
  const { stop, pending, notice, interrupt } = useInterrupt(t);
  // The keys go to the terminal once it shows, if they are still on the Screen tab the card
  // opened on: a control picked meanwhile keeps them.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const until = Date.now() + 5000;
    const look = () => {
      const field = box.current?.querySelector<HTMLElement>("[data-terminal-screen] textarea");
      if (!field) {
        if (Date.now() < until) frame = requestAnimationFrame(look);
        return;
      }
      const at = document.activeElement;
      const card = box.current?.closest("[data-expanded]");
      if (at?.getAttribute("role") === "tab" && card?.contains(at))
        field.focus({ preventScroll: true });
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <>
      <div ref={box} className="min-h-0 flex-1">
        <Suspense fallback={<p className="px-3 py-2 text-ink-2">{tr("Opening the terminal…")}</p>}>
          <TerminalView id={t.id} compact autoFocus={false} onOpen={onOpen} />
        </Suspense>
      </div>
      {/* The Canvas's zoom buttons sit over the bottom right: the interrupt stays left. */}
      <div className="flex shrink-0 items-center gap-2 border-t border-glass-line px-2 py-1.5">
        {stop && (
          <button
            type="button"
            className="btn btn-danger h-7 gap-1 px-2"
            // Not `disabled`: that would drop the focus.
            aria-disabled={pending}
            onClick={() => {
              if (!pending) void interrupt();
            }}
          >
            <Icon name="stop" size={12} />
            {tr("Interrupt")}
          </button>
        )}
        <span className="text-2xs text-ink-2">
          {tr("{key}: back to the card", { key: LEAVE.text })}
        </span>
      </div>
      {notice && (
        <p role="alert" className="px-3 pb-1.5 text-bad">
          {notice}
        </p>
      )}
    </>
  );
}

// Off the Mac, Windows keeps Ctrl+Esc (Start), Alt+Esc and Ctrl+Shift+Esc for itself.
const LEAVE = isMacClient()
  ? {
      text: "⌘Esc",
      aria: "Meta+Escape",
      is: (e: KeyboardEvent<HTMLElement>) => e.key === "Escape" && e.metaKey,
    }
  : {
      text: "Ctrl+Shift+Backspace",
      aria: "Control+Shift+Backspace",
      is: (e: KeyboardEvent<HTMLElement>) => e.key === "Backspace" && e.ctrlKey && e.shiftKey,
    };
