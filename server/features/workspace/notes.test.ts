import { describe, expect, test } from "bun:test";
import { MAX_NOTES } from "../../../shared/notes.ts";
import { openDb } from "../../db.ts";
import { NotesStore, notesRoutes } from "./notes.ts";

const setup = (decks = ["d1"]) => {
  const live = [...decks];
  let changed = 0;
  const store = new NotesStore(
    openDb(":memory:"),
    () => live,
    () => changed++,
  );
  return { store, live, changes: () => changed };
};
const note = (over: object = {}) => ({
  id: crypto.randomUUID(),
  deck: "d1" as string | null,
  x: 10,
  y: 20,
  text: "Check the failing test",
  ...over,
});

describe("NotesStore", () => {
  test("a create retried is the same note; the same id with other text is a conflict", () => {
    const { store, changes } = setup();
    const n = note();
    expect(store.create(n)).toMatchObject({ notes: [{ id: n.id, text: n.text }] });
    expect(store.create(n)).toMatchObject({ notes: [{ id: n.id }] });
    expect(changes()).toBe(1);
    expect(store.create({ ...n, text: "Else" })).toMatchObject({ error: "note_conflict" });
  });

  test("a note goes only into a Deck that exists, and the Canvas holds so many", () => {
    const { store } = setup();
    expect(store.create(note({ deck: "gone" }))).toMatchObject({ error: "deck_missing" });
    expect(store.create(note({ deck: null }))).toMatchObject({ notes: [{ deck: null }] });
    for (let i = 1; i < MAX_NOTES; i++) store.create(note());
    expect(store.create(note())).toMatchObject({
      error: "notes_full",
      detail: expect.stringContaining("200"),
    });
  });

  test("moved, edited and removed; a remove retried answers the same", () => {
    const { store } = setup(["d1", "d2"]);
    const n = note();
    store.create(n);
    expect(store.move(n.id, { deck: "d2", x: 5, y: 6 })).toMatchObject({
      notes: [{ deck: "d2", x: 5, y: 6 }],
    });
    expect(store.move(n.id, { deck: "nope", x: 0, y: 0 })).toMatchObject({ error: "deck_missing" });
    expect(store.edit(n.id, { text: "Done" })).toMatchObject({ notes: [{ text: "Done" }] });
    expect(store.remove(n.id)).toEqual({ notes: [] });
    expect(store.remove(n.id)).toEqual({ notes: [] });
    expect(store.move(n.id, { deck: null, x: 0, y: 0 })).toMatchObject({ error: "note_missing" });
    expect(store.edit(n.id, { text: "x" })).toMatchObject({ error: "note_missing" });
  });

  test("a Deck closed takes its notes; background notes stay", () => {
    const { store, live, changes } = setup(["d1", "d2"]);
    store.create(note({ deck: "d1" }));
    const kept = note({ deck: "d2" });
    const loose = note({ deck: null });
    store.create(kept);
    store.create(loose);
    const before = changes();
    store.prune();
    expect(changes()).toBe(before);
    live.splice(live.indexOf("d1"), 1);
    store.prune();
    expect(
      store
        .list()
        .notes.map((n) => n.id)
        .sort(),
    ).toEqual([kept.id, loose.id].sort());
    expect(changes()).toBe(before + 1);
  });
});

describe("notesRoutes", () => {
  const call = (app: ReturnType<typeof notesRoutes>, method: string, path: string, body?: object) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    });

  test("create, move, edit and delete; refusals carry their status", async () => {
    const app = notesRoutes(setup().store);
    const n = note();
    expect((await call(app, "POST", "/", n)).status).toBe(200);
    expect((await call(app, "POST", "/", { ...n, text: "Other" })).status).toBe(409);
    expect((await call(app, "PATCH", `/${n.id}`, { deck: null, x: 1, y: 2 })).status).toBe(200);
    expect((await call(app, "PATCH", `/${n.id}`, { text: "Edited" })).status).toBe(200);
    expect((await call(app, "PATCH", `/${crypto.randomUUID()}`, { text: "x" })).status).toBe(404);
    expect((await call(app, "DELETE", `/${n.id}`)).status).toBe(200);
    const listed = await (await call(app, "GET", "/")).json();
    expect(listed).toEqual({ notes: [] });
  });

  test("pasted prose is kept: emoji joiners, zero-width spaces, soft hyphens, CRLF", async () => {
    const app = notesRoutes(setup().store);
    const n = note({ text: "Ship 👩\u200d💻 to\u200bday, co\u00adop\r\nnext line" });
    const r = await call(app, "POST", "/", n);
    expect(r.status).toBe(200);
    expect((await r.json()).notes[0].text).toBe(
      "Ship 👩\u200d💻 to\u200bday, co\u00adop\nnext line",
    );
  });

  test("malformed input is a 400, never stored", async () => {
    const app = notesRoutes(setup().store);
    for (const bad of [
      { ...note(), text: "   " },
      { ...note(), text: "x".repeat(4001) },
      { ...note(), id: "not-a-uuid" },
      { ...note(), x: -1 },
      { ...note(), text: "bell\u0007" },
    ])
      expect((await call(app, "POST", "/", bad)).status).toBe(400);
    const edited = await call(app, "PATCH", `/${crypto.randomUUID()}`, { text: "bell\u0007" });
    expect(await edited.json()).toEqual({
      error: "bad_request",
      detail: "A note cannot hold control characters",
    });
    expect((await call(app, "PATCH", "/not-a-uuid", { text: "x" })).status).toBe(400);
    expect((await call(app, "PATCH", `/${crypto.randomUUID()}`, { y: 1 })).status).toBe(400);
    expect((await call(app, "DELETE", "/nope")).status).toBe(400);
    expect(await (await call(app, "GET", "/")).json()).toEqual({ notes: [] });
  });
});
