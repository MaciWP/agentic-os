import { z } from "zod";

const Id = z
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
// Panels (a checkout's git view, an env's output, a file, a recorded meeting) may sit in
// several Decks; a terminal sits in one at most.
export const isPanelId = (id: string) => /^(git|job|code|rec):/.test(id);
export const MAX_MEMBERS = 6;
export const SharedDeck = z.object({
  id: Id,
  name: DeckName,
  ids: z.array(Id).max(MAX_MEMBERS),
  // The work block the Deck sits in; none puts it in the trailing "No block" group.
  block: Id.optional(),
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

export function membership(decks: SharedDeck[]): SharedDeck[] {
  return decks.map(({ id, name, ids, block }) => ({ id, name, ids, ...(block && { block }) }));
}
