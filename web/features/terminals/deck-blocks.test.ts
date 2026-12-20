import { describe, expect, test } from "bun:test";
import {
  addBlock,
  assignDeck,
  byBlock,
  deckStand,
  dropBlock,
  groupByState,
  mergeProposal,
  type RepoGroups,
  railView,
  seedBlocks,
  suggestBlock,
} from "./deck-blocks.ts";
import type { Workspace } from "./decks.ts";
import { terminal } from "./test-fixtures.ts";

const repos: RepoGroups = {
  repos: [
    { id: "backend", group: "Acme" },
    { id: "frontend", group: "Acme" },
    { id: "agentic-os" },
    { id: "poneglyph" },
    { id: "cv-astro" },
  ],
  envs: { repos: ["backend", "frontend"] },
};
// Shaped like the Decks on 2026-10-13: one or two terminals each, no blocks.
const terminals = [
  terminal({ id: "t-back", location: "repo:backend" }),
  terminal({ id: "t-env", harness: "env", location: "env:abc-1160", env: "abc-1160" }),
  terminal({ id: "t-cv", location: "repo:cv-astro" }),
  terminal({ id: "t-a1", location: "repo:agentic-os" }),
  terminal({ id: "t-a2", location: "repo:agentic-os" }),
  terminal({ id: "t-pg", location: "repo:poneglyph" }),
  terminal({ id: "t-home", location: "home" }),
];
const deck = (id: string, ids: string[], block?: string) => ({
  id,
  name: `Deck ${id}`,
  ids,
  layout: null,
  ...(block && { block }),
});
const ws = (decks: Workspace["decks"], blocks: Workspace["blocks"] = []): Workspace => ({
  version: 1,
  activeId: decks[0]?.id ?? "",
  decks,
  blocks,
});
const today = ws([
  deck("1", ["t-back"]),
  deck("2", ["t-env"]),
  deck("3", ["t-cv"]),
  deck("4", ["t-a1"]),
  deck("5", ["t-a2"]),
  deck("6", ["t-pg"]),
  deck("7", ["t-home"]),
]);

describe("block changes", () => {
  const w = { id: "w", name: "W", color: "blue" as const };
  test("add with Decks, assign out, drop keeps the Decks", () => {
    let s = addBlock(today, w, ["1", "2"]);
    expect(s.decks.filter((m) => m.block === "w").map((m) => m.id)).toEqual(["1", "2"]);
    s = assignDeck(s, "2", null);
    expect(s.decks[1]).not.toHaveProperty("block");
    s = addBlock(s, { id: "p", name: "P", color: "rose" });
    const dropped = dropBlock(s, "w");
    expect(dropped.blocks?.map((b) => b.id)).toEqual(["p"]);
    expect(dropped.decks).toHaveLength(today.decks.length);
    expect(dropped.decks.some((m) => m.block === "w")).toBe(false);
  });
});

describe("suggestBlock", () => {
  test("the one block already working on the Deck's project", () => {
    const s = ws(
      [deck("1", ["t-back"], "w"), deck("4", ["t-a1"], "a"), deck("2", ["t-env"])],
      [
        { id: "w", name: "Work", color: "blue" },
        { id: "a", name: "Agentic", color: "violet" },
      ],
    );
    const loose = s.decks[2];
    if (!loose) throw new Error("fixture");
    // The env's repos are Acme's, like the backend's.
    expect(suggestBlock(s, loose, terminals, repos)?.id).toBe("w");
    expect(suggestBlock(s, deck("7", ["t-home"]), terminals, repos)).toBeNull();
  });
  test("a Deck made in the wrong block is pointed to the right one, never to its own", () => {
    const blocks = [
      { id: "w", name: "Work", color: "blue" as const },
      { id: "a", name: "Agentic", color: "violet" as const },
    ];
    const wrong = deck("2", ["t-env"], "a");
    const s = ws([deck("1", ["t-back"], "w"), deck("4", ["t-a1"], "a"), wrong], blocks);
    expect(suggestBlock(s, wrong, terminals, repos)?.id).toBe("w");
    const right = deck("2", ["t-env"], "w");
    const t = ws([deck("1", ["t-back"], "w"), right], blocks);
    expect(suggestBlock(t, right, terminals, repos)).toBeNull();
    // Alone in its block, a Deck does not suggest that block for itself.
    const alone = deck("1", ["t-back"]);
    expect(suggestBlock(ws([alone], blocks), alone, terminals, repos)).toBeNull();
  });
});

describe("seedBlocks", () => {
  test("one proposal per project, biggest first; a Deck on no project stays out", () => {
    const proposal = seedBlocks(today, terminals, repos);
    expect(proposal.map((p) => [p.name, p.decks])).toEqual([
      ["Acme", ["1", "2"]],
      ["agentic-os", ["4", "5"]],
      ["cv-astro", ["3"]],
      ["poneglyph", ["6"]],
    ]);
    expect(new Set(proposal.map((p) => p.color)).size).toBe(4);
  });
  test("merging folds one proposal into another", () => {
    const proposal = mergeProposal(seedBlocks(today, terminals, repos), "poneglyph", "cv-astro");
    expect(proposal.find((p) => p.key === "cv-astro")?.decks).toEqual(["3", "6"]);
    expect(proposal.some((p) => p.key === "poneglyph")).toBe(false);
  });
  test("Decks already in a block are not proposed again", () => {
    const s = addBlock(today, { id: "w", name: "Work", color: "blue" }, ["1", "2"]);
    expect(seedBlocks(s, terminals, repos).some((p) => p.key === "Acme")).toBe(false);
  });
});

describe("groupByState", () => {
  test("waits, runs and closed in that order; the most pressing first in each, else the list's order", () => {
    const items = [
      { id: "a", rank: 6 },
      { id: "b", rank: 3 },
      { id: "c", rank: 4 },
      { id: "d", rank: 0 },
      { id: "e", rank: 5 },
      { id: "f", rank: 2 },
      { id: "g", rank: 2 },
    ];
    const groups = groupByState(items, (x) => x.rank);
    expect(groups.map((g) => [g.name, g.items.map((x) => x.id).join("")])).toEqual([
      ["Waiting on you", "dfgb"],
      ["Running", "ce"],
      ["Closed", "a"],
    ]);
  });
  test("all seven ranks come out error, question, done, idle, working, running, closed", () => {
    const items = [6, 5, 4, 3, 2, 1, 0, 5, 4].map((rank, at) => ({ id: `${rank}${at}`, rank }));
    const order = groupByState(items, (x) => x.rank).flatMap((g) => g.items.map((x) => x.id));
    expect(order).toEqual(["06", "15", "24", "33", "42", "48", "51", "57", "60"]);
  });
  test("an empty group is left out", () => {
    expect(groupByState([{ rank: 4 }], (x) => x.rank).map((g) => g.key)).toEqual(["runs"]);
  });
});

describe("byBlock", () => {
  test("a band per block in the blocks' order, \"No block\" last, each in the list's order", () => {
    const s = ws(
      [
        deck("1", [], "b"),
        deck("2", []),
        deck("3", [], "a"),
        deck("4", [], "gone"),
        deck("5", [], "b"),
      ],
      [
        { id: "a", name: "Personal", color: "rose" },
        { id: "b", name: "Work", color: "green" },
        { id: "empty", name: "Empty", color: "slate" },
      ],
    );
    const bands = byBlock(
      s.decks.map((m) => ({ deck: m })),
      s,
    );
    expect(
      bands.map((b) => [b.key, b.name, b.color, b.items.map((x) => x.deck.id).join("")]),
    ).toEqual([
      ["a", "Personal", "rose", "3"],
      ["b", "Work", "green", "15"],
      ["", "No block", null, "24"],
    ]);
  });
});

describe("rail folds", () => {
  test("a Deck's stand: a loud wait first, then any agent at work, then every turn over", () => {
    expect(deckStand(true, [4], true)).toBe("asks");
    expect(deckStand(true, [], false)).toBe("asks");
    // A turn looked at (3) outranks work (4): the Deck still works.
    expect(deckStand(false, [3, 4], true)).toBe("working");
    expect(deckStand(false, [3, 6], true)).toBe("done");
    expect(deckStand(false, [6], true)).toBe("done");
    // A running shell with no agent at work, an empty Deck, one not read: none of them.
    expect(deckStand(false, [3, 5], true)).toBeNull();
    expect(deckStand(false, [], true)).toBeNull();
    expect(deckStand(false, [6], false)).toBeNull();
  });
  const item = (id: string) => ({ deck: { id } });
  const stands: Record<string, "asks" | "working" | "done" | null> = {
    a: "asks",
    w: "working",
    d1: "done",
    d2: "done",
    n: null,
  };
  const groups = [
    { key: "x", items: [item("a"), item("d1"), item("w"), item("n")] },
    { key: "y", items: [item("d2")] },
  ];
  const ids = (list: { deck: { id: string } }[]) => list.map((x) => x.deck.id);
  const view = (open = "") =>
    railView(groups, (x) => stands[x.deck.id] ?? null, open).map((g) => ({
      key: g.key,
      shown: ids(g.shown),
      folded: ids(g.folded),
    }));
  test("the done cards fold per group, in the list's order", () => {
    expect(view()).toEqual([
      { key: "x", shown: ["a", "w", "n"], folded: ["d1"] },
      { key: "y", shown: [], folded: ["d2"] },
    ]);
  });
  test("the open Deck is always in sight, never folded", () => {
    expect(view("d1")[0]).toEqual({ key: "x", shown: ["a", "d1", "w", "n"], folded: [] });
    expect(view("d2")[1]).toEqual({ key: "y", shown: ["d2"], folded: [] });
  });
});
