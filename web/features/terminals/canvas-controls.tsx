import { type FocusEvent, type FormEvent, type KeyboardEvent, useState } from "react";
import { Tip } from "@/components/ui/tooltip";
import { t as tr } from "../../i18n.ts";
import { AskCard, noSocket } from "./ask-card.tsx";
import { AgentText, AskPanel, answerOne } from "./ask-panel.tsx";
import { bringBlocked } from "./bring.ts";
import { focusOn } from "./canvas-camera.ts";
import { focusCard } from "./canvas-card.tsx";
import type { PanelPlace, Side } from "./canvas-layout.ts";
import { Peek } from "./canvas-peek.tsx";
import { setDraft, useDraft } from "./composer.tsx";
import { decides } from "./decisions.ts";
import { sendPrompt } from "./group-send.ts";
import { useKeyPress } from "./mobile.tsx";
import { rowText } from "./panel.tsx";
import type { TerminalInfo } from "./queries.ts";
import { TurnReplies } from "./turn-replies.tsx";

// What Tab stops at inside a panel.
export const FOCUSABLE =
  'button:not([disabled]), input, textarea, select, a[href], [tabindex]:not([tabindex="-1"])';

// The card's panel: what a card on the Canvas can be told without opening its Deck, beside the
// card: what it asks as options to click (or, unread, its screen and keys), the decision it
// ended on with a line to answer it, or a look at its screen, its last replies and a line for
// a prompt. One at
// a time, over the camera in the viewport's pixels (canvas-layout.ts panelAt), so it reads the
// same at any zoom; kept out of the camera's drag (data-no-pan). Esc goes back to the card.
export function CardControls({
  t,
  place,
  hold,
  noteSummary,
}: {
  t: TerminalInfo;
  place: PanelPlace;
  // The pointer and focus entering and leaving the panel, which keep it open.
  hold: {
    onPointerEnter: () => void;
    onPointerLeave: () => void;
    onFocus: () => void;
    onBlur: (e: FocusEvent<HTMLElement>) => void;
  };
  // «Summarize»: whether one is being written for this card, and how to ask for one.
  noteSummary?: { busy: boolean; ask: () => void };
}) {
  const name = rowText(t);
  // What the hook brought shows whatever the phase says: Claude may still read as working.
  const ask = t.agent?.ask;
  const asks = decides(t);
  // Esc goes back to the card with the panel still open (a second Esc there closes it). The
  // panel sits after the canvas, so Tab past its ends follows the cards' order instead: back
  // to its card before the first control, on to the next card after the last.
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      return focusCard(t.id);
    }
    if (e.key !== "Tab" || e.altKey || e.metaKey || e.ctrlKey) return;
    const stops = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (e.shiftKey && e.target === stops[0]) {
      e.preventDefault();
      return focusCard(t.id);
    }
    if (!e.shiftKey && e.target === stops.at(-1)) {
      const cards = [...document.querySelectorAll<HTMLElement>("[data-card]")];
      const next = cards[cards.findIndex((c) => c.dataset.card === t.id) + 1];
      if (!next) return;
      e.preventDefault();
      next.focus({ preventScroll: true });
    }
  };
  return (
    // A group, not a landmark: one shows for each card in reach.
    <fieldset
      data-no-pan
      data-controls={t.id}
      aria-label={asks ? tr("Answer {name}", { name }) : tr("Prompt {name}", { name })}
      onKeyDown={keys}
      {...hold}
      className="absolute z-30 m-0 min-w-0 overflow-y-auto overscroll-contain p-0 rounded-xl border border-line bg-[var(--panel)] text-[12px] shadow-lg"
      style={place}
    >
      {ask && ask.kind !== "decision" ? (
        <AskPanel
          key={ask.key}
          ask={ask}
          answer={answerOne(ask.id)}
          sent={() => focusCard(t.id)}
          draft={`${t.id}:${ask.key}`}
          terminal={t.id}
        />
      ) : ask?.kind === "decision" ? (
        <>
          {t.agent?.lastMessage && (
            <div className="max-h-40 overflow-y-auto border-b border-line px-2 py-1.5">
              <AgentText text={t.agent.lastMessage} />
            </div>
          )}
          <PromptLine t={t} name={name} />
        </>
      ) : asks ? (
        <Answer id={t.id} />
      ) : (
        <>
          <Peek id={t.id} />
          <TurnReplies
            t={t}
            limit={2}
            className="border-b border-line px-2 pt-1 pb-2 empty:hidden"
          />
          <PromptLine t={t} name={name} />
        </>
      )}
      {noteSummary && <Summarize t={t} {...noteSummary} />}
    </fieldset>
  );
}

// A cheap Claude model reads the agent's conversation and leaves what it says as a note.
// Only Claude's conversation is read for it (server/features/usage/summary.ts).
function Summarize({ t, busy, ask }: { t: TerminalInfo; busy: boolean; ask: () => void }) {
  const why =
    t.harness === "claude" ? null : tr("Only a Claude agent's conversation can be summarized.");
  const hint = `canvas-summary-hint-${t.id}`;
  return (
    <div className="flex items-center justify-end gap-2 border-t border-line px-2 py-1">
      {why && (
        <span id={hint} className="flex-1 text-[11px] text-ink-2">
          {why}
        </span>
      )}
      {(() => {
        const button = (
          <button
            type="button"
            className="btn-ghost px-1.5 py-0.5 text-[11px] aria-disabled:opacity-60"
            // Off but still reachable with Tab, so the reason is heard, and while it runs it keeps
            // the focus (a disabled button would drop it, and the controls with it).
            aria-disabled={busy || why !== null || undefined}
            aria-describedby={why ? hint : undefined}
            onClick={() => {
              if (!busy && !why) ask();
            }}
          >
            {busy ? tr("Summarizing…") : tr("Summarize as a note")}
          </button>
        );
        // With a reason it is said beside the button; otherwise what it does, on hover or focus.
        return why ? (
          button
        ) : (
          <Tip
            label={tr(
              "A cheap Claude model reads its conversation and leaves a note (0.25 USD cap)",
            )}
          >
            {button}
          </Tip>
        );
      })()}
    </div>
  );
}

// What the agent asks, as its terminal draws it, and the keys that answer it. Not `live`: the
// screen is read once (several decision cards show it at once; only the one in use polls).
export function Answer({ id, live = true }: { id: string; live?: boolean }) {
  const { press, keyNotice } = useKeyPress(id, false, noSocket);
  // The screen keeps to a few lines here: the phone's 40% of the window would cover the cards.
  return (
    <div className="[&_pre]:max-h-40">
      <p className="px-2 pt-1.5 text-ink-2">{tr("Options not read; answer from the screen.")}</p>
      <AskCard id={id} press={press} live={live} />
      {keyNotice && (
        <p role="alert" className="px-3 py-1.5 text-bad">
          {keyNotice}
        </p>
      )}
    </div>
  );
}

// A prompt for a free agent, pasted with Enter through /bring {text}: the server refuses a
// shell, a busy agent and one asking. Nothing is sent with the line empty, so an Enter never
// goes alone (it would confirm what the program asks). The draft is the phone's, per terminal.
// `sent`: where the focus goes once it went; its card on the Canvas by default.
export function PromptLine({
  t,
  name,
  sent = () => focusCard(t.id),
}: {
  t: TerminalInfo;
  name: string;
  sent?: () => void;
}) {
  const draft = useDraft(t.id);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const blocked = bringBlocked(t, true);
  const text = draft.trim();
  async function send(e: FormEvent) {
    e.preventDefault();
    if (!text || blocked || pending) return;
    setPending(true);
    setNotice("");
    const { sent: went, skipped } = await sendPrompt([t], text);
    setPending(false);
    // The agent is busy now and the line turns off: the focus goes on (its card by default).
    if (went.length) {
      setDraft(t.id, "");
      sent();
    } else
      setNotice(
        tr("Not sent: {reason}.", {
          reason: skipped[0]?.reason ?? tr("the server did not take it"),
        }),
      );
  }
  const edit = (value: string) => {
    if (!setDraft(t.id, value)) setNotice(tr("The browser cannot keep the draft."));
  };
  const hint = `canvas-prompt-hint-${t.id}`;
  return (
    <form onSubmit={send} className="flex flex-col gap-1.5 p-2">
      <div className="flex items-center gap-1.5">
        <input
          className="h-8 min-w-0 flex-1 rounded border border-line bg-[var(--bg)] px-2 text-[12px] aria-disabled:opacity-60"
          aria-label={tr("Prompt for {name}", { name })}
          name="prompt"
          autoComplete="off"
          // Off but still reachable with Tab, so the reason is heard: send() refuses anyway.
          aria-disabled={blocked ? true : undefined}
          aria-describedby={blocked ? hint : undefined}
          placeholder={blocked ? "" : tr("Prompt…")}
          value={draft}
          readOnly={Boolean(blocked)}
          onChange={(e) => edit(e.target.value)}
        />
        <button
          type="submit"
          className="btn btn-primary h-8 px-2.5"
          disabled={!text || Boolean(blocked) || pending}
        >
          {pending ? tr("Sending…") : tr("Send")}
        </button>
      </div>
      {blocked && (
        <p id={hint} className="text-ink-2">
          {blocked[0]?.toUpperCase()}
          {blocked.slice(1)}.
        </p>
      )}
      {notice && (
        <p role="alert" className="text-bad">
          {notice}
        </p>
      )}
    </form>
  );
}

const SIDE_TEXT: Record<Side, string> = {
  left: tr("to the left"),
  right: tr("to the right"),
  top: tr("above"),
  bottom: tr("below"),
};
const SIDE_PLACE: Record<Side, string> = {
  left: "left-2 top-1/2 -translate-y-1/2",
  right: "right-2 top-1/2 -translate-y-1/2",
  top: "top-2 left-1/2 -translate-x-1/2",
  // Under the group bar (bottom-14), beside the zoom controls at the bottom right.
  bottom: "bottom-3 left-1/2 -translate-x-1/2",
};

// The waiting cards out of sight, counted on the edge they lie past; a press brings the first
// of them into sight.
export function EdgeMarkers({ off }: { off: Record<Side, string[]> }) {
  return (
    <>
      {(Object.keys(SIDE_TEXT) as Side[]).map((side) => {
        const ids = off[side];
        const first = ids[0];
        if (!first) return null;
        const label = tr("{n} waiting {side}", { n: ids.length, side: SIDE_TEXT[side] });
        return (
          <Tip key={side} label={label}>
            <button
              type="button"
              data-edge={side}
              className={`btn absolute z-20 h-7 gap-1.5 px-2 text-[12px] shadow-sm ${SIDE_PLACE[side]}`}
              aria-label={label}
              onClick={() => focusOn(first)}
            >
              <span aria-hidden className="size-2 rounded-full bg-warn" />
              <span className="tabular-nums">{ids.length}</span>
            </button>
          </Tip>
        );
      })}
    </>
  );
}
