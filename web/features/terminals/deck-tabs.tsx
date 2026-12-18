import {
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isOpen } from "../../../shared/host-contract.ts";
import { t as tr } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { errorText, InlineError } from "../../ui.tsx";
import { NewCrewDialog } from "../crews/new-crew-dialog.tsx";
import { useCrews } from "../crews/queries.ts";
import { useDeckCommands } from "../palette/palette.tsx";
import { agentTone, useAgentTones, useGiveAgentTones } from "./agent-tone.ts";
import { type BlockEditing, BlockEditor, OrganizeBlocks } from "./block-bar.tsx";
import {
  assignDeck,
  blocksOf,
  byBlock,
  type DeckStand,
  deckStand,
  groupByState,
  type Proposal,
  railView,
  seedBlocks,
  suggestBlock,
} from "./deck-blocks.ts";
import { DeckRename, type Editing } from "./deck-rename.tsx";
import {
  DeckMeta,
  DeckStatus,
  type DeckSummary,
  deckAge,
  PlanBar,
  planText,
  useDeckSummaries,
} from "./deck-view.tsx";
import {
  activeDeck,
  changeDecks,
  closeDeck,
  createDeck,
  type DeckState,
  isAutoName,
  moveTerminal,
  readDecks,
  reorderDeck,
  splitName,
  type Workspace,
} from "./decks.ts";
import { isPanel, MAX_TILES, TILE_MIME, tiles } from "./grid-state.ts";
import { AgentDot } from "./harness.tsx";
import { useNarrow } from "./mobile.tsx";
import {
  countKinds,
  PhaseIcon,
  phaseOf,
  rowText,
  standingLabel,
  standingOf,
  standingRank,
  waitColor,
  waitWords,
} from "./panel.tsx";
import { kindLabel, useTerminalAction } from "./queries.ts";
import { sendIntent } from "./workspace-sync.tsx";

// A Deck dragged to reorder the list; a tile's header carries TILE_MIME instead.
const DECK_MIME = "application/x-aos-deck";
// A terminal of no Deck, dragged from "Outside the decks": it carries TILE_MIME too, and may
// go into the open Deck, which a tile already in it may not.
const LOOSE_MIME = "application/x-aos-loose";
const PANEL_REFUSED = tr(
  "Only terminals can be moved: Git and an environment's output open in each deck.",
);
// A card's frame: quiet at rest, the accent when open, its wait's colour (`--kc`) while it
// waits on the user. The dark variants repeat the light ones over the Tabs defaults.
// Cards with a hairline frame on glass (direction A, 12-13, replacing the flat Factory rows).
export const CARD_REST = "border-white/[0.06] bg-[rgb(255_255_255/0.02)]";
// While its lead works: a light tint and a hairline of the block's colour all round (round 9,
// 12-14: a bar at its start thinned out at the rounded corners and read as cut).
const CARD_WORKS =
  "data-[working]:border-[color-mix(in_oklab,var(--blk,var(--accent))_35%,transparent)] data-[working]:bg-[color-mix(in_oklab,var(--blk,var(--accent))_7%,transparent)]";
// The open card takes its block's colour on smoked glass with a subtle top specular rim (M1,
// 12-18: same compact height as rail=hoy, harmonised with `atmo=textura`).
export const CARD_OPEN =
  "data-active:border-[color-mix(in_oklab,var(--blk,var(--accent))_52%,transparent)] data-active:bg-[color-mix(in_oklab,var(--blk,var(--accent))_16%,rgb(16_20_28/0.78))] data-active:shadow-[inset_0_1px_0_rgb(255_255_255/0.09)] dark:data-active:border-[color-mix(in_oklab,var(--blk,var(--accent))_52%,transparent)] dark:data-active:bg-[color-mix(in_oklab,var(--blk,var(--accent))_16%,rgb(16_20_28/0.78))] dark:data-active:shadow-[inset_0_1px_0_rgb(255_255_255/0.09)]";
// A card that waits glows (round 9, 12-14, his pick "C · Halo" from the canvas): the resting
// card's fill, a hairline of its wait's colour all round and a soft light of it outside, no bar
// and no fill that shouts. A finished turn glows less than a question. The frame is said again
// after CARD_OPEN, whose block colour would take it on the open or focused card.
export const CARD_WAITS =
  "border-[color-mix(in_oklab,var(--kc)_30%,transparent)] bg-[rgb(255_255_255/0.03)] shadow-[0_0_22px_color-mix(in_oklab,var(--kc)_12%,transparent)] data-[wait=turn]:shadow-[0_0_16px_color-mix(in_oklab,var(--kc)_7%,transparent)]";
// Two attributes, so it outranks CARD_OPEN's border whatever order Tailwind writes them in.
export const CARD_WAITS_BAR =
  "data-[wait]:data-active:border-[color-mix(in_oklab,var(--kc)_45%,transparent)] dark:data-[wait]:data-active:border-[color-mix(in_oklab,var(--kc)_45%,transparent)] data-[wait]:focus-visible:border-[color-mix(in_oklab,var(--kc)_45%,transparent)]";

type Notice = { ok: boolean; text: string };
// The rail's open "N done" rows. DeckTabs remounts on every Deck switch (grid.tsx keys the Deck
// page), so GridPage holds them; nothing keeps them across a reload.
export type RailFolds = {
  unfolded: ReadonlySet<string>;
  toggleFold: (group: string) => void;
};
export function useRailFolds(): RailFolds {
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFold = (group: string) =>
    setUnfolded((was) => {
      const next = new Set(was);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  return { unfolded, toggleFold };
}

// A Deck whose last panel just left (moved, or "Remove") offers to close itself. Only a
// change seen while the shared Decks are ready counts: never a load, a new Deck, or the only
// Deck. It lives above the Deck page, which remounts whenever the active Deck changes.
export function useEmptiedDeck(workspace: Workspace, ready: boolean) {
  const [emptied, setEmptied] = useState<string | null>(null);
  const sizes = useRef<Map<string, number> | null>(null);
  useEffect(() => {
    const before = ready ? sizes.current : null;
    sizes.current = ready ? new Map(workspace.decks.map((x) => [x.id, x.ids.length])) : null;
    if (!before || workspace.decks.length < 2) return;
    const gone = workspace.decks.find((x) => !x.ids.length && (before.get(x.id) ?? 0) > 0);
    if (gone) setEmptied(gone.id);
  }, [workspace, ready]);
  const still = workspace.decks.some((x) => x.id === emptied && !x.ids.length);
  return [still ? emptied : null, setEmptied] as const;
}

// The Decks as cards grouped by where they stand (what waits on the user, what runs, what is
// done), for the rail; and the open Deck's tiles. One Tabs root holds both, so `rail` places
// the cards and the tiles go under `children`. A Deck's block is the rail group it sits in; what
// to do with a Deck is in its card's menu ("⋯" or a right click).
export function DeckTabs({
  workspace,
  selected,
  onSelect,
  onNotice,
  emptied,
  onEmptied,
  listShown,
  onOpenTerminal,
  bar,
  rail,
  folds,
  children,
}: {
  workspace: Workspace;
  selected: string;
  onSelect: (id: string) => void;
  onNotice: (notice: Notice) => void;
  emptied: string | null;
  onEmptied: (id: string | null) => void;
  // The cards are in sight; otherwise a select picks the Deck.
  listShown: boolean;
  // A terminal in no Deck, opened in this one.
  onOpenTerminal: (id: string) => void;
  bar: ReactNode;
  // `count`: the Decks; `waits`: how many of them wait on the user; `add`: the "+" that makes a
  // Deck, a block or a crew, for the rail's head.
  rail: (decks: { body: ReactNode; count: number; waits: number; add: ReactNode }) => ReactNode;
  folds: RailFolds;
  children: ReactNode;
}) {
  const narrow = useNarrow();
  const { views, terminals, waiting, projects } = useDeckSummaries(workspace);
  // A new agent of a Deck takes its hue here, the first time a browser shows it (agent-tone.ts).
  const tones = useAgentTones();
  useGiveAgentTones(useCrews().data, terminals);
  const m = activeDeck(workspace, selected);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // A tile held over the list's free room or "+": dropped, it goes to a new Deck.
  const [overNew, setOverNew] = useState(false);
  // Where a dragged Deck would land: before or after this one.
  const [place, setPlace] = useState<{ id: string; after: boolean } | null>(null);
  // Each card's place and stand while the pointer is over the list, so nothing moves under it.
  const [hold, setHold] = useState<Map<string, { rank: number; stand: DeckStand | null }> | null>(
    null,
  );
  const { unfolded, toggleFold } = folds;
  // The Deck whose menu is open ("⋯" or a right click); "" for the open Deck's, by the select.
  const [menuFor, setMenuFor] = useState<string | null>(null);
  // An item that opens a popover keeps the focus from going back to "⋯" or "+", which would
  // close it.
  const opening = useRef(false);
  const plus = useRef<HTMLButtonElement>(null);
  // A dialog from the "+" opens once its menu has closed and given the focus back: opened from
  // the item, the closing menu kept the focus out of it and took its first Esc.
  const afterMenu = useRef<(() => void) | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLSpanElement>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const blockAnchor = useRef<HTMLElement | null>(null);
  const [blockEditing, setBlockEditing] = useState<BlockEditing | null>(null);
  const [proposal, setProposal] = useState<Proposal[] | null>(null);
  // The Deck whose close asks first.
  const [closing, setClosing] = useState<string | null>(null);
  // "New crew": its own Deck with a room and the agents (web/features/crews).
  const [crewOpen, setCrewOpen] = useState(false);
  // A Deck's card, or the select's tools while the cards are out of sight.
  const cardOf = (id: string) =>
    list.current?.querySelector<HTMLElement>(`[data-deck="${CSS.escape(id)}"]`) ?? tools.current;
  // Resolved when shown: the list is a new element after the page remounts.
  const emptiedAt = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          (
            list.current?.querySelector(`[data-deck="${CSS.escape(emptied ?? "")}"]`) ??
            tools.current
          )?.getBoundingClientRect() ?? new DOMRect(),
      },
    }),
    [emptied],
  );
  const emptiedView = workspace.decks.find((x) => x.id === emptied);
  const closingAt = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          (
            list.current?.querySelector(`[data-deck="${CSS.escape(closing ?? "")}"]`) ??
            tools.current
          )?.getBoundingClientRect() ?? new DOMRect(),
      },
    }),
    [closing],
  );

  useEffect(() => {
    // Focused for the keyboard, without the ring a key press would earn: on load it read as a
    // second outline around the open card.
    list.current?.querySelector<HTMLElement>('[data-state="active"]')?.focus({
      preventScroll: true,
      focusVisible: false,
    } as FocusOptions);
  }, []);

  const closingView = views.find((v) => v.deck.id === closing);
  const blocks = blocksOf(workspace);
  const blockOf = (deck: DeckState) => blocks.find((b) => b.id === deck.block) ?? null;
  // Where each Deck stands (`deckStand`), from every terminal of it, for the fold. A
  // loud wait shows at once, even under the pointer: such a card never folds.
  const liveStand = (v: DeckSummary) =>
    deckStand(
      !!v.loud,
      v.ids.flatMap((id) => {
        const t = terminals.find((x) => x.id === id);
        return t ? [standingRank(standingOf(t, waiting))] : [];
      }),
      !!v.lead && !v.unknown,
    );
  const live = new Map(views.map((v) => [v.deck.id, liveStand(v)]));
  const standOf = (v: DeckSummary) => {
    const now = live.get(v.deck.id) ?? null;
    const held = hold?.get(v.deck.id);
    return now === "asks" || !held ? now : held.stand;
  };
  // The cards go by block (`byBlock`, as Mosaic), and inside a block the most pressing first, in
  // the state groups' order: the block names what a Deck is, its card's pill and fill what it needs.
  // Done cards then fold (`railView`); the open Deck always shows.
  const states = groupByState(views, (v) => hold?.get(v.deck.id)?.rank ?? v.rank);
  const groups = railView(
    byBlock(
      states.flatMap((g) => g.items),
      workspace,
    ).map((b) => ({ key: b.key || "none", name: b.name, color: b.color, items: b.items })),
    standOf,
    m.id,
  );
  // Each list of cards in sight, the unfolded done cards apart: ↑↓ skip what is hidden.
  const lists = groups.flatMap((g) => [
    { key: g.key, items: g.shown },
    { key: `${g.key}:done`, items: unfolded.has(g.key) ? g.folded : [] },
  ]);
  const groupOf = new Map(lists.flatMap((l) => l.items.map((v) => [v.deck.id, l.key])));
  const ordered = lists.flatMap((l) => l.items);
  // Why the waiting Decks' terminals wait, one word per terminal: the words count terminals, as
  // Home and Agents do, so "2 questions" means the same two agents on every page.
  const waitKindsIn = (items: typeof views) =>
    items
      .flatMap((v) => v.ids)
      .flatMap((id) => {
        const t = terminals.find((x) => x.id === id);
        const s = t && standingOf(t, waiting);
        return s?.group === "waits" && !s.seen ? [s.kind] : [];
      });
  const loudDecks = views.filter((v) => v.loud).length;
  const inDecks = new Set(views.flatMap((v) => v.ids));
  // Terminals no Deck shows: never out of sight. The ended ones wait here to be closed.
  const loose = terminals.filter((t) => !inDecks.has(t.id));
  const ended = loose.filter((t) => !isOpen(t.state));
  const action = useTerminalAction();
  const closeEnded = (ids: string[]) => {
    for (const id of ids) action.mutate({ id, action: "remove" });
  };
  const assign = (id: string, block: string | null) => {
    const was = workspace.decks.find((x) => x.id === id)?.block ?? null;
    if (was === block) return;
    sendIntent({ kind: "assign", deck: id, block }, (s) => assignDeck(s, id, block));
  };
  const newBlock = (at: HTMLElement | null, deck?: string) => {
    blockAnchor.current = at;
    const used = new Set(blocks.map((b) => b.color));
    const color = (["blue", "green", "amber", "rose", "violet", "slate"] as const).find(
      (c) => !used.has(c),
    );
    setBlockEditing({
      id: crypto.randomUUID(),
      name: "",
      color: color ?? "slate",
      deck,
      isNew: true,
    });
  };
  const select = (id: string) => {
    setEditing(null);
    onSelect(id);
  };
  // A new Deck, with the terminal dropped on it; it opens, in the open Deck's block.
  const newDeck = (tile?: string) => {
    const id = crypto.randomUUID();
    const local = (s: Workspace) => {
      const made = createDeck(s, id);
      return tile ? moveTerminal(made, tile, id) : made;
    };
    const made = activeDeck(local(readDecks()), id);
    select(
      sendIntent(
        {
          kind: "create",
          deck: id,
          name: made.name,
          ...(tile && { tile }),
          ...(made.block && { block: made.block }),
        },
        local,
      ).activeId,
    );
  };
  const close = (id: string) =>
    select(sendIntent({ kind: "close", deck: id }, (s) => closeDeck(s, id)).activeId);
  // A Deck with terminals asks first: they keep running, under "Outside the decks".
  const askClose = (deck: DeckState) =>
    (views.find((v) => v.deck.id === deck.id)?.ids ?? deck.ids).some((id) => !isPanel(id))
      ? setClosing(deck.id)
      : close(deck.id);
  const edit = (deck: DeckState, at: HTMLElement | null) => {
    anchor.current = at ?? tools.current;
    const { icon, base } = splitName(deck.name);
    setEditing({ id: deck.id, name: isAutoName(deck.name) ? "" : base, icon, error: null });
  };

  // The open Deck's menu, also in ⌘K.
  const openLabel = views.find((v) => v.deck.id === m.id)?.label;
  useDeckCommands("deck", [
    {
      key: "rename",
      label: tr("Rename the deck"),
      hint: openLabel,
      icon: "pencil",
      run: () => edit(m, cardOf(m.id)),
    },
    ...blocks
      .filter((b) => b.id !== m.block)
      .map((b) => ({
        key: `block:${b.id}`,
        label: tr("Move the deck to “{name}”", { name: b.name }),
        hint: openLabel,
        icon: "deck" as const,
        run: () => assign(m.id, b.id),
      })),
    ...(m.block
      ? [
          {
            key: "unblock",
            label: tr("Take the deck out of its block"),
            hint: openLabel,
            icon: "deck" as const,
            run: () => assign(m.id, null),
          },
        ]
      : []),
    {
      key: "new-block",
      label: tr("New deck block…"),
      icon: "plus",
      run: () => newBlock(cardOf(m.id)),
    },
    { key: "new-crew", label: tr("New crew…"), icon: "plus", run: () => setCrewOpen(true) },
    {
      key: "close",
      label: tr("Close the deck"),
      hint: openLabel,
      icon: "close",
      run: () => close(m.id),
    },
  ]);

  // A tile's header dropped on a Deck moves that terminal into it, like "Move to another deck".
  // A Deck dropped on another goes above or below it, by the half it lands on.
  const after = (e: DragEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY > r.top + r.height / 2;
  };
  const reorder = (id: string, target: string, behind: boolean) =>
    changeDecks((s) => {
      const rest = s.decks.filter((x) => x.id !== id);
      return reorderDeck(s, id, rest.findIndex((x) => x.id === target) + (behind ? 1 : 0));
    });
  const drop = (v: DeckSummary) => ({
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (e.dataTransfer.types.includes(DECK_MIME)) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setPlace({ id: v.deck.id, after: after(e) });
        return;
      }
      const types = e.dataTransfer.types;
      if (!types.includes(TILE_MIME) || (v.deck.id === m.id && !types.includes(LOOSE_MIME))) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setOver(v.deck.id);
    },
    onDragLeave: () => {
      setOver((o) => (o === v.deck.id ? null : o));
      setPlace((p) => (p?.id === v.deck.id ? null : p));
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      const tab = e.dataTransfer.getData(DECK_MIME);
      const id = e.dataTransfer.getData(TILE_MIME);
      setOver(null);
      setPlace(null);
      if (tab) {
        e.preventDefault();
        if (tab !== v.deck.id) reorder(tab, v.deck.id, after(e));
        return;
      }
      if (!id || (v.deck.id === m.id && !e.dataTransfer.getData(LOOSE_MIME))) return;
      e.preventDefault();
      if (isPanel(id)) return onNotice({ ok: false, text: PANEL_REFUSED });
      if (v.deck.ids.length >= MAX_TILES)
        return onNotice({
          ok: false,
          text: tr("“{name}” already has {n} panels: remove one before moving another terminal.", {
            name: v.label,
            n: MAX_TILES,
          }),
        });
      select(
        sendIntent({ kind: "move", deck: v.deck.id, tile: id }, (s) =>
          moveTerminal(s, id, v.deck.id),
        ).activeId,
      );
      onNotice({ ok: true, text: tr("Terminal moved to “{name}”.", { name: v.label }) });
    },
  });
  // A tile's header dropped on the list's free room or on "+" opens a new Deck with that
  // terminal, from any Deck, the open one included.
  const toNewDeck = {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!e.dataTransfer.types.includes(TILE_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setOverNew(true);
    },
    onDragLeave: () => setOverNew(false),
    onDrop: (e: DragEvent<HTMLElement>) => {
      setOverNew(false);
      const tile = e.dataTransfer.getData(TILE_MIME);
      if (!tile) return;
      e.preventDefault();
      if (isPanel(tile)) return onNotice({ ok: false, text: PANEL_REFUSED });
      // The new Deck opens; that is the feedback.
      newDeck(tile);
    },
  };
  // ↑↓ move within a list and on to the next one; Alt+↑↓ moves the Deck within its list; F2
  // renames it; Delete closes it.
  const rowKeys = (v: DeckSummary) => (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "F2") {
      e.preventDefault();
      return edit(v.deck, e.currentTarget);
    }
    if (e.key === "Delete") {
      e.preventDefault();
      return askClose(v.deck);
    }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    const back = e.key === "ArrowUp";
    const next = ordered[ordered.indexOf(v) + (back ? -1 : 1)];
    const same = !!next && groupOf.get(next.deck.id) === groupOf.get(v.deck.id);
    if (e.altKey) {
      // preventDefault keeps Radix from moving the focus.
      e.preventDefault();
      if (next && same) reorder(v.deck.id, next.deck.id, !back);
      return;
    }
    // Within a list Radix moves the focus; across lists it goes to the next list's card.
    if (!next || same) return;
    e.preventDefault();
    cardOf(next.deck.id)?.focus();
  };

  // What to do with a Deck: its card's "⋯" and right click, and the select's "⋯". Built only
  // while open.
  const popover = (run: () => void) => () => {
    opening.current = true;
    run();
  };
  const keepFocus = (e: Event) => {
    if (!opening.current) return;
    opening.current = false;
    e.preventDefault();
  };
  const menuItems = (deck: DeckState) => {
    const at = () => cardOf(deck.id);
    const block = blockOf(deck);
    const suggested = projects ? suggestBlock(workspace, deck, terminals, projects) : null;
    return (
      <>
        <DropdownMenuItem onSelect={popover(() => edit(deck, at()))}>
          <Icon name="pencil" />
          {tr("Rename")}
          <DropdownMenuShortcut>F2</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Icon name="deck" />
            {tr("Move to block")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {suggested && (
              <DropdownMenuItem onSelect={() => assign(deck.id, suggested.id)}>
                <span
                  data-block={suggested.color}
                  className="size-2 rounded-full bg-[var(--blk)]"
                />
                {tr("{name} (suggested)", { name: suggested.name })}
              </DropdownMenuItem>
            )}
            {blocks
              .filter((b) => b.id !== suggested?.id)
              .map((b) => (
                <DropdownMenuItem
                  key={b.id}
                  disabled={deck.block === b.id}
                  onSelect={() => assign(deck.id, b.id)}
                >
                  <span data-block={b.color} className="size-2 rounded-full bg-[var(--blk)]" />
                  {b.name}
                </DropdownMenuItem>
              ))}
            {deck.block && (
              <DropdownMenuItem onSelect={() => assign(deck.id, null)}>
                {tr("No block")}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={popover(() => newBlock(at(), deck.id))}>
              {tr("New block…")}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {block && (
          <DropdownMenuItem
            onSelect={popover(() => {
              blockAnchor.current = at();
              setBlockEditing({ id: block.id, name: block.name, color: block.color, isNew: false });
            })}
          >
            <span data-block={block.color} className="size-2 rounded-full bg-[var(--blk)]" />
            {tr("Edit block “{name}”…", { name: block.name })}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          disabled={!projects}
          onSelect={popover(() => {
            blockAnchor.current = at();
            if (projects) setProposal(seedBlocks(workspace, terminals, projects));
          })}
        >
          <Icon name="folder" />
          {tr("Organize by project…")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => close(deck.id)}>
          <Icon name="close" />
          {tr("Close deck")}
          <DropdownMenuShortcut>Del</DropdownMenuShortcut>
        </DropdownMenuItem>
      </>
    );
  };
  const menu = (deck: DeckState, key: string, trigger: ReactNode) => (
    <DropdownMenu open={menuFor === key} onOpenChange={(open) => setMenuFor(open ? key : null)}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={keepFocus}>
        {menuFor === key && menuItems(deck)}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  // A card: its lead's harness, its name and why it waits (or a spinner while
  // it works); then what the lead asks or said last, and its project and age. The extra lines
  // are hidden from the tab's name, which stays the Deck's own.
  const card = (v: DeckSummary) => {
    // The Deck's first terminal in reading order lends the card its agent's dot (agent-tone.ts):
    // only the dot, never the frame or the fill, which stay the state's. A shell first: no dot.
    // The layout gives that order; `ids` only the order the terminals came in, kept as fallback.
    const first = [...tiles(v.deck.layout), ...v.ids]
      .map((id) => terminals.find((t) => t.id === id))
      .find(Boolean);
    const block = blockOf(v.deck);
    // A turn looked at waits quietly; a finished Deck keeps its name in plain ink and a check.
    const seen = v.rank === 3;
    const age = deckAge(v);
    return (
      <div key={v.deck.id} className="group/deck relative w-full min-w-0">
        <TabsTrigger
          data-deck={v.deck.id}
          value={v.deck.id}
          title={`${v.hover}${v.where ? `\n${v.where}` : ""}`}
          onDoubleClick={(e) => edit(v.deck, e.currentTarget)}
          onKeyDown={rowKeys(v)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenuFor(v.deck.id);
          }}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(DECK_MIME, v.deck.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => setPlace(null)}
          {...drop(v)}
          data-drop={over === v.deck.id || undefined}
          data-place={place?.id === v.deck.id ? (place.after ? "after" : "before") : undefined}
          data-wait={v.loud ?? undefined}
          // Its lead works and nothing of it waits: the card takes its block's tint (CARD_WORKS).
          data-working={!v.loud && v.phase?.key === "working" ? "" : undefined}
          style={v.loud ? ({ "--kc": waitColor(v.loud) } as CSSProperties) : undefined}
          aria-describedby={`deck-where-${v.deck.id}`}
          className={`h-auto min-w-0 flex-col items-stretch justify-start gap-1 whitespace-normal rounded-xl border px-2.5 pt-2 pb-2.5 text-left font-normal text-ui text-ink after:hidden hover:bg-[var(--hover)] focus-visible:border-transparent focus-visible:ring-0 data-active:text-ink data-active:shadow-none data-[drop]:ring-1 data-[drop]:ring-primary data-[place=after]:shadow-[inset_0_-2px_0_var(--accent)] data-[place=before]:shadow-[inset_0_2px_0_var(--accent)] ${v.loud ? CARD_WAITS : CARD_REST} ${CARD_OPEN} ${v.loud ? CARD_WAITS_BAR : CARD_WORKS}`}
        >
          <span className="flex min-h-5 w-full min-w-0 items-center gap-1.5">
            <span
              aria-hidden
              className="grid w-3 shrink-0 place-items-center"
              title={first ? kindLabel(first) : undefined}
            >
              <AgentDot tone={first ? agentTone(first, tones) : null} />
            </span>
            {v.icon && <span aria-hidden>{v.icon}</span>}
            {v.badge && (
              <span className="pill h-4 shrink-0 px-1 font-mono text-2xs">{v.badge}</span>
            )}
            {v.text && (
              <span className={`min-w-0 truncate text-sm ${seen ? "text-ink-2" : "font-medium"}`}>
                {v.text}
              </span>
            )}
            <DeckStatus v={v} icons />
          </span>
          {(v.line || v.project || age) && (
            <span
              aria-hidden
              className="flex w-full min-w-0 flex-col gap-0.5 pl-[18px] text-xs text-ink-2 leading-snug"
            >
              {v.line && <span className="truncate font-mono text-ink/80">❯ {v.line}</span>}
              <span className="flex min-w-0 items-center gap-1.5">
                <DeckMeta v={v} age={age} lean />
              </span>
            </span>
          )}
          <PlanBar
            plan={v.plan}
            harness={v.planBy}
            className="mt-0.5 ml-[18px] w-[calc(100%-18px)]"
          />
          {/* What the Deck holds describes the tab; its name stays the Deck's own. */}
          <span id={`deck-where-${v.deck.id}`} aria-hidden className="sr-only">
            {[
              block && tr("Block {name}", { name: block.name }),
              v.where || tr("No terminals"),
              planText(v.plan),
            ]
              .filter(Boolean)
              .join(". ")}
          </span>
        </TabsTrigger>
        {menu(
          v.deck,
          v.deck.id,
          // No visible button: the right click (or the context-menu key), F2 and Delete on the
          // card open it; this empty anchor only places the menu at the card's top right.
          <span aria-hidden className="pointer-events-none absolute top-1.5 right-1 size-6" />,
        )}
      </div>
    );
  };

  // The rail's "+": a new Deck, block or crew, in one row with "Decks". A terminal dropped on it
  // still opens a new Deck with it; the block's editor keeps the focus.
  const add = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          ref={plus}
          type="button"
          className="bar-item bar-icon data-[drop]:ring-1 data-[drop]:ring-primary"
          aria-label={tr("New deck, block or crew")}
          title={tr("New deck, block or crew · drop a terminal here to bring it to a new deck")}
          {...toNewDeck}
          data-drop={overNew || undefined}
        >
          <Icon name="plus" size={14} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          keepFocus(e);
          afterMenu.current?.();
          afterMenu.current = null;
        }}
      >
        <DropdownMenuItem onSelect={() => newDeck()}>
          <Icon name="deck" />
          {tr("Deck")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={popover(() => newBlock(plus.current))}>
          <Icon name="folder" />
          {tr("Block…")}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            afterMenu.current = () => setCrewOpen(true);
          }}
        >
          <Icon name="agents" />
          {tr("Crew…")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const body = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={list}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden px-2 pt-2 pb-2"
        onPointerEnter={() =>
          setHold(new Map(views.map((v) => [v.deck.id, { rank: v.rank, stand: liveStand(v) }])))
        }
        onPointerLeave={() => setHold(null)}
      >
        {!states.some((g) => g.key === "waits") && (
          <p className="flex items-center gap-1.5 px-1 text-xs text-ink-2">
            <span className="size-1.5 rounded-full bg-[color-mix(in_oklab,var(--ink-2)_50%,transparent)]" />
            {tr("Nobody is waiting on you.")}
          </p>
        )}
        {groups.map((g, i) => {
          const open = unfolded.has(g.key);
          // The heading counts every card of its group, folded ones too.
          return (
            // A block is its heading (its dot and name in its colour, `--blk`) and its cards; the
            // groups are apart by space and one hairline. Its done cards fold into "N done".
            <section
              key={g.key}
              aria-label={g.name}
              data-block={g.color ?? undefined}
              className={`flex flex-col gap-0.5 ${i > 0 ? "border-line border-t pt-3" : ""}`}
            >
              <h3
                className={`flex items-center gap-1.5 px-1 font-semibold text-xs ${g.color ? "text-[color-mix(in_oklab,var(--blk)_70%,var(--ink))]" : "text-ink-2"}`}
              >
                <span
                  data-block={g.color ?? undefined}
                  className={`size-1.5 shrink-0 rounded-full ${g.color ? "bg-[var(--blk)]" : "bg-[color-mix(in_oklab,var(--ink-2)_50%,transparent)]"}`}
                />
                {/* A long block name gives way to its count, which is what says there is a wait. */}
                <span className="min-w-0 truncate" title={g.name}>
                  {g.name}
                </span>
                <span className="shrink-0 font-normal tabular-nums">
                  {[g.items.length, waitWords(countKinds(waitKindsIn(g.items)))]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </h3>
              {g.shown.length > 0 && (
                <TabsList aria-label={g.name} className="w-full gap-2 bg-transparent p-0">
                  {g.shown.map(card)}
                </TabsList>
              )}
              {g.folded.length > 0 && (
                // The chevron sits in the cards' harness column, the words where their names start.
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={open ? `deck-done-${g.key}` : undefined}
                  className="flex h-7 w-full shrink-0 items-center gap-1.5 rounded-md pr-2 pl-2.5 text-left text-xs text-ink-2 hover:bg-[var(--hover)] hover:text-ink"
                  onClick={() => toggleFold(g.key)}
                >
                  <Icon
                    name="chevron"
                    size={12}
                    className={`w-3 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
                  />
                  <span className="tabular-nums">
                    {g.folded.length === 1
                      ? tr("{n} done", { n: 1, ctx: "folded one" })
                      : tr("{n} done", { n: g.folded.length, ctx: "folded" })}
                  </span>
                </button>
              )}
              {open && g.folded.length > 0 && (
                <TabsList
                  id={`deck-done-${g.key}`}
                  aria-label={tr("{name}, done", { name: g.name })}
                  className="w-full gap-1.5 bg-transparent p-0"
                >
                  {g.folded.map(card)}
                </TabsList>
              )}
            </section>
          );
        })}
        {/* Under the cards, so a long list of loose terminals never pushes it out of sight. */}
        <div
          data-new-deck
          {...toNewDeck}
          data-drop={overNew || undefined}
          className="group/new flex min-h-8 shrink-0 items-center justify-center rounded text-ui text-ink-2 data-[drop]:bg-[var(--selected)] data-[drop]:ring-1 data-[drop]:ring-primary"
        >
          <span className="pointer-events-none hidden items-center gap-1 group-data-[drop]/new:flex">
            <Icon name="plus" size={12} />
            {tr("New deck")}
          </span>
        </div>
        {loose.length > 0 && (
          <section aria-label={tr("Outside the decks")}>
            <div className="flex items-center px-1 pb-0.5">
              <h3 className="font-semibold text-xs text-ink-2">
                {tr("Outside the decks")}{" "}
                <span className="font-normal tabular-nums">{loose.length}</span>
              </h3>
              {ended.length > 1 && (
                <button
                  type="button"
                  className="btn-ghost ml-auto text-xs"
                  disabled={action.isPending}
                  title={tr("Finished or lost, outside the decks")}
                  onClick={() => closeEnded(ended.map((t) => t.id))}
                >
                  {tr("Close finished ({n})", { n: ended.length })}
                </button>
              )}
            </div>
            <ul className="space-y-px">
              {loose.map((t) => (
                <li key={t.id} className="group/loose flex items-center">
                  <button
                    type="button"
                    data-loose={t.id}
                    className="row min-w-0 flex-1 text-left text-ui"
                    title={tr("Open in this deck · drag it to a deck")}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(TILE_MIME, t.id);
                      e.dataTransfer.setData(LOOSE_MIME, t.id);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onClick={() => onOpenTerminal(t.id)}
                  >
                    <PhaseIcon phase={phaseOf(t)} pulse={false} title={standingLabel(t, waiting)} />
                    <span className="min-w-0 flex-1 truncate">{rowText(t)}</span>
                  </button>
                  {t.state !== "running" && (
                    <button
                      type="button"
                      className="btn-ghost size-6 shrink-0 justify-center p-0"
                      aria-label={tr("Close {name}", { name: rowText(t) })}
                      title={tr("Close the terminal: it is no longer running")}
                      disabled={action.isPending}
                      onClick={() => closeEnded([t.id])}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {action.isError && (
              <InlineError className="px-2 pt-1 text-xs">
                {tr("Could not close: {error}", { error: errorText(action.error) })}
              </InlineError>
            )}
          </section>
        )}
      </div>
    </div>
  );

  return (
    <Tabs
      value={m.id}
      onValueChange={select}
      orientation="vertical"
      activationMode="manual"
      className="min-h-0 min-w-0 flex-1 flex-col gap-0"
    >
      {bar}
      <div className="relative flex min-h-0 flex-1">
        {/* Below md there is no rail: not mounted, or its sources fetch for nobody. */}
        {!narrow && rail({ body, count: views.length, waits: loudDecks, add })}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {(narrow || !listShown) && (
            <div className="flex min-h-11 shrink-0 items-center gap-1 border-line border-b bg-panel px-2 md:min-h-9">
              <select
                aria-label={tr("Active deck")}
                value={m.id}
                onChange={(e) => select(e.target.value)}
                className="min-h-11 min-w-0 flex-1 bg-panel px-2 text-ui md:min-h-8"
              >
                {groups.map((g) => (
                  <optgroup key={g.key} label={g.name}>
                    {g.items.map((v) => (
                      <option key={v.deck.id} value={v.deck.id}>
                        {v.icon ? `${v.icon} ` : ""}
                        {v.label}
                        {v.count ? tr(" · needs attention") : ""}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <span ref={tools} className="flex shrink-0 items-center">
                {menu(
                  m,
                  "",
                  <button
                    type="button"
                    className="btn-ghost shrink-0"
                    aria-label={tr("Deck options")}
                    title={tr("Deck options")}
                  >
                    ⋯
                  </button>,
                )}
              </span>
            </div>
          )}
          <TabsContent value={m.id} className="flex min-h-0 flex-1 flex-col">
            {children}
          </TabsContent>
        </div>
      </div>
      <Popover open={!!emptiedView} onOpenChange={(open) => !open && onEmptied(null)}>
        <PopoverAnchor virtualRef={emptiedAt} />
        <PopoverContent
          align="start"
          role="alertdialog"
          aria-label={tr("Empty deck")}
          className="w-72 text-ui"
          // The user may be typing in a terminal: the question never takes the focus, and a
          // terminal taking it (the one just moved mounts focused) does not dismiss it. A click
          // outside or Esc does.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onFocusOutside={(e) => e.preventDefault()}
        >
          {emptiedView && (
            <>
              <p>
                {tr("“{name}” is now empty. Close it?", {
                  name: views.find((v) => v.deck.id === emptiedView.id)?.label ?? emptiedView.name,
                })}
              </p>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn-ghost" onClick={() => onEmptied(null)}>
                  {tr("Keep")}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const id = emptiedView.id;
                    onEmptied(null);
                    close(id);
                  }}
                >
                  {tr("Close deck")}
                </button>
              </div>
            </>
          )}
        </PopoverContent>
      </Popover>
      <Popover open={!!closingView} onOpenChange={(open) => !open && setClosing(null)}>
        <PopoverAnchor virtualRef={closingAt} />
        <PopoverContent
          align="start"
          role="alertdialog"
          aria-label={tr("Close deck")}
          className="w-72 text-ui"
        >
          {closingView && (
            <>
              <p>
                {tr('Close “{name}”? Its {n} terminals stay open, under "Outside the decks".', {
                  name: closingView.label,
                  n: closingView.ids.filter((id) => !isPanel(id)).length,
                })}
              </p>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn-ghost" onClick={() => setClosing(null)}>
                  {tr("Cancel")}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const id = closingView.deck.id;
                    setClosing(null);
                    close(id);
                  }}
                >
                  {tr("Close deck")}
                </button>
              </div>
            </>
          )}
        </PopoverContent>
      </Popover>
      <DeckRename
        editing={editing}
        onEditing={setEditing}
        anchor={anchor}
        placeholder={views.find((v) => v.deck.id === editing?.id)?.label ?? tr("Automatic")}
      />
      <BlockEditor editing={blockEditing} onEditing={setBlockEditing} anchor={blockAnchor} />
      <OrganizeBlocks
        proposal={proposal}
        onProposal={setProposal}
        anchor={blockAnchor}
        deckLabel={(id) => views.find((v) => v.deck.id === id)?.label ?? id}
      />
      {crewOpen && (
        <NewCrewDialog onLaunched={(crew) => select(crew.id)} onClose={() => setCrewOpen(false)} />
      )}
    </Tabs>
  );
}
