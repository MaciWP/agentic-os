import { type FormEvent, type KeyboardEvent, useState } from "react";
import { AskCard, noSocket } from "./ask-card.tsx";
import { bringBlocked } from "./bring.ts";
import { focusOn } from "./canvas-camera.ts";
import type { Side } from "./canvas-layout.ts";
import { setDraft, useDraft } from "./composer.tsx";
import { sendPrompt } from "./group-send.ts";
import { useKeyPress } from "./mobile.tsx";
import { phaseOf, rowText } from "./panel.tsx";
import type { TerminalInfo } from "./queries.ts";

const WIDTH = 300;

// What a card on the Canvas can be told without opening its Deck, under the card: the keys
// that answer what it asks, or a line for a prompt. A sibling of the card's button (a button
// holds no controls), drawn at the screen's size whatever the zoom, and kept out of the
// camera's drag (data-no-pan). Esc goes back to the card.
export function CardControls({
  t,
  rect,
  z,
  noteSummary,
}: {
  t: TerminalInfo;
  rect: { x: number; y: number; w: number; h: number };
  z: number;
  // «Summarize»: whether one is being written for this card, and how to ask for one.
  noteSummary?: { busy: boolean; ask: () => void };
}) {
  const name = rowText(t);
  const asks = phaseOf(t).key === "asks";
  const back = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    toCard(t.id);
  };
  return (
    // A group, not a landmark: one shows for each card in reach.
    <fieldset
      data-no-pan
      data-controls={t.id}
      aria-label={asks ? `Answer ${name}` : `Prompt ${name}`}
      onKeyDown={back}
      className="absolute z-10 m-0 min-w-0 overflow-hidden p-0 rounded-[10px] border border-line bg-[var(--panel)] text-[12px] shadow-lg"
      style={{
        left: rect.x,
        // Over the card's lower edge, so the pointer crosses no gap on its way down.
        top: rect.y + rect.h - 2 / z,
        width: Math.max(WIDTH, rect.w * z),
        transform: `scale(${1 / z})`,
        transformOrigin: "top left",
      }}
    >
      {asks ? <Answer id={t.id} /> : <PromptLine t={t} name={name} />}
      {noteSummary && <Summarize t={t} {...noteSummary} />}
    </fieldset>
  );
}

// A cheap Claude model reads the agent's conversation and leaves what it says as a note.
// Only Claude's conversation is read for it (server/features/usage/summary.ts).
function Summarize({ t, busy, ask }: { t: TerminalInfo; busy: boolean; ask: () => void }) {
  const why =
    t.harness === "claude" ? null : "Only a Claude agent's conversation can be summarized.";
  const hint = `canvas-summary-hint-${t.id}`;
  return (
    <div className="flex items-center justify-end gap-2 border-t border-line px-2 py-1">
      {why && (
        <span id={hint} className="flex-1 text-[11px] text-ink-2">
          {why}
        </span>
      )}
      <button
        type="button"
        className="btn-ghost px-1.5 py-0.5 text-[11px] aria-disabled:opacity-60"
        // Off but still reachable with Tab, so the reason is heard, and while it runs it keeps
        // the focus (a disabled button would drop it, and the controls with it).
        aria-disabled={busy || why !== null || undefined}
        aria-describedby={why ? hint : undefined}
        title={
          why
            ? undefined
            : "A cheap Claude model reads its conversation and leaves a note (0.25 USD cap)"
        }
        onClick={() => {
          if (!busy && !why) ask();
        }}
      >
        {busy ? "Summarizing…" : "Summarize as a note"}
      </button>
    </div>
  );
}

const toCard = (id: string) =>
  document.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)?.focus();

// What the agent asks, as its terminal draws it, and the keys that answer it.
function Answer({ id }: { id: string }) {
  const { press, keyNotice } = useKeyPress(id, false, noSocket);
  // The screen keeps to a few lines here: the phone's 40% of the window would cover the cards.
  return (
    <div className="[&_pre]:max-h-40">
      <AskCard id={id} press={press} />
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
export function PromptLine({ t, name }: { t: TerminalInfo; name: string }) {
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
    const { sent, skipped } = await sendPrompt([t], text);
    setPending(false);
    // The agent is busy now and the line turns off: the focus goes back to its card.
    if (sent.length) {
      setDraft(t.id, "");
      toCard(t.id);
    } else setNotice(`Not sent: ${skipped[0]?.reason ?? "the server did not take it"}.`);
  }
  const edit = (value: string) => {
    if (!setDraft(t.id, value)) setNotice("The browser cannot keep the draft.");
  };
  const hint = `canvas-prompt-hint-${t.id}`;
  return (
    <form onSubmit={send} className="flex flex-col gap-1.5 p-2">
      <div className="flex items-center gap-1.5">
        <input
          className="h-8 min-w-0 flex-1 rounded border border-line bg-[var(--bg)] px-2 text-[12px] aria-disabled:opacity-60"
          aria-label={`Prompt for ${name}`}
          // Off but still reachable with Tab, so the reason is heard: send() refuses anyway.
          aria-disabled={blocked ? true : undefined}
          aria-describedby={blocked ? hint : undefined}
          placeholder={blocked ? "" : "Prompt…"}
          value={draft}
          readOnly={Boolean(blocked)}
          onChange={(e) => edit(e.target.value)}
        />
        <button
          type="submit"
          className="btn btn-primary h-8 px-2.5"
          disabled={!text || Boolean(blocked) || pending}
        >
          {pending ? "Sending…" : "Send"}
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
  left: "to the left",
  right: "to the right",
  top: "above",
  bottom: "below",
};
const SIDE_PLACE: Record<Side, string> = {
  left: "left-2 top-1/2 -translate-y-1/2",
  right: "right-2 top-1/2 -translate-y-1/2",
  top: "top-2 left-1/2 -translate-x-1/2",
  bottom: "bottom-14 left-1/2 -translate-x-1/2",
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
        const label = `${ids.length} waiting ${SIDE_TEXT[side]}`;
        return (
          <button
            key={side}
            type="button"
            data-edge={side}
            className={`btn absolute z-20 h-7 gap-1.5 px-2 text-[12px] shadow-sm ${SIDE_PLACE[side]}`}
            aria-label={label}
            title={label}
            onClick={() => focusOn(first)}
          >
            <span aria-hidden className="size-2 rounded-full bg-warn" />
            <span className="tabular-nums">{ids.length}</span>
          </button>
        );
      })}
    </>
  );
}
