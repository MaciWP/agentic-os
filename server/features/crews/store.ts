import type { Database } from "bun:sqlite";
import { CrewRecord, RoomPost } from "../../../shared/crews.ts";
import { log } from "../../log.ts";
import { CoordinationError } from "../coordination/store.ts";

// The only owner of `crews` and `room_posts` (docs/adr/0013). The copies a post sends are
// coordination messages, written through CoordinationStore, never here.
export class CrewStore {
  constructor(
    private readonly db: Database,
    private readonly changed: () => void = () => {},
  ) {}
  private write<T>(run: () => T): T {
    const result = this.db.transaction(run).immediate();
    try {
      this.changed();
    } catch (err) {
      log("crews").error("notification failed", { err });
    }
    return result;
  }
  // Same request id and same input: what was stored. Same id, other input: a conflict.
  private replay(table: "crews" | "room_posts", key: string, request: unknown) {
    const r = this.db
      .query<{ body: string; request_body: string }, [string]>(
        `SELECT body, request_body FROM ${table} WHERE request_key=?`,
      )
      .get(key);
    if (!r) return;
    if (r.request_body !== JSON.stringify(request))
      throw new CoordinationError(
        "request_conflict",
        "this request id already names different input",
      );
    return JSON.parse(r.body) as unknown;
  }

  get(id: string): CrewRecord {
    const crew = this.find(id);
    if (!crew) throw new CoordinationError("crew_not_found", id, 404);
    return crew;
  }
  find(id: string): CrewRecord | undefined {
    const r = this.db
      .query<{ body: string }, [string]>("SELECT body FROM crews WHERE id=?")
      .get(id);
    return r ? CrewRecord.parse(JSON.parse(r.body)) : undefined;
  }
  // The newest crew a terminal is a member of, found in SQL: no other crew is parsed.
  byTerminal(terminalId: string): CrewRecord | undefined {
    const r = this.db
      .query<{ body: string }, [string]>(
        `SELECT body FROM crews WHERE EXISTS (
           SELECT 1 FROM json_each(body, '$.slots') WHERE json_extract(value, '$.terminalId') = ?)
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get(terminalId);
    return r ? CrewRecord.parse(JSON.parse(r.body)) : undefined;
  }
  list(): CrewRecord[] {
    return this.db
      .query<{ body: string }, []>("SELECT body FROM crews ORDER BY rowid DESC")
      .all()
      .map((r) => CrewRecord.parse(JSON.parse(r.body)));
  }
  // Stores a new crew, or returns the one this request already stored.
  create(request: unknown, crew: CrewRecord): { crew: CrewRecord; created: boolean } {
    return this.write(() => {
      const key = `crew:${crew.id}`;
      const stored = this.replay("crews", key, request);
      if (stored) return { crew: CrewRecord.parse(stored), created: false };
      this.db.run("INSERT INTO crews VALUES (?,?,?,?)", [
        crew.id,
        key,
        JSON.stringify(request),
        JSON.stringify(CrewRecord.parse(crew)),
      ]);
      return { crew, created: true };
    });
  }
  // Reads the crew again inside the write, so two launches finishing together both land.
  update(id: string, change: (c: CrewRecord) => CrewRecord): CrewRecord {
    return this.write(() => {
      const next = CrewRecord.parse(change(this.get(id)));
      this.db.run("UPDATE crews SET body=? WHERE id=?", [JSON.stringify(next), id]);
      return next;
    });
  }

  posts(crew: string): RoomPost[] {
    return this.db
      .query<{ body: string }, [string]>(
        "SELECT body FROM room_posts WHERE crew_id=? ORDER BY created_at, rowid",
      )
      .all(crew)
      .map((r) => RoomPost.parse(JSON.parse(r.body)));
  }
  // Every post's text in every crew still kept: the images they show stay (images/routes.ts).
  postTexts(): string[] {
    return this.db
      .query<{ body: string }, []>("SELECT body FROM room_posts")
      .all()
      .map((r) => RoomPost.parse(JSON.parse(r.body)).text);
  }
  getPost(crew: string, id: string): RoomPost {
    const r = this.db
      .query<{ body: string }, [string, string]>(
        "SELECT body FROM room_posts WHERE crew_id=? AND id=?",
      )
      .get(crew, id);
    if (!r) throw new CoordinationError("post_not_found", id, 404);
    return RoomPost.parse(JSON.parse(r.body));
  }
  // The post a request already stored, if any (a conflicting input throws).
  storedPost(key: string, request: unknown): RoomPost | undefined {
    const stored = this.replay("room_posts", key, request);
    return stored ? RoomPost.parse(stored) : undefined;
  }
  // `key` names the author and its request id; a replay returns the post already stored.
  addPost(key: string, request: unknown, post: RoomPost): { post: RoomPost; created: boolean } {
    return this.write(() => {
      const stored = this.replay("room_posts", key, request);
      if (stored) return { post: RoomPost.parse(stored), created: false };
      this.db.run("INSERT INTO room_posts VALUES (?,?,?,?,?,?)", [
        post.id,
        post.crew,
        key,
        JSON.stringify(request),
        JSON.stringify(RoomPost.parse(post)),
        post.createdAt,
      ]);
      return { post, created: true };
    });
  }
  updatePost(crew: string, id: string, change: (p: RoomPost) => RoomPost): RoomPost {
    return this.write(() => {
      const next = RoomPost.parse(change(this.getPost(crew, id)));
      this.db.run("UPDATE room_posts SET body=? WHERE id=?", [JSON.stringify(next), id]);
      return next;
    });
  }
  // The latest post time, to tell how long a finished crew has been quiet.
  lastPostAt(crew: string): string | null {
    return (
      this.db
        .query<{ at: string | null }, [string]>(
          "SELECT max(created_at) AS at FROM room_posts WHERE crew_id=?",
        )
        .get(crew)?.at ?? null
    );
  }
  remove(ids: string[]) {
    if (!ids.length) return;
    this.write(() => {
      for (const id of ids) {
        this.db.run("DELETE FROM room_posts WHERE crew_id=?", [id]);
        this.db.run("DELETE FROM crews WHERE id=?", [id]);
      }
    });
  }
}
