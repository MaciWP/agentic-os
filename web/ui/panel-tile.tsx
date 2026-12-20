import type { DragEvent, KeyboardEventHandler, ReactNode, Ref } from "react";
import { cn } from "../lib/utils.ts";

export type HeaderDrag = {
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
};

// Shared Obsidiana smoked-glass header for every non-terminal Deck tile (Git, Code, Crew, Env, Rec).
// Matches a terminal's 44px height and solid harness pill so every tile in a Deck shares one rhythm.
export function TileHeader({
  lead,
  harness,
  chip,
  label,
  title,
  drag,
  children,
}: {
  lead?: ReactNode;
  // The colour key of the chip (tokens.css `[data-harness]`).
  harness: string;
  chip: string;
  label: ReactNode;
  title?: string;
  drag?: HeaderDrag;
  children?: ReactNode;
}) {
  return (
    <header
      // A Deck tile's own header (with its number): a double click on it maximizes the tile
      // (tile.tsx). A member pane's header in a room has no number and stays out.
      data-part={lead === undefined ? undefined : "tile-header"}
      className={`term-header-glass flex min-h-11 shrink-0 items-center gap-2 border-b border-white/[0.07] px-3 text-term-ink text-ui ${
        drag ? "cursor-grab active:cursor-grabbing" : ""
      }`}
      {...(drag && { draggable: true, ...drag })}
    >
      {lead}
      <span className="harness-pill min-w-0 shrink-0" data-harness={harness}>
        <span className="truncate">{chip}</span>
      </span>
      <span className="min-w-0 flex-1 truncate font-semibold text-sm" title={title}>
        {label}
      </span>
      {children}
    </header>
  );
}

// Shared smoked-obsidian shell (`.term-glass`, zero backdrop-filter) for non-terminal Deck tiles.
export function PanelTile({
  ref,
  className,
  tabIndex,
  onKeyDown,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  className?: string;
  tabIndex?: number;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: callers opt in via tabIndex + onKeyDown for tile-scoped shortcuts
    <div
      ref={ref}
      tabIndex={tabIndex}
      onKeyDown={onKeyDown}
      className={cn("term-glass flex h-full min-h-0 flex-col text-ink outline-none", className)}
    >
      {children}
    </div>
  );
}
