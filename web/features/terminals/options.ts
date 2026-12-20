import type { KeyboardEvent } from "react";

// The options of an agent's question or permission, wherever it is answered: the ask panel, the
// permission card and a crew's decisions.

// Digits pick an option while the focus is in the panel and not in a field; the Canvas's own
// digits (groups) never see them. `n`: the options a digit can pick; 0 lets every digit by.
export const digitKeys =
  (n: number, pick: (i: number) => void) => (e: KeyboardEvent<HTMLElement>) => {
    const t = e.target as HTMLElement;
    if (n === 0) return;
    if (e.altKey || e.metaKey || e.ctrlKey || t.closest("input, textarea")) return;
    const i = Number(e.key) - 1;
    if (!/^[1-9]$/.test(e.key) || i >= n) return;
    e.preventDefault();
    e.stopPropagation();
    pick(i);
  };

// Off while an answer goes, but never `disabled`: that would drop the focus, and the panel with
// it. The handlers refuse meanwhile.
export const OPTION =
  "flex w-full items-start gap-2 rounded-sm px-1.5 py-1 text-left hover:bg-[var(--hover)] aria-pressed:bg-[var(--selected)] aria-disabled:opacity-60";
