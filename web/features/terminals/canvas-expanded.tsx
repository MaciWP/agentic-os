import { useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { keysFor } from "../../../shared/interrupt.ts";
import { Icon } from "../../icons.tsx";
import { errorText } from "../../ui.tsx";
import { GitView } from "../git/tile.tsx";
import { ASK_KEYS, noSocket, useScreenText } from "./ask-card.tsx";
import { follow } from "./canvas-camera.ts";
import { PromptLine } from "./canvas-controls.tsx";
import type { CanvasVoice } from "./canvas-voice.tsx";
import { HarnessLogo } from "./logos.tsx";
import { useKeyPress } from "./mobile.tsx";
import { phaseOf, rowText } from "./panel.tsx";
import type { TerminalInfo } from "./queries.ts";
import { ConversationReader } from "./reader.tsx";

// The open card's size on screen, whatever the zoom.
export const EXPANDED = { w: 640, h: 440 };
const SCREEN_LINES = 40;

type Tab = "screen" | "changes" | "conversation";
const TAB_TEXT: Record<Tab, string> = {
  screen: "Screen",
  changes: "Changes",
  conversation: "Conversation",
};

// A card opened in its place (Space): its screen as text, read every ASK_POLL_MS while open and
// the page shows, never a live terminal; the keys that move through what it asks; a prompt for
// a free agent; its checkout's changes; and an agent's conversation. Esc closes it, the Esc
// button sends the key. The Deck stays one press away.
export function ExpandedCard({
  t,
  rect,
  z,
  following,
  voice,
  onClose,
  onOpen,
}: {
  t: TerminalInfo;
  rect: { x: number; y: number };
  z: number;
  // The camera follows this card and the cards it launches.
  following: boolean;
  voice: CanvasVoice;
  onClose: () => void;
  onOpen: () => void;
}) {
  const name = rowText(t);
  const agent = t.harness === "claude" || t.harness === "codex";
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
      aria-label={`${name}, open`}
      onKeyDown={close}
      className="absolute z-30 flex flex-col overflow-hidden rounded-[12px] border border-[var(--accent)] bg-[var(--panel)] text-[12px] shadow-2xl"
      style={{
        left: rect.x,
        top: rect.y,
        width: EXPANDED.w,
        height: EXPANDED.h,
        transform: `scale(${1 / z})`,
        transformOrigin: "top left",
      }}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-2.5 py-1.5">
        <HarnessLogo kind={t.harness} size={14} />
        <span className="min-w-0 truncate font-medium text-[13px]">{name}</span>
        <span className={`shrink-0 text-[11px] ${phaseOf(t).text}`}>{phaseOf(t).label}</span>
        <div role="tablist" aria-label="Views" className="ml-auto flex gap-0.5" onKeyDown={arrows}>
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
              className={`btn-ghost h-7 px-2 ${tab === k ? "bg-[var(--hover)] font-medium" : ""}`}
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
            {recording ? "Stop dictation" : "Dictate"}
          </button>
        )}
        <button
          type="button"
          className={`btn h-7 px-2 ${following ? "bg-[var(--hover)] text-[var(--accent)]" : ""}`}
          aria-pressed={following}
          title="Keep this card and the agents it launches in sight"
          onClick={() => follow(following ? null : t.id)}
        >
          Follow
        </button>
        <button type="button" className="btn h-7 gap-1 px-2" onClick={onOpen}>
          <Icon name="external" size={12} />
          Open in the Deck
        </button>
        <button
          type="button"
          className="btn-ghost size-7 justify-center p-0"
          aria-label="Close (Esc)"
          title="Close (Esc)"
          onClick={onClose}
        >
          <Icon name="close" size={14} />
        </button>
      </header>
      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={tabId(tab)}
        className="relative flex min-h-0 flex-1 flex-col"
      >
        {tab === "screen" ? (
          <Screen t={t} name={name} agent={agent} />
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

// The terminal as text, the keys it may need, an interrupt where it is safe, and a prompt.
function Screen({ t, name, agent }: { t: TerminalInfo; name: string; agent: boolean }) {
  const q = useScreenText(t.id);
  const { press, keyNotice } = useKeyPress(t.id, false, noSocket);
  const client = useQueryClient();
  const [stopNotice, setStopNotice] = useState("");
  // One interrupt at a time: two quick Esc open Claude Code's rewind menu.
  const [pending, setPending] = useState(false);
  const stop = keysFor(t);
  // The state read now, not the last one shown: a turn that has since turned into a
  // permission would take the Esc as a "no".
  const interrupt = async () => {
    setStopNotice("");
    setPending(true);
    try {
      await client.refetchQueries({ queryKey: ["terminals"], exact: true }, { throwOnError: true });
      const now = client
        .getQueryData<{ terminals: TerminalInfo[] }>(["terminals"])
        ?.terminals.find((x) => x.id === t.id);
      const keys = now && keysFor(now);
      if (!keys) return setStopNotice("It is no longer at work; nothing was sent.");
      for (const key of keys) press(key);
    } catch {
      setStopNotice("Could not check its state; nothing was sent.");
    } finally {
      setPending(false);
    }
  };
  const lines = q.data?.text
    .split("\n")
    .map((line) => line.trimEnd())
    .slice(-SCREEN_LINES);
  return (
    <>
      {q.error ? (
        <p role="alert" className="px-3 py-2 text-bad">
          Could not read the terminal: {errorText(q.error)}.
        </p>
      ) : (
        <pre
          data-screen
          className="min-h-0 flex-1 overflow-auto bg-term-bg px-3 py-2 font-mono text-[11px] leading-snug whitespace-pre-wrap break-words text-white/90"
        >
          {lines ? lines.join("\n") : "Reading the terminal…"}
        </pre>
      )}
      <div className="flex shrink-0 items-center gap-1 border-t border-line px-2 py-1.5">
        {ASK_KEYS.map(([label, key]) => (
          <button
            key={key}
            type="button"
            className="btn h-7 min-w-9 justify-center px-2"
            aria-label={`Press ${label}`}
            onClick={() => press(key)}
          >
            {label}
          </button>
        ))}
        {stop && (
          <button
            type="button"
            className="btn btn-danger ml-auto h-7 gap-1 px-2"
            // Not `disabled`: that would drop the focus, and Esc would reach nothing.
            aria-disabled={pending}
            onClick={() => {
              if (!pending) void interrupt();
            }}
          >
            <Icon name="stop" size={12} />
            Interrupt
          </button>
        )}
      </div>
      {(keyNotice || stopNotice) && (
        <p role="alert" className="px-3 pb-1.5 text-bad">
          {keyNotice || stopNotice}
        </p>
      )}
      {agent && (
        <div className="shrink-0 border-t border-line">
          <PromptLine t={t} name={name} />
        </div>
      )}
    </>
  );
}
