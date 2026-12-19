import { type CSSProperties, type MouseEvent, memo, useRef } from "react";
import { relativeTime } from "../../format.ts";
import { plural, t as tr } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { ProjectTag } from "../projects/project-tag.tsx";
import { ARROWS } from "./canvas-drag.ts";
import { type CanvasLayout, DECISION_HEAD, type Detail } from "./canvas-layout.ts";
import { PlanBar, planText } from "./card-parts.tsx";
import { DeckStatus, type DeckSummary } from "./deck-view.tsx";
import { isPanel } from "./grid-state.ts";
import { HarnessLogo } from "./logos.tsx";
import {
  asksPermission,
  phaseOf,
  rowText,
  standingOf,
  subagentAsks,
  WaitPill,
  waitColor,
} from "./panel.tsx";
import { kindLabel, type TerminalInfo } from "./queries.ts";

const FRAME_REST =
  "border-[var(--border-hairline)] bg-[var(--glass-surface-subtle)] shadow-[var(--border-specular)]";
const FRAME_WAITS =
  "border-[color-mix(in_oklab,var(--kc)_55%,transparent)] bg-[color-mix(in_oklab,var(--kc)_9%,var(--surface-card))] shadow-[var(--border-specular)] data-[wait=turn]:border-[color-mix(in_oklab,var(--kc)_35%,transparent)] data-[wait=turn]:bg-[color-mix(in_oklab,var(--kc)_4%,var(--surface-card))]";
const CARD_REST =
  "border-[var(--border-hairline)] bg-[var(--surface-card)] shadow-[var(--border-specular)]";
const CARD_DECIDES =
  "border-[color-mix(in_oklab,var(--warn)_65%,transparent)] bg-[var(--surface-card)] shadow-[var(--border-specular)]";
const CARD_WAITS =
  "border-[color-mix(in_oklab,var(--kc)_65%,transparent)] bg-[color-mix(in_oklab,var(--kc)_10%,var(--surface-card))] shadow-[var(--border-specular)]";

// A Deck's frame around its cards; a click on its title focuses it, a double click or Enter
// opens the Deck, a drag moves it. A Deck of one terminal draws no box: its card already says
// where it stands, so only a thin head with a grip stays over it.
export function Frame({
  v,
  rect,
  detail,
  open,
  onOpen,
}: {
  v: DeckSummary;
  rect: CanvasLayout["frames"][number];
  detail: Detail;
  open: boolean;
  onOpen: (deck: string) => void;
}) {
  const panels = v.deck.ids.filter(isPanel).length;
  const terminals = v.deck.ids.length - panels;
  const empty = terminals === 0;
  const solo = terminals === 1;
  const box = solo ? "border-transparent" : v.loud ? FRAME_WAITS : FRAME_REST;
  return (
    <div
      data-wait={v.loud ?? undefined}
      data-solo={solo || undefined}
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        ...(v.loud && !solo && ({ "--kc": waitColor(v.loud) } as CSSProperties)),
      }}
      // Open: a ring round the frame, or round the head alone where there is no box.
      className={`absolute rounded-lg border ${box} ${open && !solo ? "ring-2 ring-[var(--accent)]" : ""}`}
    >
      <button
        type="button"
        data-frame={v.deck.id}
        aria-current={open || undefined}
        aria-keyshortcuts={`Enter ${MOVE_KEYS}`}
        title={[v.hover, planText(v.plan), tr("Double click or Enter: open the Deck")]
          .filter(Boolean)
          .join("\n")}
        // Space is no way in here: on a card it opens it in its place, not its Deck.
        onKeyDown={(e) => {
          if (e.key === " " && e.target === e.currentTarget) e.preventDefault();
        }}
        onClick={(e) => {
          if (byKeys(e)) return onOpen(v.deck.id);
          e.currentTarget.focus({ preventScroll: true });
          if (e.detail === 2) onOpen(v.deck.id);
        }}
        className={`flex h-9 w-full min-w-0 cursor-grab items-center gap-1.5 rounded-t-lg px-3 text-left hover:bg-[var(--hover)] active:cursor-grabbing ${solo ? "rounded-lg text-ink-2" : ""} ${solo && open ? "ring-2 ring-[var(--accent)] ring-inset" : ""}`}
        style={detail === "far" ? { fontSize: 26, height: 36 } : undefined}
      >
        {solo && detail !== "far" && <Icon name="grip" size={14} className="shrink-0" />}
        {v.icon && <span aria-hidden>{v.icon}</span>}
        {v.badge && <span className="pill h-5 shrink-0 px-1 font-mono text-[12px]">{v.badge}</span>}
        <span className={`min-w-0 truncate font-semibold ${detail === "far" ? "" : "text-[13px]"}`}>
          {v.text || v.label}
        </span>
        {detail !== "far" && v.project && <ProjectTag name={v.project} className="max-w-32" />}
        {detail !== "far" && !solo && <DeckStatus v={v} wide />}
        {detail !== "far" && panels > 0 && (
          <span className="shrink-0 text-[12px] text-ink-2">
            {plural(panels, { one: "+{n} panel", other: "+{n} panels" })}
          </span>
        )}
      </button>
      {detail !== "far" && !solo && (
        <PlanBar plan={v.plan} harness={v.planBy} className="mx-3 w-[calc(100%-24px)]" />
      )}
      {empty && (
        <p
          className="px-3 pt-2 text-[12px] text-ink-2"
          style={detail === "far" ? { fontSize: 22 } : undefined}
        >
          {tr("No terminals")}
        </p>
      )}
    </div>
  );
}

// A click from the keys (Enter, or a screen reader's): no pointer counted it. Firefox counts
// a screen reader's as one, and marks its source unknown instead.
const byKeys = (e: MouseEvent<HTMLElement>) =>
  e.detail === 0 ||
  ((e.nativeEvent as { mozInputSource?: number }).mozInputSource === 0 && e.isTrusted);

// The keys that move a focused card or frame, as aria-keyshortcuts names them.
const MOVE_KEYS = Object.keys(ARROWS)
  .map((k) => `Shift+${k}`)
  .join(" ");

// A terminal as a card. Far: its harness and name, big enough to read. Mid: also where it
// stands, its task and its last words. What it asks, where it works and its replies are in its
// panel (canvas-controls.tsx), at any zoom.
// Memoised: the camera moves every frame of a drag, and a card that did not change is not
// drawn again. Its props are plain values or stable callbacks for that.
export const Card = memo(function Card({
  t,
  deckId,
  deckLabel,
  rect,
  detail,
  waits,
  settled,
  place,
  kin,
  selected,
  deciding,
  onHot,
  onOpen,
  onExpand,
}: {
  t: TerminalInfo;
  deckId: string;
  deckLabel: string;
  rect: CanvasLayout["cards"][number];
  detail: Detail;
  // In the waiting list: a turn nobody has looked at yet.
  waits: boolean;
  // Waiting for longer than the Canvas's margin: only then is it marked.
  settled: boolean;
  place: string;
  // Its lines in words ("Runs 3 · from Lead"): the lines are never the only way to know.
  kin: string;
  // In the selection the group bar acts on.
  selected: boolean;
  // Grown to answer what it asks: the button is its head, the answer below (canvas-decision.tsx).
  deciding: boolean;
  onHot: (id: string | null) => void;
  onOpen: (deck: string, tile?: string) => void;
  onExpand: (id: string) => void;
}) {
  const phase = phaseOf(t);
  // A click focuses the card and never leaves the Canvas; a double click or Space opens it in
  // its place, and so does a tap, the one way in with no keyboard; Enter opens its Deck. A
  // button clicks on Space's keyup, so both halves are taken, and a click with no pointer after
  // a Space is the browser's, not the user's.
  const spaced = useRef(false);
  const touched = useRef(false);
  const s = standingOf(t, waits);
  const loud = settled && s.group === "waits" && !s.seen ? s.kind : null;
  const name = rowText(t);
  const task = t.agent?.title && t.agent.title !== name ? t.agent.title : t.agent?.prompt;
  const at = t.lastOutputAt ?? t.endedAt ?? t.startedAt;
  // A subagent's permission has no dialog to answer from here: the card says what waits and
  // where it is answered, in place of the last thing said.
  const permits = subagentAsks(t) ? (t.agent?.permits ?? []) : [];
  const permit = permits[0];
  return (
    // The replies sit beside the card's button, never inside it: a button holds no buttons.
    <div
      data-wait={loud ?? undefined}
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        ...(loud && ({ "--kc": waitColor(loud) } as CSSProperties)),
      }}
      className={`absolute overflow-hidden rounded-md border hover:border-[var(--accent)] ${deciding ? CARD_DECIDES : loud ? CARD_WAITS : CARD_REST} ${selected ? "outline-2 outline-offset-2 outline-[var(--accent)]" : ""}`}
    >
      <button
        type="button"
        data-card={t.id}
        aria-keyshortcuts={`Enter Space S ${MOVE_KEYS}`}
        onPointerEnter={() => onHot(t.id)}
        onPointerLeave={() => onHot(null)}
        onFocus={() => onHot(t.id)}
        onBlur={() => onHot(null)}
        aria-label={[
          name,
          kindLabel(t),
          phase.label,
          t.agent?.tool && tr("running {tool}", { tool: t.agent.tool }),
          kin,
          deckLabel,
          selected && tr("selected"),
        ]
          .filter(Boolean)
          .join(" · ")}
        title={[
          name,
          `${kindLabel(t)} · ${phase.label}`,
          kin,
          place,
          planText(t.plan),
          tr("Double click: open here · Enter: open its Deck"),
        ]
          .filter(Boolean)
          .join("\n")}
        onPointerDown={(e) => {
          touched.current = e.pointerType === "touch";
        }}
        onKeyDown={(e) => {
          if (e.key !== " " || e.target !== e.currentTarget) return;
          e.preventDefault();
          spaced.current = true;
          // The keyup lands in the open card, which takes the focus: listened for on the
          // window. The browser's click, if any, comes right after it; an Enter later is not it.
          window.addEventListener(
            "keyup",
            () =>
              setTimeout(() => {
                spaced.current = false;
              }),
            { once: true, capture: true },
          );
          onExpand(t.id);
        }}
        onClick={(e) => {
          if (byKeys(e)) {
            if (spaced.current) spaced.current = false;
            else onOpen(deckId, t.id);
            return;
          }
          // A pointer's click: Safari leaves a clicked button unfocused, so it is focused here,
          // never scrolled into view (only the camera moves the Canvas).
          e.currentTarget.focus({ preventScroll: true });
          if (e.detail === 2 || (e.detail === 1 && touched.current)) onExpand(t.id);
        }}
        className={
          deciding
            ? "flex w-full min-w-0 items-center gap-2 border-[color-mix(in_oklab,var(--warn)_35%,transparent)] border-b bg-[color-mix(in_oklab,var(--warn)_13%,var(--panel))] px-3.5 text-left"
            : "flex size-full flex-col gap-1 rounded-sm p-2.5 text-left"
        }
        style={deciding ? { height: DECISION_HEAD } : undefined}
      >
        {deciding ? (
          <>
            <span
              className={`shrink-0 font-semibold text-warn uppercase tracking-[0.04em] ${detail === "far" ? "text-[22px]" : "text-[12px]"}`}
            >
              {tr("Decision for you")}
            </span>
            {detail !== "far" && (
              <>
                <HarnessLogo kind={t.harness} size={13} />
                <span className="min-w-0 truncate font-medium text-[13px]">{name}</span>
                <span className="ml-auto shrink-0 text-[12px] text-ink-2">
                  {tr("{deck} · asked {when}", {
                    deck: deckLabel,
                    when: at ? relativeTime(at) : "",
                  })}
                </span>
              </>
            )}
          </>
        ) : detail === "far" ? (
          <span className="flex min-w-0 flex-1 items-center gap-3">
            <HarnessLogo kind={t.harness} size={40} />
            <span className="line-clamp-2 min-w-0 font-semibold text-[26px] leading-tight">
              {name}
            </span>
          </span>
        ) : (
          <>
            <span className="flex min-w-0 items-center gap-1.5">
              <HarnessLogo kind={t.harness} size={13} />
              <span className="min-w-0 truncate font-medium text-[13px]">{name}</span>
              <span className="ml-auto shrink-0">
                {loud ? (
                  <WaitPill kind={loud} wide permission={asksPermission(t)} />
                ) : (
                  <span className={`text-[12px] ${phase.text}`}>{phase.label}</span>
                )}
              </span>
            </span>
            {task && <span className="truncate text-[12px] text-ink-2">{task}</span>}
            {permit ? (
              // Two lines, each cut on its own: a long lead never hides where it is answered.
              <span data-permission className="flex min-w-0 flex-col text-[12px] leading-snug">
                <span className="truncate text-ink">
                  {tr("{sub} wants to run {tool}", {
                    sub: permit.sub ?? "",
                    tool: permit.tool ?? "",
                  })}
                  {permit.lead && `: ${permit.lead}`}
                  {permits.length > 1 && tr(" (+{n} more)", { n: permits.length - 1 })}.
                </span>
                <span className="truncate text-ink-2">{tr("Answer it in its Deck (Enter).")}</span>
              </span>
            ) : (
              <>
                {/* What it runs right now (a Claude at work), then what it last said. */}
                {t.agent?.tool && (
                  <span data-tool className="truncate text-[12px] text-ink" title={t.agent.tool}>
                    <span aria-hidden>▸ </span>
                    {t.agent.tool}
                  </span>
                )}
                {t.agent?.lastMessage && (
                  <span
                    className={`${t.agent.tool ? "line-clamp-1" : "line-clamp-2"} text-[12px] text-ink/80 leading-snug`}
                  >
                    ❯ {t.agent.lastMessage}
                  </span>
                )}
              </>
            )}
            <span className="mt-auto flex min-w-0 items-center gap-1.5 text-[12px] text-ink-2">
              {kin && (
                <span data-kin className="min-w-0 truncate text-ink">
                  {kin}
                </span>
              )}
              <span className="ml-auto shrink-0">{at ? relativeTime(at) : ""}</span>
            </span>
            <PlanBar plan={t.plan} harness={t.harness} />
          </>
        )}
      </button>
    </div>
  );
});

// Puts the keyboard on a card without the browser scrolling the viewport: only the camera moves
// the Canvas.
export const focusCard = (id: string, root: ParentNode | null | undefined = document) =>
  root
    ?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)
    ?.focus({ preventScroll: true });
