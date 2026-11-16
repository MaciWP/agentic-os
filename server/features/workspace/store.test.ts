import { describe, expect, test } from "bun:test";
import { ZodError } from "zod";
import type { SharedDeck, WorkspaceCommand, WorkspaceIntent } from "../../../shared/workspace.ts";
import { openDb } from "../../db.ts";
import { applyIntent, WorkspaceConflict, WorkspaceStore } from "./store.ts";

test("an import starts the shared Decks once; a retried id replays it, a reused one conflicts", () => {
  const db = openDb(":memory:");
  let events = 0;
  const a = new WorkspaceStore(db, () => {
    expect(db.inTransaction).toBe(false);
    events++;
  });
  const b = new WorkspaceStore(db);
  const seed = {
    requestId: crypto.randomUUID(),
    expectedRevision: 0,
    action: { kind: "import" as const, decks: [{ id: "one", name: "Deck 1", ids: ["t1"] }] },
  };
  const first = a.apply(seed);
  expect(b.read()).toEqual(first);
  expect(a.apply(seed)).toEqual(first);
  expect(events).toBe(1);
  const again = (expectedRevision: number) => () =>
    b.apply({ ...seed, requestId: crypto.randomUUID(), expectedRevision });
  expect(again(0)).toThrow("workspace_changed");
  expect(again(1)).toThrow("already_initialized");
  expect(() =>
    a.apply({
      ...seed,
      action: { kind: "import", decks: [{ id: "x", name: "changed", ids: [] }] },
    }),
  ).toThrow("request_conflict");
  expect(a.read()).toEqual(first);
  db.close();
});

// A client changes membership one tile at a time; it can never set a Deck's members wholesale,
// which would drop a tile another device just added.
test("a command that sets members is refused by the contract", () => {
  const db = openDb(":memory:");
  const store = new WorkspaceStore(db);
  store.apply({
    requestId: crypto.randomUUID(),
    expectedRevision: 0,
    action: { kind: "import", decks: [{ id: "one", name: "Deck 1", ids: ["t1"] }] },
  });
  const edit = {
    requestId: crypto.randomUUID(),
    expectedRevision: 1,
    action: { kind: "edit", edits: [{ kind: "members", id: "one", ids: [] }] },
  };
  expect(() => store.apply(edit as unknown as WorkspaceCommand)).toThrow(ZodError);
  expect(store.read().decks[0]?.ids).toEqual(["t1"]);
  db.close();
});

describe("intents", () => {
  const seeded = (decks: SharedDeck[]) => {
    const db = openDb(":memory:");
    const store = new WorkspaceStore(db);
    store.apply({
      requestId: crypto.randomUUID(),
      expectedRevision: 0,
      action: { kind: "import", decks },
    });
    return { db, store };
  };
  const send = (store: WorkspaceStore, intent: WorkspaceIntent, requestId = crypto.randomUUID()) =>
    store.apply({ requestId, action: { kind: "intent", intent } });
  const start: SharedDeck[] = [
    { id: "a", name: "A", ids: ["t1"] },
    { id: "b", name: "B", ids: ["t2"] },
  ];
  const membersAfter = (intents: WorkspaceIntent[]) => {
    const { db, store } = seeded(start);
    for (const intent of intents) send(store, intent);
    const decks = store.read().decks.map((m) => ({ ...m, ids: [...m.ids].sort() }));
    db.close();
    return decks;
  };

  // AC2: two clients act from the same state on different terminals or Decks; the server keeps
  // both, whatever reaches it first, and never refuses one for the other's revision.
  test.each<[string, WorkspaceIntent, WorkspaceIntent]>([
    [
      "two adds to one Deck",
      { kind: "add", deck: "a", tile: "t3" },
      { kind: "add", deck: "a", tile: "t4" },
    ],
    [
      "add beside a rename",
      { kind: "add", deck: "a", tile: "t3" },
      { kind: "rename", deck: "a", name: "Bugs" },
    ],
    [
      "add beside closing another Deck",
      { kind: "add", deck: "a", tile: "t3" },
      { kind: "close", deck: "b" },
    ],
    [
      "move beside a remove",
      { kind: "move", deck: "b", tile: "t1" },
      { kind: "remove", deck: "b", tile: "t2" },
    ],
    [
      "a new Deck beside an add",
      { kind: "create", deck: "c", name: "C", tile: "t2" },
      { kind: "add", deck: "a", tile: "t3" },
    ],
  ])("%s: either order, same Decks", (_, one, two) => {
    expect(membersAfter([one, two])).toEqual(membersAfter([two, one]));
  });

  // AC3 (P1): the first to arrive wins; the second is refused, with the state it met.
  test("a terminal added to two Decks stays in the first; the second learns where it is", () => {
    const { db, store } = seeded(start);
    send(store, { kind: "add", deck: "a", tile: "t9" });
    let refused: unknown;
    try {
      send(store, { kind: "add", deck: "b", tile: "t9" });
    } catch (err) {
      refused = err;
    }
    expect(refused).toBeInstanceOf(WorkspaceConflict);
    expect((refused as WorkspaceConflict).message).toBe("terminal_elsewhere");
    expect((refused as WorkspaceConflict).current?.decks.find((m) => m.id === "a")?.ids).toContain(
      "t9",
    );
    // Moving it is what takes it over.
    send(store, { kind: "move", deck: "b", tile: "t9" });
    expect(store.read().decks.map((m) => m.ids)).toEqual([["t1"], ["t2", "t9"]]);
    db.close();
  });

  test("two adds for the last free place: the second is refused as full", () => {
    const { db, store } = seeded([{ id: "a", name: "A", ids: ["1", "2", "3", "4", "5"] }]);
    send(store, { kind: "add", deck: "a", tile: "6" });
    expect(() => send(store, { kind: "add", deck: "a", tile: "7" })).toThrow("deck_full");
    expect(store.read().decks[0]?.ids).toHaveLength(6);
    db.close();
  });

  test("places: a card and a frame placed, kept, given back by Arrange; a drop on the same place keeps the revision", () => {
    const { db, store } = seeded(start);
    const placed = send(store, { kind: "place", deck: "a", tile: "t1", x: 30, y: 40 });
    send(store, { kind: "place-deck", deck: "a", x: 900, y: 0 });
    expect(store.read().decks[0]).toMatchObject({
      at: { x: 900, y: 0 },
      pos: { t1: { x: 30, y: 40 } },
    });
    const now = store.read().revision;
    expect(send(store, { kind: "place", deck: "a", tile: "t1", x: 30, y: 40 }).revision).toBe(now);
    expect(placed.revision).toBeLessThan(now);
    // One card back to its slot, then the frame alone, then the whole Deck.
    send(store, { kind: "unplace", deck: "a", tile: "t1" });
    expect(store.read().decks[0]).toEqual({
      id: "a",
      name: "A",
      ids: ["t1"],
      at: { x: 900, y: 0 },
    });
    send(store, { kind: "place", deck: "a", tile: "t1", x: 30, y: 40 });
    send(store, { kind: "unplace", deck: "a", frame: true });
    expect(store.read().decks[0]?.at).toBeUndefined();
    expect(store.read().decks[0]?.pos).toEqual({ t1: { x: 30, y: 40 } });
    send(store, { kind: "place-deck", deck: "a", x: 900, y: 0 });
    send(store, { kind: "unplace", deck: "a" });
    expect(store.read().decks[0]).toEqual({ id: "a", name: "A", ids: ["t1"] });
    db.close();
  });

  test("a place goes with its tile: remove, move, create and close drop it; the other Deck keeps its own", () => {
    const { db, store } = seeded(start);
    send(store, { kind: "place", deck: "a", tile: "t1", x: 1, y: 2 });
    send(store, { kind: "place", deck: "b", tile: "t2", x: 3, y: 4 });
    send(store, { kind: "move", deck: "b", tile: "t1" });
    expect(store.read().decks.map((m) => m.pos)).toEqual([undefined, { t2: { x: 3, y: 4 } }]);
    send(store, { kind: "create", deck: "c", name: "C", tile: "t2" });
    expect(store.read().decks.find((m) => m.id === "b")?.pos).toBeUndefined();
    send(store, { kind: "place", deck: "c", tile: "t2", x: 5, y: 6 });
    send(store, { kind: "remove", deck: "c", tile: "t2" });
    expect(store.read().decks.find((m) => m.id === "c")?.pos).toBeUndefined();
    send(store, { kind: "place-deck", deck: "c", x: 10, y: 10 });
    send(store, { kind: "close", deck: "c" });
    expect(store.read().decks.map((m) => m.id)).toEqual(["a", "b"]);
    db.close();
  });

  test("a place for a tile or a Deck no longer there is refused; a place off the Canvas never parses", () => {
    const { db, store } = seeded(start);
    expect(() => send(store, { kind: "place", deck: "a", tile: "t2", x: 0, y: 0 })).toThrow(
      "tile_missing",
    );
    expect(() => send(store, { kind: "place-deck", deck: "gone", x: 0, y: 0 })).toThrow(
      "deck_missing",
    );
    for (const bad of [-1, 0.5, 100_001, Number.NaN])
      expect(() => send(store, { kind: "place", deck: "a", tile: "t1", x: bad, y: 0 })).toThrow(
        ZodError,
      );
    // An import that places a tile outside its Deck is refused too.
    const otherDb = openDb(":memory:");
    const other = new WorkspaceStore(otherDb);
    expect(() =>
      other.apply({
        requestId: crypto.randomUUID(),
        expectedRevision: 0,
        action: {
          kind: "import",
          decks: [{ id: "a", name: "A", ids: [], pos: { t9: { x: 0, y: 0 } } }],
        },
      }),
    ).toThrow();
    db.close();
    otherDb.close();
  });

  test("two places on different Decks: either order, same Decks", () => {
    const one: WorkspaceIntent = { kind: "place", deck: "a", tile: "t1", x: 5, y: 5 };
    const two: WorkspaceIntent = { kind: "place-deck", deck: "b", x: 700, y: 20 };
    expect(membersAfter([one, two])).toEqual(membersAfter([two, one]));
  });

  test("a repeated intent changes nothing and keeps the revision; a retried id answers the same", () => {
    const { db, store } = seeded(start);
    const id = crypto.randomUUID();
    const first = send(store, { kind: "add", deck: "a", tile: "t3" }, id);
    expect(send(store, { kind: "add", deck: "a", tile: "t3" }, id)).toEqual(first);
    expect(send(store, { kind: "add", deck: "a", tile: "t3" }).revision).toBe(first.revision);
    expect(send(store, { kind: "remove", deck: "b", tile: "nope" }).revision).toBe(first.revision);
    expect(send(store, { kind: "close", deck: "gone" }).revision).toBe(first.revision);
    db.close();
  });

  test("panels sit in several Decks; a terminal in one", () => {
    const state = { decks: start, blocks: [] };
    const one = applyIntent(state, { kind: "add", deck: "b", tile: "git:repo%3Aapp" });
    const both = applyIntent(one, { kind: "add", deck: "a", tile: "git:repo%3Aapp" });
    expect(both.decks.map((m) => m.ids.includes("git:repo%3Aapp"))).toEqual([true, true]);
    expect(applyIntent(both, { kind: "add", deck: "a", tile: "code:x" }).decks[0]?.ids).toContain(
      "code:x",
    );
    expect(() => applyIntent(state, { kind: "add", deck: "b", tile: "t1" })).toThrow(
      "terminal_elsewhere",
    );
  });

  test("closing the last Deck leaves an empty 'Deck 1'; a missing Deck refuses add, move, rename", () => {
    expect(
      applyIntent(
        { decks: [{ id: "x", name: "X", ids: ["t"] }], blocks: [] },
        { kind: "close", deck: "x" },
      ).decks,
    ).toEqual([{ id: "deck-1", name: "Deck 1", ids: [] }]);
    for (const intent of [
      { kind: "add", deck: "z", tile: "t" },
      { kind: "move", deck: "z", tile: "t" },
      { kind: "rename", deck: "z", name: "Z" },
    ] as WorkspaceIntent[])
      expect(() => applyIntent({ decks: start, blocks: [] }, intent)).toThrow("deck_missing");
  });

  test("an intent before the first import is refused; old stored Decks still load", () => {
    const db = openDb(":memory:");
    const store = new WorkspaceStore(db);
    expect(() => send(store, { kind: "add", deck: "a", tile: "t" })).toThrow("workspace_empty");
    // A body written by the edit-only server, read by this one.
    db.run("INSERT INTO workspace_state VALUES (1,4,?)", [JSON.stringify(start)]);
    expect(store.read()).toEqual({ revision: 4, decks: start, blocks: [] });
    expect(send(store, { kind: "add", deck: "b", tile: "t3" }).revision).toBe(5);
    db.close();
  });

  test("a body saved while Decks were called Mesas still loads", () => {
    const db = openDb(":memory:");
    const store = new WorkspaceStore(db);
    db.run("INSERT INTO workspace_state VALUES (1,2,?)", [
      JSON.stringify({ mesas: start, blocks: [] }),
    ]);
    expect(store.read()).toEqual({ revision: 2, decks: start, blocks: [] });
    db.close();
  });

  test("blocks: create with Decks, assign, rename, move, remove; Decks stay", () => {
    const { db, store } = seeded(start);
    const made = send(store, {
      kind: "block-create",
      block: "w",
      name: "Trabajo",
      color: "blue",
      decks: ["a"],
    });
    expect(made.blocks).toEqual([{ id: "w", name: "Trabajo", color: "blue" }]);
    expect(made.decks[0]?.block).toBe("w");
    send(store, { kind: "block-create", block: "p", name: "Personal", color: "rose" });
    send(store, { kind: "assign", deck: "b", block: "p" });
    send(store, { kind: "block-update", block: "p", name: "Casa" });
    send(store, { kind: "block-move", block: "p", index: 0 });
    expect(store.read().blocks.map((b) => b.name)).toEqual(["Casa", "Trabajo"]);
    expect(() => send(store, { kind: "assign", deck: "b", block: "nope" })).toThrow(
      "block_missing",
    );
    const after = send(store, { kind: "block-remove", block: "w" });
    expect(after.blocks.map((b) => b.id)).toEqual(["p"]);
    expect(after.decks).toEqual([
      { id: "a", name: "A", ids: ["t1"] },
      { id: "b", name: "B", ids: ["t2"], block: "p" },
    ]);
    // Repeating an intent changes nothing.
    const again = send(store, { kind: "assign", deck: "b", block: "p" });
    expect(again.revision).toBe(after.revision);
    expect(send(store, { kind: "assign", deck: "b", block: null }).decks[1]).toEqual({
      id: "b",
      name: "B",
      ids: ["t2"],
    });
    db.close();
  });

  test("a new Deck lands in the block it was made from; a removed block only loses the grouping", () => {
    const state = { decks: start, blocks: [{ id: "w", name: "W", color: "green" as const }] };
    const into = applyIntent(state, { kind: "create", deck: "c", name: "C", block: "w" });
    expect(into.decks[2]).toEqual({ id: "c", name: "C", ids: [], block: "w" });
    const gone = applyIntent(state, { kind: "create", deck: "c", name: "C", block: "x" });
    expect(gone.decks[2]).toEqual({ id: "c", name: "C", ids: [] });
  });

  test("the body keeps blocks; an import without them starts with none", () => {
    const db = openDb(":memory:");
    const store = new WorkspaceStore(db);
    const first = store.apply({
      requestId: crypto.randomUUID(),
      expectedRevision: 0,
      action: { kind: "import", decks: start },
    });
    expect(first.blocks).toEqual([]);
    send(store, { kind: "block-create", block: "w", name: "W", color: "amber", decks: ["b"] });
    const body = db.query<{ body: string }, []>("SELECT body FROM workspace_state").get()?.body;
    expect(JSON.parse(body ?? "null")).toEqual({
      decks: [start[0], { ...start[1], block: "w" }],
      blocks: [{ id: "w", name: "W", color: "amber" }],
    });
    // An import naming a block it does not carry is refused, never stored half.
    const other = openDb(":memory:");
    expect(() =>
      new WorkspaceStore(other).apply({
        requestId: crypto.randomUUID(),
        expectedRevision: 0,
        action: { kind: "import", decks: [{ id: "a", name: "A", ids: [], block: "ghost" }] },
      }),
    ).toThrow("block_missing");
    db.close();
    other.close();
  });
});
