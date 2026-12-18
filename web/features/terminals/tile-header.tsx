import type { DragEvent, ReactNode } from "react";

export type HeaderDrag = {
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
};

// The header of a panel tile (a checkout's git, an env's output), dressed like a terminal's:
// the tile's number, the kind as a solid pill in its colour, what it shows, then its own
// controls; as tall as a terminal's (44px, direction A, 12-13), so one Deck has one height.
// Its fill is the neutral header, like a terminal's at rest (window.tsx headerFill). Dragged by
// the Deck to move the tile.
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
      className={`flex min-h-11 shrink-0 items-center gap-2 border-b border-term-line bg-term-header px-3 text-term-ink text-ui ${
        drag ? "cursor-grab active:cursor-grabbing" : ""
      }`}
      {...(drag && { draggable: true, ...drag })}
    >
      {lead}
      <span className="harness-pill min-w-0 shrink-0" data-harness={harness}>
        <span className="truncate">{chip}</span>
      </span>
      <span className="min-w-0 flex-1 truncate font-semibold text-[15px]" title={title}>
        {label}
      </span>
      {children}
    </header>
  );
}
