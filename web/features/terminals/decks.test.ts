import { afterEach, describe, expect, test } from "bun:test";
import { membership } from "../../../shared/workspace.ts";
import { memoryStorage } from "../../test-storage.ts";
import { setCrewMembers } from "../crews/selection.ts";
import {
  activeDeck,
  autoName,
  closeDeck,
  createDeck,
  createDeckStore,
  deckTopic,
  isAutoName,
  keepMembership,
  moveTerminal,
  openInDeck,
  placeTile,
  renameDeck,
  reorderDeck,
  resolveDeckSearch,
  splitName,
  ticketBadge,
  ticketsIn,
  updateDeck,
  whenDeck,
} from "./decks.ts";
import { MAX_TILES } from "./grid-state.ts";
import { leadOf, phaseOf } from "./panel.tsx";
import { terminal } from "./test-fixtures.ts";
import { mergeWorkspace } from "./workspace-sync.tsx";

// A fresh in-memory local storage behind the Decks, for one test.
const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});
const storage = (entries: Record<string, string> | null = {}) => {
  const disk = memoryStorage("local", entries);
  restores.push(disk.restore);
  return disk.data;
};
const two = () => {
  storage();
  const first = createDeckStore().getSnapshot().workspace;
  return createDeck(openInDeck(first, "a"), "second");
};

describe("Decks", () => {
  test("whenDeck resolves once the store has the Deck, or false when it never comes", async () => {
    storage();
    const store = createDeckStore();
    const arriving = whenDeck("crew-1", 1_000, store);
    store.update((s) => createDeck(s, "crew-1"));
    expect(await arriving).toBe(true);
    expect(await whenDeck("crew-1", 1_000, store)).toBe(true);
    expect(await whenDeck("ghost", 20, store)).toBe(false);
  });
  test("imports the previous grid and split once, without deleting them", () => {
    const layout = { dir: "row", kids: [{ id: "a" }, { id: "b" }], sizes: [0.3, 0.7] };
    const disk = storage({ "aos.grid": "a,b", "aos.grid.layout": JSON.stringify(layout) });
    const store = createDeckStore();
    expect(store.getSnapshot().workspace.decks[0]).toMatchObject({
      name: "Deck 1",
      ids: ["a", "b"],
      layout,
    });
    store.update((s) => createDeck(s, "second"));
    disk.set("aos.grid", "old");
    expect(createDeckStore().getSnapshot().workspace.decks).toHaveLength(2);
    expect(disk.get("aos.grid.layout")).toBe(JSON.stringify(layout));
  });
  test("moving is exclusive and a full target changes neither Deck", () => {
    const start = two();
    const moved = moveTerminal(start, "a", "second");
    expect(moved.decks[0]?.ids).toEqual([]);
    expect(moved.decks[1]?.ids).toEqual(["a"]);
    expect(moved.activeId).toBe("second");
    let full = start;
    for (const id of ["b", "c", "d", "e", "f", "g"]) full = openInDeck(full, id);
    expect(moveTerminal(full, "a", "second")).toEqual(full);
    expect(openInDeck(full, "a").activeId).toBe(activeDeck(start, "deck-1").id);
  });
  test("a member opens its crew's full Deck with the room put back, never past the cap", () => {
    storage();
    const ids = ["m1", "b", "c", "d", "e", "f"];
    const start = updateDeck(createDeck(two(), "crew-1"), "crew-1", { ids });
    setCrewMembers([{ id: "crew-1", terminals: ["m9"] }]);
    const opened = openInDeck(start, "m9");
    expect(opened.activeId).toBe("crew-1");
    expect(activeDeck(opened, "crew-1").ids).toEqual([
      "room:crew-1",
      ...ids.slice(0, MAX_TILES - 1),
    ]);
    setCrewMembers([]);
  });
  test("closing releases terminals and closing the last Deck leaves an empty one", () => {
    const start = two();
    const closed = closeDeck(start, activeDeck(start, "deck-1").id);
    expect(closed.decks).toHaveLength(1);
    expect(closed.decks[0]?.ids).toEqual([]);
    expect(closeDeck(closed, "second").decks[0]).toMatchObject({ name: "Deck 1", ids: [] });
  });
  test("names, membership, maximization and layout survive another store", () => {
    storage();
    const store = createDeckStore();
    store.update(() => renameDeck(two(), "second", "  Review  "));
    expect(createDeckStore().getSnapshot().workspace).toEqual(store.getSnapshot().workspace);
    expect(store.getSnapshot().workspace.decks[1]?.name).toBe("Review");
    expect(renameDeck(two(), "second", " ")).toEqual(two());
    expect(renameDeck(two(), "second", "x".repeat(41))).toEqual(two());
  });
  test("a browser's Decks saved while they were called Mesas still load, auto names included", () => {
    const deck = { id: "m1", name: "Mesa 3", ids: ["a"], layout: null };
    storage({ "aos.mesas": JSON.stringify({ version: 1, activeId: "m1", mesas: [deck] }) });
    expect(createDeckStore().getSnapshot().workspace.decks).toEqual([deck]);
    expect(isAutoName("Mesa 3")).toBe(true);
  });
  test("bad storage falls back and failed writes retain the change in memory", () => {
    const disk = storage({ "aos.mesas": "broken" });
    const store = createDeckStore();
    expect(store.getSnapshot().workspace.decks).toHaveLength(1);
    disk.set = () => {
      throw new Error("quota");
    };
    store.update((s) => createDeck(s, "second"));
    expect(store.getSnapshot().workspace.decks).toHaveLength(2);
    expect(store.getSnapshot().saved).toBe(false);
  });
  test("legacy links omit another Deck's terminals and report their owner", () => {
    const start = two();
    const result = resolveDeckSearch(start, { ids: "a,b", max: "a" });
    expect(result.workspace.decks[1]?.ids).toEqual(["b"]);
    expect(result.workspace.decks[1]?.max).toBeUndefined();
    expect(result.omitted).toEqual(["Deck 1"]);
    expect(resolveDeckSearch(start, { deck: "missing" }).workspace.activeId).toBe("second");
  });
  test("a terminal link reaches its owner even when another tile was maximized", () => {
    let start = two();
    start = openInDeck(start, "b", activeDeck(start, "deck-1").id);
    start = { ...start, decks: start.decks.map((m, i) => (i === 0 ? { ...m, max: "b" } : m)) };
    const result = resolveDeckSearch(start, { deck: "second", t: "a" }).workspace;
    expect(result.activeId).toBe(activeDeck(start, "deck-1").id);
    expect(result.decks[0]?.max).toBe("a");
  });
  test("a launch can finish in its origin, or in the active Deck after its origin closes", () => {
    const start = two();
    const origin = activeDeck(start, "deck-1").id;
    expect(openInDeck(start, "new", origin).decks[0]?.ids).toEqual(["a", "new"]);
    expect(openInDeck(closeDeck(start, origin), "new", origin).decks[0]?.ids).toEqual(["new"]);
  });
  test("assigning a previewed terminal removes its temporary view from the other Deck", () => {
    storage();
    let state = createDeckStore().getSnapshot().workspace;
    for (const id of ["a", "b", "c", "d", "e", "f", "preview"]) state = openInDeck(state, id);
    expect(state.decks[0]?.max).toBe("preview");
    state = openInDeck(createDeck(state, "second"), "preview");
    expect(state.decks[0]?.max).toBeUndefined();
    expect(state.decks[1]?.ids).toEqual(["preview"]);
  });
  test("an emoji at the start of the name is the Deck's icon and survives a rename", () => {
    expect(splitName("🐛 Bugs")).toEqual({ icon: "🐛", base: "Bugs" });
    expect(splitName("🛠️ Deck 3")).toEqual({ icon: "🛠️", base: "Deck 3" });
    expect(splitName("Bugs 🐛")).toEqual({ icon: null, base: "Bugs 🐛" });
    expect(splitName("A Bugs")).toEqual({ icon: null, base: "A Bugs" });
    const named = renameDeck(two(), "second", "Review", "🔍");
    expect(named.decks[1]?.name).toBe("🔍 Review");
    expect(renameDeck(named, "second", "Backend").decks[1]?.name).toBe("🔍 Backend");
    expect(renameDeck(named, "second", "Backend", null).decks[1]?.name).toBe("Backend");
    // Not an emoji, two of them, or one joined with a ZWJ (a format character): refused.
    expect(renameDeck(two(), "second", "x", "a")).toEqual(two());
    expect(renameDeck(two(), "second", "x", "🐛🐛")).toEqual(two());
    expect(renameDeck(two(), "second", "x", "👩‍💻")).toEqual(two());
  });
  test("an empty name gives a chosen Deck back a free Deck N, so it names itself again", () => {
    const named = renameDeck(two(), "second", "Review", "🔍");
    const back = renameDeck(named, "second", "");
    expect(back.decks[1]?.name).toBe("🔍 Deck 2");
    expect(isAutoName("🔍 Deck 2")).toBe(true);
    expect(isAutoName("Review")).toBe(false);
    expect(createDeck(back, "third").decks[2]?.name).toBe("Deck 3");
  });
  test("an unnamed Deck shows its tickets, else a terminal's name or its agent's title", () => {
    const deck = { name: "Deck 1", ids: ["a", "b", "git:x"] };
    const a = terminal({
      id: "a",
      agent: { sessionId: null, state: "working", title: "Fix login" },
    });
    const b = terminal({ id: "b", name: "api" });
    expect(autoName(deck, [a, b])).toBe("api");
    expect(autoName({ ...deck, ids: ["a", "b"] }, [a])).toBe("Fix login");
    const tickets = [
      { ...a, ticket: "ABC-1033" },
      { ...b, ticket: "ABC-1200" },
    ];
    expect(autoName(deck, tickets)).toBe("ABC-1033 +1");
    expect(autoName(deck, [tickets[0] ?? a, b])).toBe("ABC-1033");
    expect(autoName({ ...deck, name: "Backend" }, tickets)).toBeNull();
    expect(autoName({ ...deck, ids: [] }, tickets)).toBeNull();
    expect(autoName(deck, [terminal({ id: "a", harness: "shell" })])).toBeNull();
  });
  test("a Deck's topic: its tickets as one badge, else its first free-text goal", () => {
    const goal = { kind: "goal" as const, id: 1, title: "Fix the login", closedAt: null };
    const a = terminal({ id: "a", ticket: "ABC-1" });
    const b = terminal({ id: "b", objective: goal });
    const deck = { name: "Deck 1", ids: ["a", "b"] };
    expect(deckTopic(deck, [a, b])).toMatchObject({
      tickets: ["ABC-1"],
      goal: "Fix the login",
    });
    expect(ticketBadge(["ABC-1", "ABC-2", "ABC-3"])).toBe("ABC-1 +2");
    expect(ticketBadge([])).toBeNull();
    // With no ticket, the goal names an auto Deck before what its terminals call themselves.
    expect(
      autoName({ ...deck, ids: ["b"] }, [terminal({ id: "b", objective: goal, name: "api" })]),
    ).toBe("Fix the login");
  });
  test("a Deck's lead is its most pressing terminal, so its icon matches its rank", () => {
    const at = (state: "working" | "needs_you", asks?: "question") =>
      terminal({ id: `${state}-${asks ?? ""}`, agent: { sessionId: null, state, asks } });
    const ended = terminal({ id: "ended", state: "exited", exitCode: 0 });
    const failed = terminal({ id: "failed", state: "exited", exitCode: 2 });
    const lead = (ts: ReturnType<typeof terminal>[], waiting: string[] = []) => {
      const top = leadOf(ts, new Set(waiting));
      return top && { key: phaseOf(top.t).key, rank: top.rank };
    };
    expect(lead([])).toBeNull();
    expect(lead([ended, at("working")])).toEqual({ key: "working", rank: 4 });
    // A turn nobody looked at beats work; once seen it still comes first, as idle.
    expect(lead([at("working"), at("needs_you")], ["needs_you-"])).toEqual({
      key: "turn",
      rank: 2,
    });
    expect(lead([at("working"), at("needs_you")])).toEqual({ key: "turn", rank: 3 });
    expect(lead([at("working"), at("needs_you", "question")])).toEqual({ key: "asks", rank: 1 });
    expect(lead([at("needs_you", "question"), failed], ["failed"])).toEqual({
      key: "failed",
      rank: 0,
    });
    // Seen, a failure is closed: what still runs or waits comes first.
    expect(lead([failed, at("working")])).toEqual({ key: "working", rank: 4 });
  });
  test("a tab moves to any place, and the shared workspace keeps this browser's order", () => {
    const three = createDeck(two(), "third");
    const order = (w: typeof three) => w.decks.map((m) => m.id);
    expect(order(reorderDeck(three, "third", 0))).toEqual(["third", "deck-1", "second"]);
    expect(order(reorderDeck(three, "deck-1", 1))).toEqual(["second", "deck-1", "third"]);
    expect(order(reorderDeck(three, "deck-1", 9))).toEqual(["second", "third", "deck-1"]);
    expect(reorderDeck(three, "deck-1", -1)).toBe(three);
    expect(reorderDeck(three, "missing", 0)).toBe(three);
    const local = reorderDeck(three, "third", 0);
    const remote = {
      revision: 3,
      blocks: [],
      decks: [
        { id: "deck-1", name: "Deck 1", ids: ["a"] },
        { id: "fourth", name: "Deck 4", ids: [] },
        { id: "third", name: "Deck 3", ids: [] },
        { id: "second", name: "Deck 2", ids: [] },
      ],
    };
    expect(order(mergeWorkspace(local, remote))).toEqual(["third", "deck-1", "second", "fourth"]);
  });
});

test("a Canvas place goes with its tile and survives any view change", () => {
  const placed = updateDeck(
    placeTile(openInDeck(two(), "b"), "second", "b", { x: 300, y: 40 }),
    "second",
    { at: { x: 900, y: 40 } },
  );
  expect(placed.decks.find((m) => m.id === "second")?.ids).toEqual(["b"]);
  const deck = (w: typeof placed) => w.decks.find((m) => m.id === "second");
  // A tile that leaves takes its place with it; the frame keeps its own.
  const left = updateDeck(placed, "second", { ids: [] });
  expect(deck(left)?.pos).toBeUndefined();
  expect(deck(left)?.at).toEqual({ x: 900, y: 40 });
  // A view change that dropped the places gets them back: only an intent changes them.
  const view = keepMembership(
    placed,
    updateDeck(placed, "second", { layout: null, pos: undefined, at: undefined }),
  );
  expect(deck(view)?.pos).toEqual(deck(placed)?.pos);
  expect(deck(view)?.at).toEqual({ x: 900, y: 40 });
  // What is shared names places only for the Deck's members.
  const stale = {
    id: "x",
    name: "X",
    ids: ["b"],
    pos: { b: { x: 1, y: 40 }, gone: { x: 2, y: 40 } },
  };
  expect(membership([stale])[0]?.pos).toEqual({ b: { x: 1, y: 40 } });
  expect(membership([{ ...stale, ids: [] }])[0]).not.toHaveProperty("pos");
});
describe("ticketsIn", () => {
  const proj = new Set(["PROJ"]);
  test("finds a key in a branch or a worktree folder, in any case, once", () => {
    expect(
      ticketsIn(["feature/PROJ-1160-fix", "/w/worktrees/proj-1160-pr2/backend", null], proj),
    ).toEqual(["PROJ-1160"]);
  });
  test("keeps only the user's projects and whole keys", () => {
    expect(ticketsIn(["utf-8", "ABC-12", "xproj-5", "PROJ-12a"], proj)).toEqual([]);
  });
});
