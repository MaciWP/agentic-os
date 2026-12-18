import type { Database } from "bun:sqlite";
import { z } from "zod";
import { hashTone, nextTone } from "../../../shared/agent-tones.ts";
import {
  Id,
  isPanelId,
  legacyDecks,
  MAX_BLOCKS,
  MAX_MEMBERS,
  type SharedBlock,
  SharedBlocks,
  type SharedDeck,
  SharedDecks,
  WorkspaceCommand,
  type WorkspaceIntent,
  WorkspaceSnapshot,
} from "../../../shared/workspace.ts";
import { log } from "../../log.ts";
import { contentVersion } from "../../recovery.ts";
import { keptSince } from "../../retention.ts";

// A command the workspace refused; `current` is the state after the refusal, which the client
// takes as its own and tells the user why.
export class WorkspaceConflict extends Error {
  constructor(
    code: string,
    readonly current?: WorkspaceSnapshot,
  ) {
    super(code);
  }
}
type Shared = { decks: SharedDeck[]; blocks: SharedBlock[] };
type Tones = Record<string, string>;
type ToneIntent = Extract<WorkspaceIntent, { kind: "tone" }>;
// A terminal the server has a row for; open = running or lost (server/deps.ts).
type TerminalRow = { id: string; open: boolean };
// ponytail: hues of closed agents are never pruned one by one, only the oldest past this many,
// those in no Deck and not open first (a closed agent resumed after its hue went is given a new
// one); prune by the terminals' change callback if a resumed agent's recolour is reported.
const MAX_TONES = 500;
function pruneTones(tones: Tones, live: ReadonlySet<string>): Tones {
  const keys = Object.keys(tones);
  if (keys.length <= MAX_TONES) return tones;
  const order = [...keys.filter((id) => !live.has(id)), ...keys.filter((id) => live.has(id))];
  const drop = new Set(order.slice(0, keys.length - MAX_TONES));
  return Object.fromEntries(
    keys.flatMap((id) => (drop.has(id) ? [] : [[id, tones[id] as string]])),
  );
}
// The hues after a "tone" intent: an agent that has one keeps it, so a retry or a second
// browser asking for the same agent changes nothing. `live` are the ids pruning keeps: those the
// Decks hold and the open terminals.
export function giveTone(
  tones: Tones | undefined,
  intent: ToneIntent,
  live: ReadonlySet<string>,
): Tones | undefined {
  if (tones?.[intent.tile]) return tones;
  const taken = intent.peers.flatMap((id) => tones?.[id] ?? []);
  return pruneTones({ ...tones, [intent.tile]: nextTone(taken) }, live);
}
// The Decks and blocks after one intent, from the current ones (a hue goes through giveTone).
// Repeating an intent changes nothing, so a retried request or one that crossed another
// always lands on the same state.
export function applyIntent(state: Shared, intent: Exclude<WorkspaceIntent, ToneIntent>): Shared {
  const next = state.decks.map((m) => ({
    ...m,
    ids: [...m.ids],
    ...(m.pos && { pos: { ...m.pos } }),
  }));
  let blocks = state.blocks.map((b) => ({ ...b }));
  const block = (id: string) => {
    const found = blocks.find((b) => b.id === id);
    if (!found) throw new WorkspaceConflict("block_missing");
    return found;
  };
  const done = () => ({ decks: next, blocks });
  if (intent.kind === "block-create") {
    if (!blocks.some((b) => b.id === intent.block)) {
      if (blocks.length >= MAX_BLOCKS) throw new WorkspaceConflict("blocks_full");
      blocks.push({ id: intent.block, name: intent.name, color: intent.color });
    }
    for (const m of next) if (intent.decks?.includes(m.id)) m.block = intent.block;
    return done();
  }
  if (intent.kind === "block-update") {
    const b = block(intent.block);
    if (intent.name) b.name = intent.name;
    if (intent.color) b.color = intent.color;
    return done();
  }
  if (intent.kind === "block-remove") {
    blocks = blocks.filter((b) => b.id !== intent.block);
    for (const m of next) if (m.block === intent.block) delete m.block;
    return done();
  }
  if (intent.kind === "block-move") {
    const moved = block(intent.block);
    const rest = blocks.filter((b) => b !== moved);
    rest.splice(Math.min(intent.index, rest.length), 0, moved);
    blocks = rest;
    return done();
  }
  const target = next.find((m) => m.id === intent.deck);
  const put = (m: SharedDeck, tile: string) => {
    if (m.ids.includes(tile)) return;
    if (m.ids.length >= MAX_MEMBERS) throw new WorkspaceConflict("deck_full");
    m.ids.push(tile);
  };
  // A tile that leaves a Deck leaves its place there too.
  const unplaceTile = (m: SharedDeck, tile: string) => {
    if (!m.pos?.[tile]) return;
    delete m.pos[tile];
    if (!Object.keys(m.pos).length) delete m.pos;
  };
  const moveIn = (m: SharedDeck, tile: string) => {
    if (!isPanelId(tile))
      for (const other of next)
        if (other !== m) {
          other.ids = other.ids.filter((x) => x !== tile);
          unplaceTile(other, tile);
        }
    put(m, tile);
  };
  switch (intent.kind) {
    case "add": {
      if (!target) throw new WorkspaceConflict("deck_missing");
      const owner = next.find((m) => m !== target && m.ids.includes(intent.tile));
      if (owner && !isPanelId(intent.tile)) throw new WorkspaceConflict("terminal_elsewhere");
      put(target, intent.tile);
      return done();
    }
    case "remove":
      if (target) {
        target.ids = target.ids.filter((x) => x !== intent.tile);
        unplaceTile(target, intent.tile);
      }
      return done();
    case "move":
      if (!target) throw new WorkspaceConflict("deck_missing");
      moveIn(target, intent.tile);
      return done();
    case "create": {
      // A block removed meanwhile only loses the grouping, never the new Deck.
      const into = intent.block && blocks.some((b) => b.id === intent.block) ? intent.block : null;
      const deck: SharedDeck = target ?? {
        id: intent.deck,
        name: intent.name,
        ids: [],
        ...(into && { block: into }),
      };
      if (!target) next.push(deck);
      if (intent.tile) moveIn(deck, intent.tile);
      return done();
    }
    case "close": {
      const rest = next.filter((m) => m !== target);
      // Like the browser's closeDeck: the last Deck closed leaves an empty "Deck 1".
      return { decks: rest.length ? rest : [{ id: "deck-1", name: "Deck 1", ids: [] }], blocks };
    }
    case "rename":
      if (!target) throw new WorkspaceConflict("deck_missing");
      target.name = intent.name;
      return done();
    case "assign":
      if (!target) throw new WorkspaceConflict("deck_missing");
      if (intent.block === null) delete target.block;
      else target.block = block(intent.block).id;
      return done();
    case "place":
      if (!target) throw new WorkspaceConflict("deck_missing");
      // Moved out meanwhile on another device: its place there no longer means anything.
      if (!target.ids.includes(intent.tile)) throw new WorkspaceConflict("tile_missing");
      target.pos = { ...target.pos, [intent.tile]: { x: intent.x, y: intent.y } };
      return done();
    case "place-deck":
      if (!target) throw new WorkspaceConflict("deck_missing");
      target.at = { x: intent.x, y: intent.y };
      return done();
    case "unplace":
      if (!target) return done();
      if (intent.tile) unplaceTile(target, intent.tile);
      if (intent.frame || !intent.tile) delete target.at;
      if (!intent.tile && !intent.frame) delete target.pos;
      return done();
  }
}

// The stored body: the bare Decks array from before blocks, or both.
const Body = z.union([
  z.array(z.unknown()).transform((decks) => ({ decks, blocks: [] })),
  z.object({
    decks: z.array(z.unknown()),
    blocks: z.array(z.unknown()),
    tones: z.unknown().optional(),
    tonesSince: z.unknown().optional(),
  }),
]);

export class WorkspaceStore {
  constructor(
    private db: Database,
    private changed: () => void = () => {},
    // Every terminal the server has a row for, and whether it is open (server/deps.ts). Without it the
    // store keeps no hues: a stamp with no seed would recolour every open agent for good.
    private terminals?: () => readonly TerminalRow[],
  ) {
    this.db
      .transaction(() => {
        const current = this.read();
        if (terminals && current.revision > 0 && !current.tonesSince)
          this.write({ ...current, revision: current.revision + 1, ...this.stamp(current) });
      })
      .immediate();
  }
  // The first start (or the first import) that keeps hues: every terminal with a row then keeps
  // its id's hash for good, so waking or restarting it later, which gives it a new `startedAt`,
  // never reads as a launch. A rollback to a server without hues drops both on its first write
  // (Body strips them); the next start stamps again, and agents launched meanwhile keep their
  // hash instead of the hue they were given.
  private stamp(current: WorkspaceSnapshot) {
    const rows = this.terminals?.() ?? [];
    const hashed = Object.fromEntries(rows.map((r) => [r.id, hashTone(r.id)]));
    const tones = pruneTones({ ...hashed, ...current.tones }, this.live(current, rows));
    return { ...(Object.keys(tones).length > 0 && { tones }), tonesSince: now() };
  }
  // The ids pruning keeps: those the Decks hold and the open terminals.
  private live(current: WorkspaceSnapshot, rows = this.terminals?.() ?? []) {
    const open = rows.flatMap((r) => (r.open ? [r.id] : []));
    return new Set([...current.decks.flatMap((d) => d.ids), ...open]);
  }
  // The hues' ids also come from SQLite rows, not only through zod: one that `Id` refuses is
  // dropped here, not thrown, since read() would refuse the whole body and a throw in the
  // constructor would keep 4317 from starting. Returns what it stored.
  private write(state: WorkspaceSnapshot): WorkspaceSnapshot {
    const { tones, ...rest } = state;
    const kept = Object.entries(tones ?? {}).filter(
      ([id]) => Id.safeParse(id).success && !isPanelId(id),
    );
    const stored = { ...rest, ...(kept.length > 0 && { tones: Object.fromEntries(kept) }) };
    const { revision, ...body } = stored;
    this.db.run(
      "INSERT INTO workspace_state VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,body=excluded.body",
      [revision, JSON.stringify(body)],
    );
    return stored;
  }
  read(): WorkspaceSnapshot {
    const row = this.db
      .query<{ revision: number; body: string }, []>(
        "SELECT revision,body FROM workspace_state WHERE id=1",
      )
      .get();
    return row
      ? WorkspaceSnapshot.parse({
          revision: row.revision,
          ...Body.parse(legacyDecks(JSON.parse(row.body))),
        })
      : { revision: 0, decks: [], blocks: [] };
  }
  apply(raw: z.input<typeof WorkspaceCommand>) {
    const command = WorkspaceCommand.parse(raw);
    const hash = contentVersion(JSON.stringify(command));
    let modified = false;
    const run = this.db.transaction(() => {
      const duplicate = this.db
        .query<{ fingerprint: string; result: string }, [string]>(
          "SELECT fingerprint,result FROM workspace_requests WHERE request_id=?",
        )
        .get(command.requestId);
      if (duplicate) {
        if (duplicate.fingerprint !== hash) throw new WorkspaceConflict("request_conflict");
        // The ledger keeps no hues (see below): a replay takes today's.
        const { tones, tonesSince } = this.read();
        return WorkspaceSnapshot.parse({
          ...JSON.parse(duplicate.result),
          ...(tones && { tones }),
          ...(tonesSince && { tonesSince }),
        });
      }
      const current = this.read();
      if (command.action.kind !== "intent" && current.revision !== command.expectedRevision)
        throw new WorkspaceConflict("workspace_changed");
      let state: Shared = { decks: current.decks, blocks: current.blocks };
      let tones = current.tones;
      if (command.action.kind === "intent") {
        // Before the first import there is nothing to act on.
        if (current.revision === 0) throw new WorkspaceConflict("workspace_empty");
        const intent = command.action.intent;
        if (intent.kind !== "tone") state = applyIntent(state, intent);
        else if (current.tonesSince) tones = giveTone(tones, intent, this.live(current));
      } else {
        if (current.revision !== 0) throw new WorkspaceConflict("already_initialized");
        state = { decks: command.action.decks, blocks: command.action.blocks };
      }
      const decks = SharedDecks.safeParse(state.decks);
      const blocks = SharedBlocks.safeParse(state.blocks);
      if (!decks.success || !blocks.success) throw new WorkspaceConflict("membership_conflict");
      const known = new Set(blocks.data.map((b) => b.id));
      if (decks.data.some((m) => m.block && !known.has(m.block)))
        throw new WorkspaceConflict("block_missing");
      // An intent that changes nothing keeps the revision; an import always moves it.
      const same =
        command.action.kind === "intent" &&
        JSON.stringify(decks.data) === JSON.stringify(current.decks) &&
        JSON.stringify(blocks.data) === JSON.stringify(current.blocks) &&
        tones === current.tones;
      const result: WorkspaceSnapshot = same
        ? current
        : this.write({
            revision: current.revision + 1,
            decks: decks.data,
            blocks: blocks.data,
            ...(current.tonesSince
              ? { ...(tones && { tones }), tonesSince: current.tonesSince }
              : this.terminals && this.stamp({ ...current, tones })),
          });
      // ponytail: each row keeps the whole result but its hues (up to 500, about 24 KB), about
      // 3 KB with 60 cards, so a week of 500 Canvas drops a day is about 11 MB; keep only the
      // revision and re-read once it weighs.
      this.db.run("DELETE FROM workspace_requests WHERE created_at < ?", [keptSince()]);
      this.db.run(
        "INSERT INTO workspace_requests (request_id,fingerprint,result,created_at) VALUES (?,?,?,?)",
        [
          command.requestId,
          hash,
          JSON.stringify({ ...result, tones: undefined }),
          new Date().toISOString(),
        ],
      );
      modified = !same;
      return result;
    });
    let result: WorkspaceSnapshot;
    try {
      result = run.immediate();
    } catch (err) {
      // Read after the rollback: the state the refused command met.
      if (err instanceof WorkspaceConflict) throw new WorkspaceConflict(err.message, this.read());
      throw err;
    }
    if (modified) {
      try {
        this.changed();
      } catch (error) {
        log("workspace").error("notification failed", { err: error });
      }
    }
    return result;
  }
}

const now = () => new Date().toISOString();
