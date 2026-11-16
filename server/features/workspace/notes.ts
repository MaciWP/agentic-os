import type { Database } from "bun:sqlite";
import { type Context, Hono } from "hono";
import { z } from "zod";
import {
  CanvasNote,
  MAX_NOTES,
  NoteEdit,
  NoteMove,
  type NotesList,
} from "../../../shared/notes.ts";

// Why a note command was refused: its code, the sentence the page shows, its HTTP status.
const REFUSALS = {
  note_missing: [404, "That note no longer exists: it was deleted, here or on another device."],
  note_conflict: [409, "Another note already has this id."],
  notes_full: [409, `The Canvas holds ${MAX_NOTES} notes at most: delete one first.`],
  deck_missing: [409, "That Deck no longer exists: it was closed, here or on another device."],
} as const;
export type Refusal = { error: keyof typeof REFUSALS; detail: string };
const refuse = (error: Refusal["error"]): Refusal => ({ error, detail: REFUSALS[error][1] });

// The Canvas notes: the one writer of `canvas_notes`. A note in a Deck goes when that Deck
// closes (`prune`, run on every workspace change); `decks` lists the Decks that exist now.
export class NotesStore {
  constructor(
    private db: Database,
    private decks: () => readonly string[],
    private changed: () => void = () => {},
  ) {}

  list(): NotesList {
    const rows = this.db
      .query<
        { id: string; deck: string | null; x: number; y: number; text: string; created_at: string },
        []
      >("SELECT id,deck,x,y,text,created_at FROM canvas_notes ORDER BY created_at, id")
      .all();
    return { notes: rows.map(({ created_at, ...n }) => ({ ...n, createdAt: created_at })) };
  }

  // The same id with the same content is the same note (a retried create); with other content,
  // a conflict.
  create(note: CanvasNote): NotesList | Refusal {
    const had = this.row(note.id);
    if (had) {
      const same =
        had.deck === note.deck && had.x === note.x && had.y === note.y && had.text === note.text;
      return same ? this.list() : refuse("note_conflict");
    }
    const room = this.room(note.deck);
    if (room) return room;
    this.db.run("INSERT INTO canvas_notes (id,deck,x,y,text,created_at) VALUES (?,?,?,?,?,?)", [
      note.id,
      note.deck,
      note.x,
      note.y,
      note.text,
      new Date().toISOString(),
    ]);
    this.changed();
    return this.list();
  }

  move(id: string, to: z.infer<typeof NoteMove>): NotesList | Refusal {
    if (!this.row(id)) return refuse("note_missing");
    if (to.deck !== null && !this.decks().includes(to.deck)) return refuse("deck_missing");
    this.db.run("UPDATE canvas_notes SET deck=?,x=?,y=? WHERE id=?", [to.deck, to.x, to.y, id]);
    this.changed();
    return this.list();
  }

  edit(id: string, { text }: z.infer<typeof NoteEdit>): NotesList | Refusal {
    if (!this.row(id)) return refuse("note_missing");
    this.db.run("UPDATE canvas_notes SET text=? WHERE id=?", [text, id]);
    this.changed();
    return this.list();
  }

  has(id: string): boolean {
    return this.row(id) !== null;
  }

  // Why a new note could not go into `deck` (null: the background) now, or null if it can.
  room(deck: string | null): Refusal | null {
    if (deck !== null && !this.decks().includes(deck)) return refuse("deck_missing");
    const count = this.db.query<{ n: number }, []>("SELECT count(*) n FROM canvas_notes").get();
    return (count?.n ?? 0) >= MAX_NOTES ? refuse("notes_full") : null;
  }

  // Gone already is done: a retried remove answers the same.
  remove(id: string): NotesList {
    if (this.db.run("DELETE FROM canvas_notes WHERE id=?", [id]).changes > 0) this.changed();
    return this.list();
  }

  // The notes of Decks that no longer exist go with them.
  prune(): void {
    const live = this.decks();
    const gone = this.db
      .query<{ id: string; deck: string }, []>(
        "SELECT id,deck FROM canvas_notes WHERE deck IS NOT NULL",
      )
      .all()
      .filter((n) => !live.includes(n.deck));
    if (!gone.length) return;
    const drop = this.db.prepare("DELETE FROM canvas_notes WHERE id=?");
    this.db.transaction(() => {
      for (const n of gone) drop.run(n.id);
    })();
    this.changed();
  }

  private row(id: string) {
    return this.db
      .query<{ deck: string | null; x: number; y: number; text: string }, [string]>(
        "SELECT deck,x,y,text FROM canvas_notes WHERE id=?",
      )
      .get(id);
  }
}

const NoteId = z.uuid();
const answer = (c: Context, r: NotesList | Refusal) =>
  "error" in r ? c.json(r, REFUSALS[r.error][0]) : c.json(r);

export function notesRoutes(store: NotesStore) {
  return new Hono()
    .get("/", (c) => c.json(store.list()))
    .post("/", async (c) => {
      const note = CanvasNote.safeParse(await c.req.json().catch(() => null));
      if (!note.success)
        return c.json({ error: "bad_request", detail: note.error.issues[0]?.message ?? "" }, 400);
      return answer(c, store.create(note.data));
    })
    .patch("/:id", async (c) => {
      const id = NoteId.safeParse(c.req.param("id"));
      const body = await c.req.json().catch(() => null);
      const move = NoteMove.safeParse(body);
      const edit = NoteEdit.safeParse(body);
      if (id.success && move.success) return answer(c, store.move(id.data, move.data));
      if (id.success && edit.success) return answer(c, store.edit(id.data, edit.data));
      const asked = body && typeof body === "object" && "text" in body ? edit : move;
      return c.json({ error: "bad_request", detail: asked.error?.issues[0]?.message ?? "" }, 400);
    })
    .delete("/:id", (c) => {
      const id = NoteId.safeParse(c.req.param("id"));
      if (!id.success)
        return c.json({ error: "bad_request", detail: id.error.issues[0]?.message ?? "" }, 400);
      return c.json(store.remove(id.data));
    });
}
