import { describe, expect, test } from "bun:test";
import { ZodError } from "zod";
import { hashTone } from "../../../shared/agent-tones.ts";
import type { SharedDeck, WorkspaceCommand, WorkspaceIntent } from "../../../shared/workspace.ts";
import { openDb } from "../../db.ts";
import { applyIntent, giveTone, WorkspaceConflict, WorkspaceStore } from "./store.ts";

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
    ] as Parameters<typeof applyIntent>[1][])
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
      tonesSince: first.tonesSince,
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

describe("agent hues", () => {
  // Terminal rows as server/deps.ts reads them.
  const rows =
    (ended: string[], open: string[] = []) =>
    () => [...ended.map((id) => ({ id, open: false })), ...open.map((id) => ({ id, open: true }))];
  // "a" had a row when the server first kept hues (its hash is teal); the rest launch after.
  const seeded = () => {
    const db = openDb(":memory:");
    const store = new WorkspaceStore(db, undefined, rows([], ["a"]));
    store.apply({
      requestId: crypto.randomUUID(),
      expectedRevision: 0,
      action: {
        kind: "import",
        decks: [{ id: "d", name: "D", ids: ["a", "b", "c", "e", "f"] }],
      },
    });
    const tone = (tile: string, peers: string[] = []) =>
      store.apply({
        requestId: crypto.randomUUID(),
        action: { kind: "intent", intent: { kind: "tone", tile, peers } },
      });
    return { db, store, tone };
  };

  test("an agent takes a hue none of its Deck's agents keeps, and repeats only once all are kept", () => {
    const { db, tone } = seeded();
    expect(hashTone("a")).toBe("teal");
    expect(tone("b", ["a"]).tones).toEqual({ a: "teal", b: "orchid" });
    expect(tone("c", ["a", "b"]).tones?.c).toBe("fuchsia");
    // Every hue kept once: the least kept, the first in the list on a tie.
    expect(tone("e", ["a", "b", "c"]).tones?.e).toBe("teal");
    expect(tone("f", ["a", "b", "c", "e"]).tones?.f).toBe("orchid");
    db.close();
  });

  test("an agent with a row at the first mark keeps its hash: asked again after a wake, nothing changes", () => {
    const { db, store, tone } = seeded();
    const before = store.read();
    expect(before.tones).toEqual({ a: "teal" });
    expect(tone("a", ["b"])).toEqual(before);
    db.close();
  });

  test("a hue is given once: a second ask, an add and a move keep it, and it moves the revision", () => {
    const { db, store, tone } = seeded();
    const given = tone("b");
    expect(given.revision).toBe(2);
    expect(given.tones).toEqual({ a: "teal", b: "teal" });
    // Asked again with other peers: nothing changes, the revision stays.
    expect(tone("b", ["x", "a"])).toEqual(given);
    const send = (intent: WorkspaceIntent) =>
      store.apply({ requestId: crypto.randomUUID(), action: { kind: "intent", intent } });
    send({ kind: "create", deck: "other", name: "Other" });
    expect(send({ kind: "move", deck: "other", tile: "b" }).tones).toEqual(given.tones);
    expect(send({ kind: "rename", deck: "d", name: "Renamed" }).tones).toEqual(given.tones);
    // Read again from the row, as after a restart.
    expect(new WorkspaceStore(db).read().tones).toEqual(given.tones);
    db.close();
  });

  test("past 500 hues the oldest of no Deck goes", () => {
    const full = Object.fromEntries(
      Array.from({ length: 500 }, (_, i) => [`t${i}`, "teal" as const]),
    );
    const next = giveTone(full, { kind: "tone", tile: "new", peers: [] }, new Set(["t0"]));
    expect(Object.keys(next ?? {})).toHaveLength(500);
    // t0 is in a Deck: t1 goes instead.
    expect(next?.t0).toBe("teal");
    expect(next?.t1).toBeUndefined();
    // Only its peers count: with none, the first hue.
    expect(next?.new).toBe("teal");
  });

  test("the first start that keeps hues marks when, once, and gives every terminal with a row its hash; a panel never takes one", () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO workspace_state VALUES (1,4,?)", [
      JSON.stringify({ decks: [{ id: "d", name: "D", ids: ["t"] }], blocks: [] }),
    ]);
    const since = new WorkspaceStore(db, undefined, rows(["t"], ["u"])).read();
    expect(since.revision).toBe(5);
    expect(since.tonesSince).toBeString();
    expect(since.tones).toEqual({ t: hashTone("t"), u: hashTone("u") });
    // A row id that `Id` refuses is left out, or every later read would throw and 4317 not start.
    const bad = openDb(":memory:");
    bad.run("INSERT INTO workspace_state VALUES (1,4,?)", [
      JSON.stringify({ decks: [], blocks: [] }),
    ]);
    new WorkspaceStore(bad, undefined, rows(["ok", "x\u0007y", "", "git:p"]));
    expect(new WorkspaceStore(bad).read().tones).toEqual({ ok: hashTone("ok") });
    bad.close();
    // Reading never writes, and a second start keeps the first mark and adds no one.
    expect(new WorkspaceStore(db, undefined, rows(["v"])).read()).toEqual(since);
    expect(new WorkspaceStore(openDb(":memory:")).read()).toEqual({
      revision: 0,
      decks: [],
      blocks: [],
    });
    expect(() =>
      new WorkspaceStore(db).apply({
        requestId: crypto.randomUUID(),
        action: { kind: "intent", intent: { kind: "tone", tile: "git:x", peers: [] } },
      }),
    ).toThrow(ZodError);
    db.close();
  });

  test("a store not given the terminals keeps no hues: no mark, and a tone intent changes nothing", () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO workspace_state VALUES (1,4,?)", [
      JSON.stringify({ decks: [{ id: "d", name: "D", ids: ["t"] }], blocks: [] }),
    ]);
    const store = new WorkspaceStore(db);
    expect(store.read()).toEqual({
      revision: 4,
      decks: [{ id: "d", name: "D", ids: ["t"] }],
      blocks: [],
    });
    const after = store.apply({
      requestId: crypto.randomUUID(),
      action: { kind: "intent", intent: { kind: "tone", tile: "t", peers: [] } },
    });
    expect(after.revision).toBe(4);
    expect(after.tones).toBeUndefined();
    expect(after.tonesSince).toBeUndefined();
    db.close();
  });

  test("past 500 hues an open terminal in no Deck keeps its hash, at the seed and after 501 launches", () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO workspace_state VALUES (1,4,?)", [
      JSON.stringify({ decks: [{ id: "d", name: "D", ids: ["in-deck"] }], blocks: [] }),
    ]);
    // An open terminal listed first, so only its being open keeps it, then 520 ended ones.
    const ended = Array.from({ length: 520 }, (_, i) => `ended${i}`);
    const list = rows(["in-deck", ...ended]);
    const store = new WorkspaceStore(db, undefined, () => [
      { id: "old-open", open: true },
      ...list(),
    ]);
    const seeded = store.read().tones;
    expect(Object.keys(seeded ?? {})).toHaveLength(500);
    expect(seeded?.["old-open"]).toBe(hashTone("old-open"));
    expect(seeded?.["in-deck"]).toBe(hashTone("in-deck"));
    expect(seeded?.ended0).toBeUndefined();
    // Each launch adds a hue and prunes again: the ended ones go, then the oldest launches.
    for (let i = 0; i < 501; i++)
      store.apply({
        requestId: crypto.randomUUID(),
        action: { kind: "intent", intent: { kind: "tone", tile: `new${i}`, peers: [] } },
      });
    const after = store.read().tones;
    expect(Object.keys(after ?? {})).toHaveLength(500);
    expect(after?.["old-open"]).toBe(hashTone("old-open"));
    expect(after?.["in-deck"]).toBe(hashTone("in-deck"));
    expect(after?.new500).toBeString();
    expect(after?.new0).toBeUndefined();
    db.close();
  });

  test("the request ledger keeps no hues, and a replayed request answers with today's", () => {
    const { db, store, tone } = seeded();
    const requestId = crypto.randomUUID();
    const move = {
      requestId,
      action: { kind: "intent", intent: { kind: "rename", deck: "d", name: "E" } },
    } as const;
    store.apply(move);
    tone("b", ["a"]);
    const row = db
      .query<{ result: string }, [string]>(
        "SELECT result FROM workspace_requests WHERE request_id=?",
      )
      .get(requestId);
    expect(JSON.parse(row?.result ?? "{}").tones).toBeUndefined();
    expect(store.apply(move).tones).toEqual({ a: "teal", b: "orchid" });
    db.close();
  });

  test("a kept hue no longer in the list still reads, so the workspace starts", () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO workspace_state VALUES (1,4,?)", [
      JSON.stringify({
        decks: [{ id: "d", name: "D", ids: ["abc"] }],
        blocks: [],
        tones: { abc: "blush" },
        tonesSince: "2026-12-06T20:00:00.000Z",
      }),
    ]);
    expect(new WorkspaceStore(db).read().tones).toEqual({ abc: "blush" });
    db.close();
  });
});
