import { Link, useNavigate } from "@tanstack/react-router";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { deckSearch } from "./decks.ts";
import { useDeck } from "./place.ts";

// A link to a tree node, or to one of its terminals with `t`, both in the Deck: the node is
// marked and unfolded in the tree and the terminal joins the tiles. Inside the Deck a terminal
// link keeps the node already marked.
export function NodeLink({
  node,
  t,
  children,
  ...rest
}: { node: string; t?: string; children: ReactNode } & Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  "href" | "children"
>) {
  const deck = useDeck();
  const search = deckSearch({ deck: deck?.id, node: t && deck ? deck.node : node, t });
  return (
    <Link to="/terminals" search={search} {...rest}>
      {children}
    </Link>
  );
}

// Opens a panel tile: inside the Deck it is brought into sight; elsewhere it goes there with
// the last grid, marking `node` in the tree.
export function useOpenTile() {
  const navigate = useNavigate();
  const deck = useDeck();
  return (id: string, node?: string) =>
    deck
      ? deck.openTile(id)
      : void navigate({ to: "/terminals", search: deckSearch({ t: id, node }) });
}

// Go to a node after a write (a new worktree, a removed one).
export function useShowNode() {
  const navigate = useNavigate();
  const deck = useDeck();
  return (node: string) => {
    return navigate({ to: "/terminals", search: deckSearch({ deck: deck?.id, node }) });
  };
}
