import { useSyncExternalStore } from "react";
import { z } from "zod";
import { roomTile } from "../../../shared/crews.ts";
import {
  CanvasPoint,
  legacyDecks,
  placesIn,
  type SharedBlock,
  SharedBlocks,
} from "../../../shared/workspace.ts";
import { storageKey } from "../../storage.ts";
import { createStore } from "../../store.ts";
import { roomCrewOf } from "../crews/selection.ts";
import {
  addTile,
  type GridSearch,
  gridIds,
  isPanel,
  type Layout,
  MAX_TILES,
  readLayout,
  reconcile,
} from "./grid-state.ts";
import type { TerminalInfo } from "./queries.ts";

export type DeckState = {
  id: string;
  name: string;
  ids: string[];
  layout: Layout | null;
  max?: string;
  node?: string;
  mobileId?: string;
  // Its work block (shared, like the name); none puts it in "No block".
  block?: string;
  // Where the user put its frame and its cards on the Canvas (shared).
  at?: CanvasPoint;
  pos?: Record<string, CanvasPoint>;
};
export type Workspace = {
  version: 1;
  activeId: string;
  decks: DeckState[];
  // The work blocks, in the bar's order; shared across devices.
  blocks?: SharedBlock[];
};
const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const deckSchema = z.object({
  id: z.string().min(1),
  name: nameSchema,
  ids: z.array(z.string().min(1)).max(MAX_TILES),
  layout: z.unknown().transform(readLayout),
  max: z.string().min(1).optional(),
  node: z.string().min(1).optional(),
  mobileId: z.string().min(1).optional(),
  block: z.string().min(1).optional(),
  // A place this browser cannot read is dropped, never the Deck: the server's comes back.
  at: CanvasPoint.optional().catch(undefined),
  pos: z.record(z.string().min(1), CanvasPoint).optional().catch(undefined),
});
const schema = z
  .object({
    version: z.literal(1),
    activeId: z.string(),
    decks: z.array(deckSchema).min(1),
    blocks: SharedBlocks.optional(),
  })
  .refine((s) => new Set(s.decks.map((m) => m.id)).size === s.decks.length);
const empty = (id = "deck-1", name = "Deck 1"): DeckState => ({ id, name, ids: [], layout: null });
const initial = (): Workspace => ({ version: 1, activeId: "deck-1", decks: [empty()] });
export const activeDeck = (s: Workspace, id = s.activeId): DeckState =>
  s.decks.find((m) => m.id === id) ??
  s.decks.find((m) => m.id === s.activeId) ??
  s.decks[0] ??
  empty();
export const ownerOf = (s: Workspace, id: string) =>
  isPanel(id) ? undefined : s.decks.find((m) => m.ids.includes(id));

// All membership changes use the same reconciliation as a tile added/removed in the grid.
export function updateDeck(
  s: Workspace,
  id: string,
  patch: Partial<Omit<DeckState, "id">>,
): Workspace {
  return {
    ...s,
    decks: s.decks.map((m) => {
      if (m.id !== id)
        return m.max && !isPanel(m.max) && patch.ids?.includes(m.max)
          ? { ...m, max: undefined }
          : m;
      const ids = patch.ids
        ? gridIds(patch.ids.join(",")).filter((t) => !ownerOf(s, t) || ownerOf(s, t)?.id === id)
        : m.ids;
      return {
        ...m,
        ...patch,
        ids,
        // A tile that left keeps no place here.
        ...(patch.ids && { pos: placesIn(patch.pos ?? m.pos, ids) }),
        layout:
          patch.layout !== undefined
            ? patch.layout
            : patch.ids
              ? reconcile(m.layout, ids, { w: 960, h: 600 })
              : m.layout,
      };
    }),
  };
}
// The first "Deck N" no other Deck uses.
function freeName(s: Workspace, except?: string) {
  let n = 1;
  while (s.decks.some((m) => m.id !== except && splitName(m.name).base === `Deck ${n}`)) n++;
  return `Deck ${n}`;
}
// A new Deck goes in the block of the Deck it was made from.
export function createDeck(s: Workspace, id: string, block = activeDeck(s).block): Workspace {
  if (s.decks.some((m) => m.id === id)) return s;
  const deck = { ...empty(id, freeName(s)), ...(block && { block }) };
  return { ...s, activeId: id, decks: [...s.decks, deck] };
}

// The Canvas places, as the server applies them (store.ts `applyIntent`), shown before it answers.
export const placeTile = (s: Workspace, deck: string, tile: string, at: CanvasPoint): Workspace =>
  updateDeck(s, deck, { pos: { ...s.decks.find((m) => m.id === deck)?.pos, [tile]: at } });
export const placeDeck = (s: Workspace, deck: string, at: CanvasPoint): Workspace =>
  updateDeck(s, deck, { at });
export function unplaceDeck(
  s: Workspace,
  deck: string,
  only: { tile?: string; frame?: true } = {},
): Workspace {
  const m = s.decks.find((d) => d.id === deck);
  if (!m) return s;
  const pos = only.tile ? withoutPlace(m.pos, only.tile) : only.frame ? m.pos : undefined;
  return updateDeck(s, deck, { pos, at: only.tile && !only.frame ? m.at : undefined });
}
// A Deck's places without one tile's; none left is none.
function withoutPlace(pos: DeckState["pos"], tile: string) {
  if (!pos?.[tile]) return pos;
  const { [tile]: _, ...rest } = pos;
  return Object.keys(rest).length ? rest : undefined;
}

// The tabs' order is this browser's, like the tiles' layout: the shared workspace keeps
// membership and names only, so moving a tab sends nothing to the server.
export function reorderDeck(s: Workspace, id: string, index: number): Workspace {
  const from = s.decks.findIndex((m) => m.id === id);
  const moved = s.decks[from];
  if (!moved) return s;
  const rest = s.decks.filter((m) => m.id !== id);
  const to = Math.max(0, Math.min(index, rest.length));
  if (to === from) return s;
  return { ...s, decks: [...rest.slice(0, to), moved, ...rest.slice(to)] };
}

// A Deck's emoji rides at the start of its name ("🐛 Bugs"), so it crosses devices with the
// name and the shared workspace needs no new field. A name still "Deck N" was never chosen by
// the user: the tab shows what its terminals work on instead (autoName).
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const firstGrapheme = (value: string) =>
  segmenter.segment(value)[Symbol.iterator]().next().value?.segment ?? "";
export const isEmoji = (value: string) =>
  value !== "" && firstGrapheme(value) === value && /\p{Extended_Pictographic}/u.test(value);
export function splitName(name: string): { icon: string | null; base: string } {
  const icon = firstGrapheme(name);
  return isEmoji(icon) && name.startsWith(`${icon} `)
    ? { icon, base: name.slice(icon.length + 1) }
    : { icon: null, base: name };
}
// "Mesa N" is the name Decks had before they were called Decks.
export const isAutoName = (name: string) => /^(Deck|Mesa) \d+$/.test(splitName(name).base);

// An empty name gives the Deck back its "Deck N", so the tab follows its terminals again.
export function renameDeck(
  s: Workspace,
  id: string,
  value: string,
  icon?: string | null,
): Workspace {
  const m = s.decks.find((x) => x.id === id);
  if (!m) return s;
  const current = splitName(m.name);
  const base = value.trim() || (isAutoName(m.name) ? current.base : freeName(s, id));
  const mark = icon === undefined ? current.icon : icon;
  if (mark && !isEmoji(mark)) return s;
  const name = nameSchema.safeParse(mark ? `${mark} ${base}` : base);
  return name.success ? updateDeck(s, id, { name: name.data }) : s;
}

// Every terminal a Deck holds: its tiles, and for a crew's Deck (same id as the crew) its
// members, which have no tile because the room lists them.
export function deckTerminals(
  deck: Pick<DeckState, "id" | "ids">,
  crews: readonly { id: string; terminals?: string[] }[] | undefined,
): string[] {
  const members = crews?.find((c) => c.id === deck.id)?.terminals ?? [];
  const extra = members.filter((id) => !deck.ids.includes(id));
  return extra.length ? [...deck.ids, ...extra] : deck.ids;
}

// What a Deck's terminals work on: their tickets (a terminal's `ticket` is already the one its
// objective names, else its launch ticket) and the first free-text goal.
export function deckTopic(deck: Pick<DeckState, "ids">, terminals: TerminalInfo[]) {
  const own = deck.ids.flatMap((id) => terminals.filter((t) => t.id === id));
  const tickets = [...new Set(own.flatMap((t) => (t.ticket ? [t.ticket] : [])))];
  const goal = own.flatMap((t) => (t.objective?.kind === "goal" ? [t.objective.title] : []))[0];
  return { own, tickets, goal: goal ?? null };
}
// Ticket keys named in a branch or a folder ("feature/PROJ-1160-x", "worktrees/proj-1160-pr2"), any
// case, kept only for a project the user has tickets in (`prefixes`, upper case), so a word like
// "utf-8" never reads as a ticket.
export function ticketsIn(texts: (string | null | undefined)[], prefixes: ReadonlySet<string>) {
  const keys = texts.flatMap((text) =>
    [
      ...(text ?? "").matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9_]+)-(\d+)(?![A-Za-z0-9])/g),
    ].flatMap(([, project = "", n]) =>
      prefixes.has(project.toUpperCase()) ? [`${project.toUpperCase()}-${n}`] : [],
    ),
  );
  return [...new Set(keys)];
}

// A Deck's tickets as one badge: the first, and how many more.
export const ticketBadge = (tickets: string[]) =>
  tickets[0] ? (tickets.length > 1 ? `${tickets[0]} +${tickets.length - 1}` : tickets[0]) : null;

// What a Deck still called "Deck N" shows: its tickets, else its goal, else a name the user gave
// one of its terminals, else the title an agent keeps. null keeps the stored name (no such
// context, or a chosen name).
export function autoName(deck: Pick<DeckState, "name" | "ids">, terminals: TerminalInfo[]) {
  if (!isAutoName(deck.name)) return null;
  const { own, tickets, goal } = deckTopic(deck, terminals);
  return (
    ticketBadge(tickets) ??
    goal ??
    own.find((t) => t.name)?.name ??
    own.find((t) => t.agent?.title)?.agent?.title ??
    null
  );
}
// A Deck as every list names it: its emoji, then its auto name or the one the user chose.
export function deckTitle(deck: Pick<DeckState, "name" | "ids">, terminals: TerminalInfo[]) {
  const { icon, base } = splitName(deck.name);
  const label = autoName(deck, terminals) ?? base;
  return icon ? `${icon} ${label}` : label;
}
export function closeDeck(s: Workspace, id: string): Workspace {
  const index = s.decks.findIndex((m) => m.id === id);
  if (index < 0) return s;
  const decks = s.decks.filter((m) => m.id !== id);
  if (!decks.length) return initial();
  return {
    ...s,
    decks,
    activeId: s.activeId === id ? (decks[Math.max(0, index - 1)] ?? empty()).id : s.activeId,
  };
}
export function moveTerminal(s: Workspace, terminal: string, target: string): Workspace {
  const to = s.decks.find((m) => m.id === target);
  if (!to || isPanel(terminal) || to.ids.length >= MAX_TILES) return s;
  const cleared = {
    ...s,
    decks: s.decks.map((m) => {
      const ids = m.ids.filter((id) => id !== terminal);
      return {
        ...m,
        ids,
        // Its place in the Deck it leaves goes with it (as on the server).
        pos: m.id === target ? m.pos : withoutPlace(m.pos, terminal),
        max: m.max === terminal ? undefined : m.max,
        layout:
          ids.length === m.ids.length ? m.layout : reconcile(m.layout, ids, { w: 960, h: 600 }),
      };
    }),
  };
  return {
    ...updateDeck(cleared, target, {
      ids: [...to.ids.filter((id) => id !== terminal), terminal],
      max: undefined,
    }),
    activeId: target,
  };
}
export function openInDeck(s: Workspace, tile: string, origin = s.activeId): Workspace {
  const crew = roomCrewOf(tile);
  const own = crew ? s.decks.find((d) => d.id === crew) : undefined;
  // A tile in some Deck opens as any tile does (a crew from before members had none keeps its
  // member tiles). One in none: the crew's Deck, its room put back first if it was closed, since
  // the room is the only way to the members.
  if (own && !ownerOf(s, tile)) {
    // A crew's Deck has the crew's id.
    const room = roomTile(own.id);
    // Its room goes back first; a full Deck gives up its last tile for it (deckSchema caps it).
    const back = own.ids.includes(room)
      ? s
      : updateDeck(s, own.id, { ids: [room, ...own.ids].slice(0, MAX_TILES) });
    return { ...back, activeId: own.id };
  }
  const m = ownerOf(s, tile) ?? activeDeck(s, origin);
  const ids = addTile(m.ids, tile);
  return {
    ...updateDeck(s, m.id, {
      ids,
      max: m.max || !ids.includes(tile) ? tile : undefined,
      mobileId: tile,
    }),
    activeId: m.id,
  };
}

// URL imports never move a terminal implicitly. New links carry an intent (`t`), which
// resolves to its owner at navigation time, rather than a stale copy of the tile set.
export function resolveDeckSearch(s: Workspace, search: GridSearch) {
  const m = activeDeck(s, search.deck);
  let next = { ...s, activeId: m.id };
  const omitted: string[] = [];
  if (search.ids !== undefined && !search.deck) {
    const ids = gridIds(search.ids).filter((id) => {
      const owner = ownerOf(s, id);
      if (!owner || owner.id === m.id) return true;
      omitted.push(owner.name);
      return false;
    });
    next = updateDeck(next, m.id, { ids, max: undefined });
  }
  if (search.max !== undefined) {
    const owner = ownerOf(next, search.max);
    if (!owner || owner.id === m.id) next = updateDeck(next, m.id, { max: search.max });
  }
  if (search.t) next = openInDeck(next, search.t, m.id);
  if (search.node) next = updateDeck(next, next.activeId, { node: search.node });
  return { workspace: next, omitted: [...new Set(omitted)] };
}

// This browser's Decks: the view of each (layout, maximised tile, phone tile) and, until the
// server answers, its membership.
const saved = storageKey("aos.mesas", { schema: z.unknown(), fallback: null, codec: "json" });
// The single grid before Decks, imported once into the first one.
const legacyGrid = storageKey("aos.grid", { schema: z.string(), fallback: "" });
const legacyLayout = storageKey("aos.grid.layout", {
  schema: z.unknown(),
  fallback: null,
  codec: "json",
});
// The tab's active Deck, so a reload stays on it while another tab uses another.
const activeTab = storageKey("aos.mesa.active", {
  schema: z.string(),
  fallback: "",
  area: "session",
});

function load(): Workspace {
  const parsed = schema.safeParse(legacyDecks(saved.get()));
  if (parsed.success) {
    const used = new Set<string>();
    const decks = parsed.data.decks.map((m) => ({
      ...m,
      ids: gridIds(m.ids.join(",")).filter((id) => {
        if (isPanel(id)) return true;
        if (used.has(id)) return false;
        used.add(id);
        return true;
      }),
    }));
    const s: Workspace = { ...parsed.data, decks };
    return {
      ...s,
      activeId: activeDeck(s).id,
      decks: decks.map((m) => ({
        ...m,
        max: m.max && ownerOf(s, m.max) && ownerOf(s, m.max)?.id !== m.id ? undefined : m.max,
      })),
    };
  }
  const s = initial();
  activeDeck(s).ids = gridIds(legacyGrid.get());
  activeDeck(s).layout = readLayout(legacyLayout.get());
  return s;
}

// The Decks read from this browser's storage; `saved` is false when a write was not kept.
export function createDeckStore() {
  const state = createStore({ workspace: load(), saved: true });
  return {
    getSnapshot: state.get,
    subscribe: state.subscribe,
    update(change: (s: Workspace) => Workspace) {
      const before = state.get();
      const workspace = change(before.workspace);
      const kept = saved.set(workspace);
      if (JSON.stringify(before.workspace) !== JSON.stringify(workspace) || kept !== before.saved)
        state.set({ workspace, saved: kept });
      return workspace;
    },
    reload: () => state.set({ workspace: load(), saved: true }),
  };
}

const store = createDeckStore();
const restored = activeTab.get();
if (restored)
  store.update((s) => (s.decks.some((m) => m.id === restored) ? { ...s, activeId: restored } : s));
export const readDecks = () => store.getSnapshot().workspace;
// Resolves true once this browser's Decks have that one (a Deck the server made, as a crew's),
// or false after `ms`: opening it before then falls back to the open Deck.
export function whenDeck(id: string, ms = 10_000, decks = store): Promise<boolean> {
  const has = () => decks.getSnapshot().workspace.decks.some((m) => m.id === id);
  if (has()) return Promise.resolve(true);
  return new Promise((done) => {
    const stop = decks.subscribe(() => {
      if (!has()) return;
      clearTimeout(late);
      stop();
      done(true);
    });
    const late = setTimeout(() => {
      stop();
      done(false);
    }, ms);
  });
}
// Which Decks exist, their names, the set of tiles in each and their Canvas places change only
// through an intent the server decides (sendIntent, workspace-sync.tsx). A view change (layout,
// maximise, tab order, active Deck) that touches them keeps them as they were.
export function keepMembership(before: Workspace, after: Workspace): Workspace {
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const at = (id: string) => {
    const i = after.decks.findIndex((m) => m.id === id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const decks = before.decks
    .map((was) => {
      const now = after.decks.find((m) => m.id === was.id);
      return now
        ? {
            ...now,
            name: was.name,
            block: was.block,
            at: was.at,
            pos: was.pos,
            ids: same(now.ids, was.ids) ? now.ids : was.ids,
          }
        : was;
    })
    .sort((a, b) => at(a.id) - at(b.id));
  return {
    ...after,
    decks,
    blocks: before.blocks,
    activeId: decks.some((m) => m.id === after.activeId) ? after.activeId : before.activeId,
  };
}
const write = (change: (s: Workspace) => Workspace) =>
  store.update((before) => {
    const next = change(before);
    activeTab.set(next.activeId);
    return next;
  });
// A change to this browser's view of its Decks.
export const changeDecks = (change: (s: Workspace) => Workspace) =>
  write((before) => keepMembership(before, change(before)));
// Membership too: only the sync calls it, for an intent shown before its answer and for the
// server's Decks.
export const writeMembership = write;
export const useDecks = () =>
  useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
export function deckSearch(at: { t?: string; node?: string; deck?: string } = {}): GridSearch {
  const s = readDecks();
  const m = (at.t && ownerOf(s, at.t)) || activeDeck(s, at.deck);
  return { deck: m.id, ...(at.t && { t: at.t }), ...(at.node && { node: at.node }) };
}
