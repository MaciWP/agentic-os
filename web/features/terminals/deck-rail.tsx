import { type ReactNode, useRef } from "react";
import { z } from "zod";
import { t as tr } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { SizeEdge, useKeptSize } from "../../kept-size.tsx";
import { storageFamily } from "../../storage.ts";

// The Deck's rail, on its left: the Decks over the projects, tickets and PRs. Its folding and
// its width are kept in this browser.

// A rail's width, dragged by its inner edge. Kept per rail in this browser; none kept means the
// default for the screen (the classes in `Rail`). Never so wide that the Deck loses its tiles.
export const RAIL_MIN = 240;
// The only cap is the window's 45 %, so a wide screen can give a rail real room.
export const railWidth = (w: number, view: number) =>
  Math.round(Math.max(RAIL_MIN, Math.min(w, view * 0.45)));
// 0: none kept.
export const railWidths = storageFamily("aos.rail-width:", {
  schema: z.coerce.number().positive(),
  fallback: 0,
  legacy: (id) => `rail-width:${id}`,
});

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
  // The head's buttons, in one group with the toggle (the top bar's .bar-seg).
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
        value={width}
        onMove={setWidth}
        onKeep={keepWidth}
      />
      <div className="flex shrink-0 items-center gap-1 border-b border-glass-line px-2 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-0.5">{head}</div>
        {/* No frame of its own: the head already sits on a line (fewer lines). */}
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
