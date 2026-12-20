import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { t as tr } from "./i18n.ts";
import type { StoredFamily } from "./storage.ts";

// A box the user sizes by dragging its edge, the size kept in this browser: the Deck's rail, the
// crew room's columns and its decisions panel.

// One arrow key press.
const STEP = 16;

// The size shown, set live while dragging, and `keep` to remember it in `family` (null: the
// default).
export function useKeptSize(family: StoredFamily<number>, id: string) {
  const [size, setSize] = useState(() => family.get(id) || null);
  const keep = (n: number | null) => {
    setSize(n);
    if (n === null) family.remove(id);
    else family.set(id, n);
  };
  return [size, setSize, keep] as const;
}

// An edge that sizes the box beside it: the ARIA window splitter, like the borders between
// tiles. Used by the rail's inner edge and by the crew room's columns and decisions panel.
// `grow` says which way widens the box (1: right or down); `clamp` keeps the size in bounds;
// `place` positions the 12px hit strip on the box's edge.
export function SizeEdge({
  controls,
  name,
  axis = "x",
  grow = 1,
  place,
  value,
  size,
  clamp,
  onMove,
  onKeep,
}: {
  controls: string;
  name: string;
  axis?: "x" | "y";
  grow?: 1 | -1;
  place: string;
  // The size kept (null: the default), the one a cancelled drag goes back to.
  value: number | null;
  // The size in effect, measured when none is kept.
  size: () => number;
  clamp: (n: number) => number;
  onMove: (n: number | null) => void;
  onKeep: (n: number | null) => void;
}) {
  const drag = useRef<{ at: number; n: number; start: number | null; moved: boolean } | null>(null);
  const [now, setNow] = useState<number | null>(null);
  // The bounds, read from `clamp` when the edge is used: it may measure the window or the room.
  const [range, setRange] = useState<[number, number] | null>(null);
  const measure = () => setRange([clamp(0), clamp(Number.POSITIVE_INFINITY)]);
  const point = (e: PointerEvent) => (axis === "x" ? e.clientX : e.clientY);
  const to = (e: PointerEvent, d: { at: number; n: number }) =>
    clamp(d.n + grow * (point(e) - d.at));
  const reset = () => {
    onKeep(null);
    setNow(null);
  };
  const key = (e: KeyboardEvent<HTMLElement>) => {
    const back = axis === "x" ? "ArrowLeft" : "ArrowUp";
    const fwd = axis === "x" ? "ArrowRight" : "ArrowDown";
    if (e.key !== back && e.key !== fwd && e.key !== "Home") return;
    e.preventDefault();
    if (e.key === "Home") return reset();
    const next = clamp(size() + grow * (e.key === fwd ? STEP : -STEP));
    setNow(next);
    onKeep(next);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot take focus or a drag; this is the ARIA window splitter.
    <div
      role="separator"
      tabIndex={0}
      aria-label={name}
      aria-controls={controls}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-valuemin={range?.[0]}
      aria-valuemax={range?.[1]}
      aria-valuenow={now ?? undefined}
      title={tr("{name} · double click: initial size", { name })}
      className={`group absolute z-20 flex touch-none items-center justify-center outline-none ${
        axis === "x" ? "w-3 cursor-col-resize" : "h-3 cursor-row-resize"
      } ${place}`}
      onFocus={() => {
        measure();
        setNow(Math.round(size()));
      }}
      onPointerDown={(e) => {
        measure();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { at: point(e), n: size(), start: value, moved: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.moved = true;
        const next = to(e, d);
        setNow(next);
        onMove(next);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (d?.moved) onKeep(to(e, d));
      }}
      onPointerCancel={() => {
        // Back to what was kept before the drag, none included: nothing was kept.
        if (drag.current?.moved) onMove(drag.current.start);
        drag.current = null;
      }}
      onDoubleClick={reset}
      onKeyDown={key}
    >
      <span
        aria-hidden
        className={`rounded-full bg-primary opacity-0 transition-opacity group-hover:opacity-60 group-focus-visible:opacity-100 group-active:opacity-100 ${
          axis === "x" ? "h-full w-0.5" : "h-0.5 w-full"
        }`}
      />
      {/* At rest a grip on the border says it can be dragged; the bar takes over when used. */}
      <span
        aria-hidden
        className={`drag-grip absolute rounded-sm bg-panel transition-opacity group-hover:opacity-0 group-focus-visible:opacity-0 group-active:opacity-0 ${
          axis === "x" ? "top-1/2 h-7 -translate-y-1/2" : "left-1/2 h-1.5 w-7 -translate-x-1/2"
        }`}
      />
    </div>
  );
}
