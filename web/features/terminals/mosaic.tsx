import type { CSSProperties } from "react";
import { arrowFocus } from "./arrow-focus.ts";
import { byBlock, groupByState } from "./deck-blocks.ts";
import {
  DeckMeta,
  DeckStatus,
  type DeckSummary,
  deckAge,
  PlanBar,
  planText,
  WAIT_TINT,
} from "./deck-view.tsx";
import type { Workspace } from "./decks.ts";
import { HarnessLogo } from "./logos.tsx";
import { waitColor } from "./panel.tsx";
import { kindLabel } from "./queries.ts";

// A cell's frame: quiet at rest, its wait's colour (`--kc`) while it waits on the user, the
// accent around the open Deck.
const CELL_REST = "border-[color-mix(in_oklab,var(--line)_70%,transparent)] bg-[var(--panel)]";
const CELL_WAITS = WAIT_TINT;

// Every Deck as a 62 px cell, a row per block. Inside a block the most pressing go first, as in
// the rail (`groupByState`), the list's order on ties; its colour says when it waits. Enter or a
// click opens it.
export function Mosaic({
  summaries,
  workspace,
  onOpen,
}: {
  summaries: DeckSummary[];
  workspace: Workspace;
  onOpen: (deck: string) => void;
}) {
  const bands = byBlock(
    groupByState(summaries, (v) => v.rank).flatMap((g) => g.items),
    workspace,
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrows only move the focus between the cells, which are the buttons
    <div
      className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
      onKeyDown={(e) => arrowFocus(e, "[data-cell]")}
    >
      <div className="flex flex-col gap-5">
        {bands.map((b) => (
          <section key={b.key} aria-label={b.name} className="flex flex-col gap-2">
            <h2 className="flex items-center gap-1.5 font-semibold text-[12px] text-ink-2">
              <span
                aria-hidden
                data-block={b.color ?? undefined}
                className={`size-2 rounded-full ${b.color ? "bg-[var(--blk)]" : "border border-line"}`}
              />
              {b.name}
              <span className="font-normal tabular-nums">{b.items.length}</span>
            </h2>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-2">
              {b.items.map((v) => (
                <li key={v.deck.id} className="min-w-0">
                  <Cell v={v} open={v.deck.id === workspace.activeId} onOpen={onOpen} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function Cell({
  v,
  open,
  onOpen,
}: {
  v: DeckSummary;
  open: boolean;
  onOpen: (deck: string) => void;
}) {
  const age = deckAge(v);
  return (
    <button
      type="button"
      data-cell
      data-deck-cell={v.deck.id}
      data-wait={v.loud ?? undefined}
      aria-current={open || undefined}
      title={[v.hover, v.where, planText(v.plan)].filter(Boolean).join("\n")}
      style={v.loud ? ({ "--kc": waitColor(v.loud) } as CSSProperties) : undefined}
      onClick={() => onOpen(v.deck.id)}
      className={`flex h-[62px] w-full min-w-0 flex-col justify-center gap-1 rounded-[9px] border px-2.5 text-left text-[12px] hover:bg-[var(--hover)] aria-[current]:ring-1 aria-[current]:ring-[var(--accent)] ${v.loud ? CELL_WAITS : CELL_REST}`}
    >
      <span className="flex w-full min-w-0 items-center gap-1.5">
        <span
          aria-hidden
          title={v.lead ? kindLabel(v.lead) : undefined}
          className="grid w-3 shrink-0"
        >
          {v.lead && <HarnessLogo kind={v.lead.harness} size={12} />}
        </span>
        {v.icon && <span aria-hidden>{v.icon}</span>}
        {v.badge && <span className="pill h-4 shrink-0 px-1 font-mono text-[10px]">{v.badge}</span>}
        {v.text && (
          <span
            className={`min-w-0 truncate text-[13px] ${v.rank === 3 ? "text-ink-2" : "font-medium"}`}
          >
            {v.text}
          </span>
        )}
        <DeckStatus v={v} />
      </span>
      <span className="flex w-full min-w-0 items-center gap-1.5 pl-[18px] text-[11px] text-ink-2">
        {v.deck.ids.length ? <DeckMeta v={v} age={age} /> : "No terminals"}
      </span>
      <PlanBar plan={v.plan} harness={v.planBy} className="ml-[18px] w-[calc(100%-18px)]" />
    </button>
  );
}
