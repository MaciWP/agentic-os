import { z } from "zod";

export const Id = z
  .string()
  .min(1)
  .max(300)
  .refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s));
// State saved while a Deck was called a Mesa: the same shape under `mesas`.
export const legacyDecks = (saved: unknown) => {
  if (!saved || typeof saved !== "object" || Array.isArray(saved) || !("mesas" in saved))
    return saved;
  const { mesas, ...rest } = saved;
  return { decks: mesas, ...rest };
};

export const DeckName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
// Panels (a checkout's git view, an env's output, a file, a recorded meeting, a crew's room)
// may sit in several Decks; a terminal sits in one at most.
export const isPanelId = (id: string) => /^(git|job|code|rec|room):/.test(id);
export const MAX_MEMBERS = 6;
// A place on the Canvas, in its own units (a card is 248 wide). Whole numbers, so a drop on
// the same place is the same intent; never negative, as the Canvas starts at 0,0.
export const CANVAS_MAX = 100_000;
const Coord = z.number().int().min(0).max(CANVAS_MAX);
export const CanvasPoint = z.object({ x: Coord, y: Coord });
export type CanvasPoint = z.infer<typeof CanvasPoint>;
export const SharedDeck = z.object({
  id: Id,
  name: DeckName,
  ids: z.array(Id).max(MAX_MEMBERS),
  // The work block the Deck sits in; none puts it in the trailing "No block" group.
  block: Id.optional(),
  // Where the user put its frame on the Canvas, and its cards inside the frame (from the
  // frame's top left). None: the Canvas lays them out by itself.
  at: CanvasPoint.optional(),
  pos: z.record(Id, CanvasPoint).optional(),
});
export type SharedDeck = z.infer<typeof SharedDeck>;
// A work block groups Decks in the tab bar ("Work", "Personal"…). Its order is the bar's.
export const BLOCK_COLORS = ["slate", "blue", "green", "amber", "rose", "violet"] as const;
export const BlockColor = z.enum(BLOCK_COLORS);
export type BlockColor = z.infer<typeof BlockColor>;
export const MAX_BLOCKS = 20;
export const SharedBlock = z.object({ id: Id, name: DeckName, color: BlockColor });
export type SharedBlock = z.infer<typeof SharedBlock>;
export const SharedBlocks = z
  .array(SharedBlock)
  .max(MAX_BLOCKS)
  .refine((blocks) => new Set(blocks.map((b) => b.id)).size === blocks.length, "duplicate block");
export const SharedDecks = z
  .array(SharedDeck)
  .min(1)
  .max(100)
  .superRefine((decks, ctx) => {
    const names = new Set<string>();
    const terminals = new Set<string>();
    for (const m of decks) {
      if (names.has(m.id) || new Set(m.ids).size !== m.ids.length)
        ctx.addIssue({ code: "custom", message: "duplicate deck or tile" });
      names.add(m.id);
      for (const tile of Object.keys(m.pos ?? {}))
        if (!m.ids.includes(tile))
          ctx.addIssue({ code: "custom", message: "a place for a tile not in the deck" });
      for (const id of m.ids) {
        if (isPanelId(id)) continue;
        if (terminals.has(id))
          ctx.addIssue({ code: "custom", message: "terminal belongs to two decks" });
        terminals.add(id);
      }
    }
  });
export const WorkspaceSnapshot = z.object({
  revision: z.number().int().nonnegative(),
  decks: z.union([SharedDecks, z.array(SharedDeck).length(0)]),
  // Snapshots stored before blocks existed have none.
  blocks: SharedBlocks.default([]),
  // Each agent's hue, given once after its launch and kept across Decks (agent-tones.ts), and
  // when this server first kept them: every terminal open then was given its id's hash. Any
  // name loads, so a hue later taken out of the list never stops the workspace from reading.
  tones: z.record(Id, z.string().max(40)).optional(),
  tonesSince: z.iso.datetime().optional(),
});
export type WorkspaceSnapshot = z.infer<typeof WorkspaceSnapshot>;
// What the user asked for, about one tile or one Deck. The server applies it to its current
// state, so intents from two devices never refuse each other for a stale revision. No command
// sets a Deck's members wholesale: that would drop a tile another device just added.
export const WorkspaceIntent = z.discriminatedUnion("kind", [
  // Put a tile in a Deck; refused when the terminal already sits in another one.
  z.object({ kind: z.literal("add"), deck: Id, tile: Id }),
  z.object({ kind: z.literal("remove"), deck: Id, tile: Id }),
  // Take a terminal from wherever it is into this Deck.
  z.object({ kind: z.literal("move"), deck: Id, tile: Id }),
  // A new Deck, with the terminal dropped on it moved in.
  // A new Deck, with the terminal dropped on it moved in, in the block it was made from.
  z.object({
    kind: z.literal("create"),
    deck: Id,
    name: DeckName,
    tile: Id.optional(),
    block: Id.optional(),
  }),
  z.object({ kind: z.literal("close"), deck: Id }),
  z.object({ kind: z.literal("rename"), deck: Id, name: DeckName }),
  // Put a Deck in a block, or (null) in none.
  z.object({ kind: z.literal("assign"), deck: Id, block: Id.nullable() }),
  // A new block, with these Decks moved into it (the "Organize" proposal sends one per block).
  z.object({
    kind: z.literal("block-create"),
    block: Id,
    name: DeckName,
    color: BlockColor,
    decks: z.array(Id).max(100).optional(),
  }),
  z.object({
    kind: z.literal("block-update"),
    block: Id,
    name: DeckName.optional(),
    color: BlockColor.optional(),
  }),
  // A removed block's Decks stay, without a block.
  z.object({ kind: z.literal("block-remove"), block: Id }),
  z.object({ kind: z.literal("block-move"), block: Id, index: z.number().int().nonnegative() }),
  // A card put somewhere in its Deck's frame on the Canvas; a frame put somewhere on it; and
  // given back to the Canvas's own layout: one card, the frame alone, or (neither) the whole
  // Deck ("Arrange").
  z.object({ kind: z.literal("place"), deck: Id, tile: Id, ...CanvasPoint.shape }),
  z.object({ kind: z.literal("place-deck"), deck: Id, ...CanvasPoint.shape }),
  // Give an agent its hue, once: the server picks the next free one (nextTone) from the hues
  // its `peers`, the Deck's other agents, keep.
  z.object({
    kind: z.literal("tone"),
    tile: Id.refine((id) => !isPanelId(id)),
    peers: z.array(Id).max(60),
  }),
  z.object({
    kind: z.literal("unplace"),
    deck: Id,
    tile: Id.optional(),
    frame: z.literal(true).optional(),
  }),
]);
export type WorkspaceIntent = z.infer<typeof WorkspaceIntent>;
export const WorkspaceCommand = z.object({
  requestId: z.string().uuid(),
  // Checked for an import; an intent ignores it.
  expectedRevision: z.number().int().nonnegative().optional(),
  action: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("import"), decks: SharedDecks, blocks: SharedBlocks.default([]) }),
    z.object({ kind: z.literal("intent"), intent: WorkspaceIntent }),
  ]),
});
export type WorkspaceCommand = z.infer<typeof WorkspaceCommand>;

// A Deck's places for the tiles it still holds; none left is none.
export function placesIn(
  pos: Record<string, CanvasPoint> | undefined,
  ids: readonly string[],
): Record<string, CanvasPoint> | undefined {
  if (!pos) return undefined;
  const kept = Object.entries(pos).filter(([tile]) => ids.includes(tile));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

// What a Deck shares across devices: its members, its name, its block and its places (only
// for its members, as SharedDecks requires).
export function membership(decks: SharedDeck[]): SharedDeck[] {
  return decks.map(({ id, name, ids, block, at, pos }) => {
    const places = placesIn(pos, ids);
    return {
      id,
      name,
      ids,
      ...(block && { block }),
      ...(at && { at }),
      ...(places && { pos: places }),
    };
  });
}
