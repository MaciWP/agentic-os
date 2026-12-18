import { useEffect } from "react";
import { activeDeck, useDecks, type Workspace } from "./decks.ts";

// The active Deck's work block (tokens.css `:root[data-accent]` sets `--block`), the same colour
// as its dot in the rail: it tints the brand mark and the focus ring; with no block they stay ink.
export const accentOf = (s: Workspace) => {
  const block = activeDeck(s).block;
  return (block && s.blocks?.find((b) => b.id === block)?.color) || null;
};

// Mounted once, in the Shell: every page takes the accent of the last Deck used.
export function useBlockAccent() {
  const color = accentOf(useDecks().workspace);
  useEffect(() => {
    const root = document.documentElement;
    if (color) root.dataset.accent = color;
    else delete root.dataset.accent;
  }, [color]);
}
