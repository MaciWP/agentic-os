import { type CSSProperties, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { plural, t as tr } from "../../i18n.ts";
import { isSwitchKey, switchKeyLabel } from "../../keys.ts";
import { reduced } from "../../motion.ts";
import { blocksOf, byBlock, groupByState } from "./deck-blocks.ts";
import { DeckStatus, type DeckSummary, useDeckSummaries } from "./deck-view.tsx";
import type { Workspace } from "./decks.ts";
import { isPanel } from "./grid-state.ts";
import { asksPermission, phaseOf, rowText, waitColor, waitPillText } from "./panel.tsx";

// How many of a Deck's terminals its card lists; the rest are counted.
const ROWS = 4;
const KBD =
  "rounded-[5px] border border-glass-line bg-[rgb(255_255_255/0.045)] px-1.5 font-mono text-[12px] text-ink";
const KEYS = [
  ["← →", tr("to move")],
  ["Enter", tr("to open")],
  ["Esc", tr("to close")],
  ["1–9", tr("to go to one")],
  [switchKeyLabel(), tr("to switch Deck")],
] as const;

// The rail's order (deck-tabs.tsx): by block, and inside a block the most pressing first.
const railOrder = (views: DeckSummary[], workspace: Workspace) =>
  byBlock(
    groupByState(views, (v) => v.rank).flatMap((g) => g.items),
    workspace,
  ).flatMap((g) => g.items);

// Where a card sits from the one in hand (direction A, 12-13, the user's pick "Sí, al final"):
// the next ones fan up and back to the right, the ones before slide away to the left, clear of the
// one in hand so its state is never cut. Faces stay
// opaque, so a card never shows the text of the one behind it; past two steps a card is gone.
// The card in hand faces the user, flat; up to SIDE neighbours a side recede and turn towards it,
// in steps of the card's own width, so the whole fan fits a card width of `min(560px, 34vw)`.
const SIDE = 3;
// The card's width, as its `w-[min(560px,34vw)]` class below says.
const CARD_W = "min(560px, 34vw)";
function stackStyle(offset: number): CSSProperties {
  const far = Math.abs(offset);
  const side = Math.sign(offset);
  const shift = far === 0 ? 0 : 56 + (far - 1) * 20;
  // Gentle diagonal lift (`stack=dan`, 12-18) with opaque faces and a 28 deg turn (sin 28° ≈ 0.47
  // > 0.3 for DOMMatrix.m13) so every neighbour fits on screen with its title readable.
  const lift = -offset * 10 + far * 4;
  return {
    transform: `translateX(${side * shift}%) translateY(${lift}px) translateZ(${-far * 115}px) rotateY(${-side * (far ? 28 : 0)}deg)`,
    zIndex: 10 - far,
    opacity: far > SIDE ? 0 : 1,
    // A card after the one in hand hides its left 44 % behind it: its content starts in sight.
    // Of the card's own width (CARD_W): a padding in % would be the list's.
    ...(offset > 0 ? { paddingLeft: `calc(${CARD_W} * 0.44 + 1.25rem)` } : {}),
  };
}

// What a card says to a screen reader beside its name: its block, its state and its size.
function described(v: DeckSummary, block: string | null) {
  const state = v.loud
    ? waitPillText(v.loud, v.loud === "asks" && !!v.lead && asksPermission(v.lead))
    : (v.unknown ?? v.phase?.label);
  return [
    block && tr("Block {name}", { name: block }),
    state,
    v.line,
    plural(v.size, { one: "{n} terminal", other: "{n} terminals" }),
  ]
    .filter(Boolean)
    .join(". ");
}

// Every Deck as a card in a 3D stack: ← → (or 1-9) pick one, Enter or a click on it opens it, Esc
// closes. A modal <dialog>, so its keys never reach a terminal and Esc in a terminal stays the
// terminal's. With reduced motion the cards lie flat in a grid, in the same order. The order is
// the rail's, kept while it is open so a card never moves under the pick; states stay live.
export function DeckSwitcher({
  workspace,
  current,
  onOpen,
  onClose,
  hold,
}: {
  workspace: Workspace;
  current: string;
  onOpen: (id: string) => void;
  onClose: () => void;
  // Opened by the switch key: starts one Deck that way, and letting Alt go opens the pick.
  hold?: 1 | -1;
}) {
  const summaries = useDeckSummaries(workspace);
  const terminals = summaries.terminals;
  const ranked = railOrder(summaries.views, workspace);
  const [order] = useState(() => ranked.map((v) => v.deck.id));
  const views = [
    ...order.flatMap((id) => ranked.find((v) => v.deck.id === id) ?? []),
    ...ranked.filter((v) => !order.includes(v.deck.id)),
  ];
  const blocks = blocksOf(workspace);
  // The pick goes by Deck, not by place, so a Deck that leaves never hands Enter another one.
  const step = (from: number, by: number) =>
    views[(from + by + views.length) % views.length]?.deck.id;
  const [pick, setPick] = useState(() =>
    hold
      ? (step(
          views.findIndex((v) => v.deck.id === current),
          hold,
        ) ?? current)
      : current,
  );
  const at = Math.max(
    0,
    views.findIndex((v) => v.deck.id === pick),
  );
  // The switch key (keys.ts) while open moves the pick, round the ends; Alt let go opens it. On the window's capture phase, so a
  // focused terminal never sees the keys. `live` keeps the listeners on this render's values.
  const live = useRef({ at, step, onOpen, pick });
  live.current = { at, step, onOpen, pick };
  useEffect(() => {
    let held = !!hold;
    const down = (e: globalThis.KeyboardEvent) => {
      if (!isSwitchKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      held = true;
      const next = live.current.step(live.current.at, e.shiftKey ? -1 : 1);
      if (next) setPick(next);
    };
    const up = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Alt" || !held) return;
      // Alt alone would focus the browser's menu on Windows.
      e.preventDefault();
      held = false;
      live.current.onOpen(live.current.pick);
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
    };
  }, [hold]);
  const [flat] = useState(reduced);
  const dialog = useRef<HTMLDialogElement>(null);
  const cards = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  // The card in hand holds the focus, so Enter opens it and a screen reader names it; in the
  // flat grid it scrolls into sight.
  useEffect(() => {
    cards.current[at]?.focus({ preventScroll: !flat });
  }, [at, flat]);
  // What waits, the most pressing first: the header names it even when its card is out of sight.
  const waiting = views.filter((v) => v.loud && v.deck.id !== pick).sort((a, b) => a.rank - b.rank);
  const first = waiting[0];
  const last = views.length - 1;
  const go = (i: number) => {
    const v = views[i];
    if (v) setPick(v.deck.id);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? Math.min(last, at + 1)
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? Math.max(0, at - 1)
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : /^[1-9]$/.test(e.key) && Number(e.key) <= views.length
                ? Number(e.key) - 1
                : null;
    if (next === null) return;
    e.preventDefault();
    go(next);
  };
  return (
    <dialog
      ref={dialog}
      aria-label={tr("Deck stack")}
      onClose={onClose}
      onKeyDown={onKeyDown}
      // A click anywhere off the cards closes it, as Esc does: the list and the header cover
      // most of the dim, so the target is rarely the dialog itself.
      onClick={(e) => {
        if (!(e.target as Element).closest("button")) dialog.current?.close();
      }}
      className="enter-rise m-0 grid h-dvh max-h-none w-dvw max-w-none grid-rows-[auto_1fr] gap-6 overflow-hidden bg-[radial-gradient(65%_55%_at_50%_42%,rgb(24_42_62/0.58),rgb(5_8_13/0.88))] px-[clamp(1rem,5vw,4.5rem)] py-[clamp(1rem,5vh,3rem)] text-ink backdrop-blur-[16px] backdrop:bg-transparent"
    >
      <header className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <div className="min-w-0">
          <p className="text-ink-2 text-xs uppercase tracking-[0.08em]">{tr("Deck stack")}</p>
          <h2 className="font-semibold text-[28px] leading-tight">
            {plural(views.length, { one: "Your {n} Deck", other: "Your {n} Decks" })}
          </h2>
          {/* Where the card in hand sits; its name says the same to a screen reader. */}
          {!flat && (
            <p aria-hidden data-part="position" className="text-ink-2 text-sm tabular-nums">
              {tr("{n} of {total}", { n: at + 1, total: views.length })}
            </p>
          )}
        </div>
        {first?.loud && (
          <button
            type="button"
            data-part="first-wait"
            style={{ "--kc": waitColor(first.loud) } as CSSProperties}
            className="flex min-h-8 min-w-0 max-w-[min(32rem,100%)] items-center gap-2 rounded-lg border border-[color-mix(in_oklab,var(--kc)_55%,transparent)] bg-[color-mix(in_oklab,var(--kc)_14%,transparent)] px-2.5 text-left text-sm hover:bg-[color-mix(in_oklab,var(--kc)_24%,transparent)]"
            onClick={() => setPick(first.deck.id)}
          >
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-[var(--kc)]" />
            <span className="min-w-0 truncate">
              {waiting.length > 1
                ? tr("{name} and {n} more wait for you", {
                    name: first.text || first.label,
                    n: waiting.length - 1,
                  })
                : tr("{name} waits for you", { name: first.text || first.label })}
            </span>
          </button>
        )}
        <p className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-2 text-xs">
          {KEYS.map(([keys, words]) => (
            <span key={keys} className="flex items-center gap-1.5">
              <kbd className={KBD}>{keys}</kbd>
              {words}
            </span>
          ))}
        </p>
      </header>
      <ul
        aria-label={tr("Decks")}
        className={
          flat
            ? "grid content-start gap-4 overflow-y-auto overscroll-contain [grid-template-columns:repeat(auto-fill,minmax(min(100%,22rem),1fr))]"
            : "relative [perspective:1600px]"
        }
      >
        {views.map((v, i) => {
          const block = blocks.find((b) => b.id === v.deck.block) ?? null;
          const own = v.ids.flatMap((id) =>
            isPanel(id) ? [] : (terminals.find((t) => t.id === id) ?? []),
          );
          // The terminal the card speaks for comes first, so a wait is never cut off below.
          const shown = v.lead ? [v.lead, ...own.filter((t) => t.id !== v.lead?.id)] : own;
          const offset = i - at;
          return (
            <li key={v.deck.id} className={flat ? "min-w-0" : "contents"} data-block={block?.color}>
              <button
                ref={(el) => {
                  cards.current[i] = el;
                }}
                type="button"
                data-deck={v.deck.id}
                data-wait={v.loud ?? undefined}
                tabIndex={i === at ? 0 : -1}
                aria-current={v.deck.id === current ? "page" : undefined}
                // The visible title, so the spoken name holds what the eye reads (WCAG 2.5.3).
                aria-label={tr("{n} of {total}: {name}", {
                  n: i + 1,
                  total: views.length,
                  name: v.text || v.label,
                })}
                aria-description={described(v, block?.name ?? null)}
                style={{
                  ...(flat ? {} : stackStyle(offset)),
                  ...(v.loud ? ({ "--kc": waitColor(v.loud) } as CSSProperties) : {}),
                }}
                onClick={() => (i === at ? onOpen(v.deck.id) : setPick(v.deck.id))}
                className={`flex min-w-0 flex-col gap-3 rounded-2xl border-[1.5px] p-5 text-left ${
                  v.loud
                    ? `border-[color-mix(in_oklab,var(--kc)_78%,transparent)] bg-[linear-gradient(180deg,color-mix(in_oklab,var(--kc)_24%,#0d111a)_0%,#0b0f17_62%)] hover:border-[var(--kc)] ${
                        offset === 0
                          ? "shadow-[inset_0_1px_0_rgb(255_255_255/0.16),0_30px_80px_rgb(0_0_0/0.65),0_0_54px_-8px_color-mix(in_oklab,var(--kc)_52%,transparent)]"
                          : "shadow-[inset_0_1px_0_rgb(255_255_255/0.09),0_24px_60px_rgb(0_0_0/0.55)]"
                      }`
                    : `border-[color-mix(in_oklab,var(--blk,var(--accent))_68%,transparent)] bg-[linear-gradient(180deg,color-mix(in_oklab,var(--blk,var(--accent))_22%,#0d111a)_0%,#0b0f17_62%)] hover:border-[color-mix(in_oklab,var(--blk,var(--accent))_92%,transparent)] ${
                        offset === 0
                          ? "shadow-[inset_0_1px_0_rgb(255_255_255/0.16),0_30px_80px_rgb(0_0_0/0.65),0_0_54px_-8px_color-mix(in_oklab,var(--blk,var(--accent))_46%,transparent)]"
                          : "shadow-[inset_0_1px_0_rgb(255_255_255/0.09),0_24px_60px_rgb(0_0_0/0.55)]"
                      }`
                } ${
                  flat
                    ? "transition-colors"
                    : `absolute top-1/2 left-1/2 h-[min(21rem,62vh)] w-[min(560px,34vw)] -translate-x-1/2 -translate-y-1/2 transition-[transform,opacity,border-color,box-shadow] duration-[240ms] [transition-timing-function:var(--ease-out)] motion-reduce:transition-none ${Math.abs(offset) > SIDE ? "pointer-events-none" : ""}`
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5 text-sm">
                  {block && (
                    <span className="max-w-[14rem] shrink-0 truncate rounded-md bg-[var(--blk)] px-2 font-semibold text-[var(--bg)] text-xs leading-6">
                      {block.name}
                    </span>
                  )}
                  {/* A key to press, not a count: drawn as one. */}
                  {i < 9 && (
                    <kbd aria-hidden className={KBD}>
                      {i + 1}
                    </kbd>
                  )}
                  <span aria-hidden className="ml-auto flex min-w-0 items-center gap-1.5">
                    <DeckStatus v={v} wide />
                    {!v.loud && v.phase && (
                      <span className="truncate text-ink-2">{v.phase.label}</span>
                    )}
                  </span>
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                  <span data-part="title" className="truncate font-semibold text-2xl">
                    {v.text || v.label}
                  </span>
                  {v.line && (
                    <span className="truncate font-mono text-ink/80 text-sm">❯ {v.line}</span>
                  )}
                </span>
                {shown.length > 0 && (
                  <span className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-glass-line bg-[rgb(0_0_0/0.25)] px-3.5 py-2">
                    {shown.slice(0, ROWS).map((t) => (
                      <span
                        key={t.id}
                        data-row={t.id}
                        className="flex min-w-0 justify-between gap-3 py-1 text-sm"
                      >
                        <span className="truncate">{rowText(t)}</span>
                        <span className="shrink-0 text-ink-2">{phaseOf(t).label}</span>
                      </span>
                    ))}
                  </span>
                )}
                <span className="mt-auto flex justify-between gap-3 text-ink-2 text-xs">
                  <span>{plural(v.size, { one: "{n} terminal", other: "{n} terminals" })}</span>
                  {shown.length > ROWS && (
                    <span>{tr("+{n} more", { n: shown.length - ROWS })}</span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </dialog>
  );
}
