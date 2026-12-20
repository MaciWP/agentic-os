import { type KeyboardEvent, memo, useState } from "react";
import { t as tr } from "../../i18n.ts";
import { AgentText, AskPanel, answerOne } from "./ask-panel.tsx";
import { focusCard } from "./canvas-card.tsx";
import { Answer, PromptLine } from "./canvas-controls.tsx";
import { SameQuestions } from "./canvas-group.tsx";
import { DECISION_HEAD, type Detail, type Rect } from "./canvas-layout.ts";
import type { SameAsk } from "./canvas-selection.ts";
import { askLine } from "./decisions.ts";
import { rowText } from "./panel.tsx";
import type { TerminalInfo } from "./queries.ts";

// What an agent asks, answered on its own card, grown in its place (canvas-layout.ts DECISION)
// with the look of a crew's "Decision for you": what the user asked it, what it said last, and
// the answer: its hook's questions or plan as numbered options (ask-panel.tsx), a line for a
// decision in prose, or its screen and keys when its options were not read. Agents asking the
// same can be answered together, after a yes that names them. Far away it shows only the
// question, large, and «Answer here» brings it close. Esc goes back to the card's head.
// Memoised, with stable callbacks: the Canvas re-renders on every camera frame.
export const DecisionBody = memo(function DecisionBody({
  t,
  rect,
  detail,
  group,
  nameOf,
  deckId,
  onOpen,
  onSent,
  onHere,
  live,
}: {
  t: TerminalInfo;
  rect: Rect;
  detail: Detail;
  // The agents that ask the very same, this one among them.
  group: SameAsk | undefined;
  nameOf: (id: string) => string;
  deckId: string;
  onOpen: (deck: string, tile: string) => void;
  // Answered; `gone`: every agent the answer reached.
  onSent: (id: string, gone?: readonly string[]) => void;
  onHere: (id: string) => void;
  // The pointer or the focus is on it: its screen, when shown, is read live.
  live: boolean;
}) {
  const [together, setTogether] = useState(false);
  const name = rowText(t);
  const ask = t.agent?.ask;
  const line = askLine(t);
  const box = {
    left: rect.x,
    top: rect.y + DECISION_HEAD,
    width: rect.w,
    height: rect.h - DECISION_HEAD,
  };
  if (detail === "far")
    return (
      <div className="absolute flex flex-col gap-4 px-5 pb-5" style={box}>
        <p className="m-0 line-clamp-4 font-semibold text-[30px] text-ink leading-tight">
          {line.text || line.kind}
        </p>
        <button
          type="button"
          className="btn btn-primary mt-auto h-14 self-start px-6 text-2xl"
          onClick={() => onHere(t.id)}
        >
          {/* The name heard starts with the words seen (voice control), then says whose. */}
          {tr("Answer here")}
          <span className="sr-only">: {name}</span>
        </button>
      </div>
    );
  // What the user asked it, unless its title already says it; what it said last, in two
  // lines, unless the decision is that very text (then it shows whole).
  const asked = t.agent?.prompt && t.agent.prompt !== name ? t.agent.prompt : undefined;
  const said =
    ask?.kind !== "decision" && t.agent?.lastMessage ? plain(t.agent.lastMessage) : undefined;
  const back = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    focusCard(t.id);
  };
  return (
    // A group, not a landmark: many decisions would fill the landmark list.
    <fieldset
      data-controls={t.id}
      aria-label={tr("Decision for you: {name}", { name })}
      onKeyDown={back}
      className="absolute m-0 flex min-w-0 flex-col border-0 p-0 text-ui"
      style={box}
    >
      {/* Its questions read at the card's size: 15 px, options 13 px; a plan's box keeps to
          128 px so its three answers stay in sight above the footer. */}
      <div
        data-scrolls
        className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain px-2 pt-2 [&_.text-\[11px\]]:text-xs [&_.text-\[12px\]]:text-ui [&_p.font-medium]:font-semibold [&_p.font-medium]:text-[0.9375rem] [&_.max-h-48]:max-h-32"
      >
        {(asked || said) && (
          <div className="flex flex-col gap-0.5 px-2 text-ink-2">
            {asked && (
              <p className="m-0 truncate">
                <b className="font-semibold">{tr("You asked")}</b> {asked}
              </p>
            )}
            {said && (
              <p className="m-0 line-clamp-2">
                <b className="font-semibold">{tr("It said")}</b> {said}
              </p>
            )}
          </div>
        )}
        {/* The question as its title, where the answer below does not show it: only a question
            read apart, never the last message the answer shows whole. */}
        {(!ask || ask.kind === "decision") && t.agent?.question && (
          <p className="m-0 line-clamp-3 px-2 font-semibold text-[0.9375rem] text-ink">
            {line.text}
          </p>
        )}
        {group && together ? (
          <div className="flex flex-col gap-2 px-2 pb-2">
            <SameQuestions
              group={group}
              nameOf={nameOf}
              onDone={() =>
                onSent(
                  t.id,
                  group.members.map((m) => m.id),
                )
              }
            />
            <button
              type="button"
              className="btn-ghost self-start"
              onClick={() => setTogether(false)}
            >
              {tr("Answer only {name}", { name })}
            </button>
          </div>
        ) : ask && ask.kind !== "decision" ? (
          <AskPanel
            key={ask.key}
            ask={ask}
            answer={answerOne(ask.id)}
            sent={() => onSent(t.id)}
            draft={`${t.id}:${ask.key}`}
          />
        ) : ask?.kind === "decision" ? (
          <>
            {t.agent?.lastMessage && (
              <div className="mx-2 rounded-sm border border-line bg-[var(--bg)] px-2.5 py-2">
                <AgentText text={t.agent.lastMessage} />
              </div>
            )}
            <PromptLine t={t} name={name} sent={() => onSent(t.id)} />
          </>
        ) : (
          <Answer id={t.id} live={live} />
        )}
      </div>
      <footer className="flex min-w-0 items-center gap-2 border-line border-t px-3.5 py-1 text-xs text-ink-2">
        {group && !together && (
          <button
            type="button"
            className="btn-ghost min-w-0 gap-1 truncate px-1.5"
            onClick={() => setTogether(true)}
          >
            {tr("Same as {n} more ·", { n: group.members.length - 1 })}{" "}
            <span className="font-semibold text-warn">{tr("Answer all…")}</span>
          </button>
        )}
        <span className="flex-1" />
        <span aria-hidden className="shrink-0">
          <kbd>J</kbd> <kbd>K</kbd> {tr("next")}
        </span>
        <button
          type="button"
          className="btn-ghost shrink-0 px-1.5"
          onClick={() => onOpen(deckId, t.id)}
        >
          {tr("Open terminal")} <span aria-hidden>↗</span>
        </button>
      </footer>
    </fieldset>
  );
});

// Markdown's marks off and the lines run together, for a two-line glimpse.
const plain = (md: string) =>
  md
    .replace(/\*\*|__|`/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
