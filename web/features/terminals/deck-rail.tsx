import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from "react";
import { z } from "zod";
import { t as tr } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { type StoredFamily, storageFamily } from "../../storage.ts";

// The Deck's rail, on its left: the Decks over the projects, tickets and PRs. Its folding and
// its width are kept in this browser.

// A rail's width, dragged by its inner edge. Kept per rail in this browser; none kept means the
// default for the screen (the classes in `Rail`). Never so wide that the Deck loses its tiles.
export const RAIL_MIN = 240;
const RAIL_STEP = 16;
// The only cap is the window's 45 %, so a wide screen can give a rail real room.
export const railWidth = (w: number, view: number) =>
  Math.round(Math.max(RAIL_MIN, Math.min(w, view * 0.45)));
// 0: none kept.
export const railWidths = storageFamily("aos.rail-width:", {
  schema: z.coerce.number().positive(),
  fallback: 0,
  legacy: (id) => `rail-width:${id}`,
});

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
  // The size in effect, measured when none is kept.
  size: () => number;
  clamp: (n: number) => number;
  onMove: (n: number) => void;
  onKeep: (n: number | null) => void;
}) {
  const drag = useRef<{ at: number; n: number; moved: boolean } | null>(null);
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
    const next = clamp(size() + grow * (e.key === fwd ? RAIL_STEP : -RAIL_STEP));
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
        drag.current = { at: point(e), n: size(), moved: false };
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
        // Back to where the drag began: nothing was kept.
        if (drag.current?.moved) onMove(drag.current.n);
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

// The rail. Open, `head` over its body; folded, a strip with the button that opens it again.
export function Rail({
  id,
  label,
  name,
  open,
  onToggle,
  head,
  actions,
  foot,
  children,
}: {
  id: string;
  label: string;
  // What the toggle shows or hides: "the rail".
  name: string;
  open: boolean;
  onToggle: () => void;
  head: ReactNode;
  // The head's buttons, in one group with the toggle (round 10: the top bar's .bar-seg).
  actions?: ReactNode;
  // Under the body, open or folded: the shelf of draft images.
  foot?: (vertical: boolean) => ReactNode;
  children: ReactNode;
}) {
  const verb = open ? tr("Hide {name}", { name }) : tr("Show {name}", { name });
  const [width, setWidth, keepWidth] = useKeptSize(railWidths, id);
  const section = useRef<HTMLElement>(null);
  const toggle = (
    <button
      type="button"
      className="bar-item bar-icon"
      aria-expanded={open}
      aria-controls={id}
      aria-label={verb}
      title={verb}
      onClick={onToggle}
    >
      <Icon name={open ? "railClose" : "railOpen"} size={14} />
    </button>
  );
  if (!open)
    return (
      <div className="hidden w-9 shrink-0 flex-col items-center gap-1 border-glass-line border-r bg-glass py-1.5 backdrop-blur-md md:flex">
        {toggle}
        {foot?.(true)}
      </div>
    );
  return (
    <section
      ref={section}
      id={id}
      aria-label={label}
      className={`relative hidden min-h-0 shrink-0 flex-col border-glass-line border-r bg-glass backdrop-blur-md md:flex ${width !== null ? "" : "w-[340px]"}`}
      // The cap follows the window, so a width kept on a wide screen still fits a narrow one.
      style={width !== null ? { width, maxWidth: "45vw", minWidth: RAIL_MIN } : undefined}
    >
      <SizeEdge
        controls={id}
        name={tr("Width of {name}", { name })}
        place="inset-y-0 -right-1.5"
        size={() => section.current?.getBoundingClientRect().width ?? width ?? RAIL_MIN}
        clamp={(w) => railWidth(w, window.innerWidth)}
        onMove={setWidth}
        onKeep={keepWidth}
      />
      <div className="flex shrink-0 items-center gap-1 border-b border-glass-line px-2 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-0.5">{head}</div>
        {/* No frame of its own: the head already sits on a line (round 10, fewer lines). */}
        <span className="flex shrink-0 items-center gap-0.5">
          {actions}
          {toggle}
        </span>
      </div>
      {/* Positioned, so it clips what is absolute inside it too (the cards' sr-only text):
          otherwise that text hangs off the section below the window and the page scrolls. */}
      <div className="relative flex min-h-0 flex-1 flex-col">{children}</div>
      {foot?.(false)}
    </section>
  );
}
