import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// The pointer opens a card's panel once it rests on the card this long, so passing over cards
// opens nothing, and keeps it this long after it leaves, so it can cross to the panel.
export const HOVER_OPEN_MS = 300;
export const HOVER_GRACE_MS = 150;

export type OpenPanel = { id: string; by: "hover" | "focus" };

// Whether a node lies in a card's panel (canvas-controls.tsx), which keeps it open.
export const inPanel = (node: EventTarget | null) =>
  node instanceof Element && node.closest("[data-controls]") !== null;

// The one card panel open on the Canvas: the latest of a rest of the pointer on a card and the
// focus entering one wins. While the focus is inside the panel (typing a prompt, picking an
// answer), the pointer moves nothing. A panel the pointer opened gives way, when the pointer
// leaves, to the focused card's; one the focus opened closes when the focus leaves card and
// panel. Esc closes it, and the card keeps it closed until the focus or the pointer leaves it.
// Pure steps, so the tests drive them without a browser.
export const panelSteps = {
  // The pointer rested on card `id`; `typing`: the focus is inside the open panel.
  rest: (p: OpenPanel | null, id: string, typing: boolean): OpenPanel | null =>
    typing ? p : { id, by: "hover" },
  // The pointer left card and panel; `focused`: the card the focus is in, if any.
  leave: (p: OpenPanel | null, focused: string | null): OpenPanel | null =>
    p?.by === "hover" ? (focused ? { id: focused, by: "focus" } : null) : p,
  // The focus left card `id` and its panel for somewhere else.
  blur: (p: OpenPanel | null, id: string): OpenPanel | null =>
    p?.id === id && p.by === "focus" ? null : p,
};

export function useCardPanel() {
  const [open, setOpen] = useState<OpenPanel | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The card the focus is in (or in its panel), and the one Esc closed the panel of.
  const focused = useRef<string | null>(null);
  const closed = useRef<string | null>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const later = useCallback((ms: number, step: (p: OpenPanel | null) => OpenPanel | null) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(step), ms);
  }, []);
  return useMemo(
    () => ({
      open,
      // The pointer on a card, and off a card or the panel.
      enter: (id: string) =>
        later(HOVER_OPEN_MS, (p) => panelSteps.rest(p, id, inPanel(document.activeElement))),
      leave: () => {
        closed.current = null;
        later(HOVER_GRACE_MS, (p) => panelSteps.leave(p, focused.current));
      },
      // The pointer on the panel keeps it.
      keep: () => clearTimeout(timer.current),
      // The focus into a card or into its panel.
      focus: (id: string) => {
        focused.current = id;
        if (closed.current === id) return;
        clearTimeout(timer.current);
        setOpen({ id, by: "focus" });
      },
      // The focus out of card `id` or its panel, to `next`: into the panel, it stays open.
      blur: (id: string, next: EventTarget | null) => {
        if (inPanel(next)) return;
        if (focused.current === id) focused.current = null;
        if (closed.current === id) closed.current = null;
        setOpen((p) => panelSteps.blur(p, id));
      },
      // Esc: closed until the focus or the pointer leaves that card.
      close: () => {
        clearTimeout(timer.current);
        closed.current = open?.id ?? null;
        setOpen(null);
      },
    }),
    [open, later],
  );
}
