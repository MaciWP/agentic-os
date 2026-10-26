import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderWith } from "../../test-render.tsx";
import { NodeLink } from "./node-link.tsx";
import { type Deck, DeckContext } from "./place.ts";

const inDeck = (node: ReactNode, deck: Partial<Deck> = {}) => (
  <DeckContext.Provider value={{ ids: [], open: () => {}, openTile: () => {}, ...deck }}>
    {node}
  </DeckContext.Provider>
);

describe("NodeLink", () => {
  test("in the Deck a terminal link carries its intent and keeps the marked node", async () => {
    const html = await renderWith(
      inDeck(
        <NodeLink node="wt:alpha:fix" t="a1">
          Open
        </NodeLink>,
        { ids: ["x"], max: "x", node: "repo:alpha" },
      ),
    );
    expect(html).toContain('href="/terminals?deck=deck-1&amp;t=a1&amp;node=repo%3Aalpha"');
  });

  test("outside the Deck it goes there with the last grid and marks its node", async () => {
    const html = await renderWith(
      <NodeLink node="repo:alpha" t="a1">
        Open
      </NodeLink>,
    );
    expect(html).toContain('href="/terminals?deck=deck-1&amp;t=a1&amp;node=repo%3Aalpha"');
  });
});
