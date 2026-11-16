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
import { Icon } from "../../icons.tsx";
import { errorText, InlineError } from "../../ui.tsx";
import { useDeckCommands } from "../palette/palette.tsx";
import { type BlockEditing, BlockEditor, OrganizeBlocks } from "./block-bar.tsx";
import {
  assignDeck,
  blocksOf,
  byBlock,
  groupByState,
  type Proposal,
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
  WAIT_TINT,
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
import { isPanel, MAX_TILES, TILE_MIME } from "./grid-state.ts";
import { HarnessLogo } from "./logos.tsx";
import { useNarrow } from "./mobile.tsx";
import {
  countKinds,
  PhaseIcon,
  phaseOf,
  rowText,
  standingLabel,
  standingOf,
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
// "+ Deck" and "+ Block" over the cards: one look, the plus in the same place.
const HEAD_ACTION = "btn-ghost shrink-0 gap-1 text-[11px]";
const PANEL_REFUSED =
  "Only terminals can be moved: Git and an environment's output open in each deck.";
// A card's frame: quiet at rest, the accent when open, its wait's colour (`--kc`) while it
// waits on the user. The dark variants repeat the light ones over the Tabs defaults.
const CARD_REST = "border-[color-mix(in_oklab,var(--line)_70%,transparent)] bg-[var(--panel)]";
const CARD_OPEN =
  "data-active:border-[color-mix(in_oklab,var(--accent)_55%,transparent)] data-active:bg-[color-mix(in_oklab,var(--accent)_9%,var(--panel))] dark:data-active:border-[color-mix(in_oklab,var(--accent)_55%,transparent)] dark:data-active:bg-[color-mix(in_oklab,var(--accent)_9%,var(--panel))]";
const CARD_WAITS = `${WAIT_TINT} data-active:bg-[color-mix(in_oklab,var(--kc)_17%,var(--panel))] dark:data-active:bg-[color-mix(in_oklab,var(--kc)_17%,var(--panel))]`;

type Notice = { ok: boolean; text: string };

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
  // `count`: the Decks; `waits`: how many of them wait on the user.
  rail: (decks: { body: ReactNode; count: number; waits: number }) => ReactNode;
  children: ReactNode;
}) {
  const narrow = useNarrow();
  const { views, terminals, waiting, projects } = useDeckSummaries(workspace);
  const m = activeDeck(workspace, selected);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // A tile held over the list's free room or "+": dropped, it goes to a new Deck.
  const [overNew, setOverNew] = useState(false);
  // Where a dragged Deck would land: before or after this one.
  const [place, setPlace] = useState<{ id: string; after: boolean } | null>(null);
  // Each card's place while the pointer is over the list, so nothing moves under it.
  const [hold, setHold] = useState<Map<string, number> | null>(null);
  // The Deck whose menu is open ("⋯" or a right click); "" for the open Deck's, by the select.
  const [menuFor, setMenuFor] = useState<string | null>(null);
  // An item that opens a popover keeps the focus from going back to "⋯", which would close it.
  const opening = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLSpanElement>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const blockAnchor = useRef<HTMLElement | null>(null);
  const [blockEditing, setBlockEditing] = useState<BlockEditing | null>(null);
  const [proposal, setProposal] = useState<Proposal[] | null>(null);
  // The Deck whose close asks first.
  const [closing, setClosing] = useState<string | null>(null);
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
    list.current?.querySelector<HTMLElement>('[data-state="active"]')?.focus({
      preventScroll: true,
    });
  }, []);

  const closingView = views.find((v) => v.deck.id === closing);
  const blocks = blocksOf(workspace);
  const blockOf = (deck: DeckState) => blocks.find((b) => b.id === deck.block) ?? null;
  // The cards go by block (`byBlock`, as Mosaic), and inside a block the most pressing first, in
  // the state groups' order: the block names what a Deck is, its card's pill and fill what it needs.
  const states = groupByState(views, (v) => hold?.get(v.deck.id) ?? v.rank);
  const groups = byBlock(
    states.flatMap((g) => g.items),
    workspace,
  ).map((b) => ({ key: b.key || "none", name: b.name, color: b.color, items: b.items }));
  const groupOf = new Map(groups.flatMap((g) => g.items.map((v) => [v.deck.id, g.key])));
  const ordered = groups.flatMap((g) => g.items);
  // Why the waiting Decks' terminals wait, one word per terminal: the words count terminals, as
  // Home and Agents do, so "2 questions" means the same two agents on every page.
  const waitKindsIn = (items: typeof views) =>
    items
      .flatMap((v) => v.deck.ids)
      .flatMap((id) => {
        const t = terminals.find((x) => x.id === id);
        const s = t && standingOf(t, waiting);
        return s?.group === "waits" && !s.seen ? [s.kind] : [];
      });
  const loudDecks = views.filter((v) => v.loud).length;
  const inDecks = new Set(workspace.decks.flatMap((x) => x.ids));
  // Terminals no Deck shows: never out of sight. The ended ones wait here to be closed.
  const loose = terminals.filter((t) => !inDecks.has(t.id));
  const ended = loose.filter((t) => t.state !== "running");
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
    deck.ids.some((id) => !isPanel(id)) ? setClosing(deck.id) : close(deck.id);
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
      label: "Rename the deck",
      hint: openLabel,
      icon: "pencil",
      run: () => edit(m, cardOf(m.id)),
    },
    ...blocks
      .filter((b) => b.id !== m.block)
      .map((b) => ({
        key: `block:${b.id}`,
        label: `Move the deck to “${b.name}”`,
        hint: openLabel,
        icon: "deck" as const,
        run: () => assign(m.id, b.id),
      })),
    ...(m.block
      ? [
          {
            key: "unblock",
            label: "Take the deck out of its block",
            hint: openLabel,
            icon: "deck" as const,
            run: () => assign(m.id, null),
          },
        ]
      : []),
    {
      key: "new-block",
      label: "New deck block",
      icon: "plus",
      run: () => newBlock(cardOf(m.id)),
    },
    {
      key: "close",
      label: "Close the deck",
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
          text: `“${v.label}” already has ${MAX_TILES} panels: remove one before moving another terminal.`,
        });
      select(
        sendIntent({ kind: "move", deck: v.deck.id, tile: id }, (s) =>
          moveTerminal(s, id, v.deck.id),
        ).activeId,
      );
      onNotice({ ok: true, text: `Terminal moved to “${v.label}”.` });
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
  // ↑↓ move within a group and on to the next one; Alt+↑↓ moves the Deck within its group; F2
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
    // Within a group Radix moves the focus; across groups it goes to the next group's card.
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
  const menuItems = (deck: DeckState) => {
    const at = () => cardOf(deck.id);
    const block = blockOf(deck);
    const suggested = projects ? suggestBlock(workspace, deck, terminals, projects) : null;
    return (
      <>
        <DropdownMenuItem onSelect={popover(() => edit(deck, at()))}>
          <Icon name="pencil" />
          Rename
          <DropdownMenuShortcut>F2</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Icon name="deck" />
            Move to block
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {suggested && (
              <DropdownMenuItem onSelect={() => assign(deck.id, suggested.id)}>
                <span
                  data-block={suggested.color}
                  className="size-2 rounded-full bg-[var(--blk)]"
                />
                {suggested.name} (sugerido)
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
              <DropdownMenuItem onSelect={() => assign(deck.id, null)}>No block</DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={popover(() => newBlock(at(), deck.id))}>
              New block…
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
            Edit block “{block.name}”…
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
          Organize by project…
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => close(deck.id)}>
          <Icon name="close" />
          Close deck
          <DropdownMenuShortcut>Del</DropdownMenuShortcut>
        </DropdownMenuItem>
      </>
    );
  };
  const menu = (deck: DeckState, key: string, trigger: ReactNode) => (
    <DropdownMenu open={menuFor === key} onOpenChange={(open) => setMenuFor(open ? key : null)}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          if (!opening.current) return;
          opening.current = false;
          e.preventDefault();
        }}
      >
        {menuFor === key && menuItems(deck)}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  // A card: its lead's harness, its name and why it waits (or a spinner while
  // it works); then what the lead asks or said last, and its project and age. The extra lines
  // are hidden from the tab's name, which stays the Deck's own.
  const card = (v: DeckSummary) => {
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
          style={v.loud ? ({ "--kc": waitColor(v.loud) } as CSSProperties) : undefined}
          aria-describedby={`deck-where-${v.deck.id}`}
          className={`h-auto min-w-0 flex-col items-stretch justify-start gap-1 whitespace-normal rounded-[9px] border px-2 pt-1.5 pb-2 text-left font-normal text-[12px] text-ink after:hidden hover:bg-[var(--hover)] data-active:text-ink data-active:shadow-none data-[drop]:ring-1 data-[drop]:ring-primary data-[place=after]:shadow-[inset_0_-2px_0_var(--accent)] data-[place=before]:shadow-[inset_0_2px_0_var(--accent)] ${v.loud ? CARD_WAITS : CARD_REST} ${CARD_OPEN}`}
        >
          <span className="flex min-h-5 w-full min-w-0 items-center gap-1.5">
            <span
              aria-hidden
              title={v.lead ? kindLabel(v.lead) : undefined}
              className="grid w-3 shrink-0"
            >
              {v.lead && <HarnessLogo kind={v.lead.harness} size={12} />}
            </span>
            {v.icon && <span aria-hidden>{v.icon}</span>}
            {v.badge && (
              <span className="pill h-4 shrink-0 px-1 font-mono text-[10px]">{v.badge}</span>
            )}
            {v.text && (
              <span
                className={`min-w-0 truncate text-[13px] ${seen ? "text-ink-2" : "font-medium"}`}
              >
                {v.text}
              </span>
            )}
            <DeckStatus v={v} icons />
          </span>
          {(v.line || v.project || age) && (
            <span
              aria-hidden
              className="flex w-full min-w-0 flex-col gap-0.5 pl-[18px] font-mono text-[11px] text-ink-2 leading-snug"
            >
              {v.line && <span className="truncate text-ink/80">❯ {v.line}</span>}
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
            {[block && `Block ${block.name}`, v.where || "No terminals", planText(v.plan)]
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

  const body = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-2 pt-1.5">
        <button
          type="button"
          className={`${HEAD_ACTION} data-[drop]:ring-1 data-[drop]:ring-primary`}
          aria-label="New deck"
          title="New deck · drop a terminal here to bring it to a new deck"
          onClick={() => newDeck()}
          {...toNewDeck}
          data-drop={overNew || undefined}
        >
          <Icon name="plus" size={12} />
          Deck
        </button>
        <button
          type="button"
          className={HEAD_ACTION}
          aria-label="New deck block"
          title="New deck block"
          onClick={(e) => newBlock(e.currentTarget)}
        >
          <Icon name="plus" size={12} />
          Block
        </button>
      </div>
      <div
        ref={list}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden px-2 pt-2 pb-2"
        onPointerEnter={() => setHold(new Map(views.map((v) => [v.deck.id, v.rank])))}
        onPointerLeave={() => setHold(null)}
      >
        {!states.some((g) => g.key === "waits") && (
          <p className="flex items-center gap-1.5 px-1 text-[11px] text-ink-2">
            <span className="size-1.5 rounded-full bg-[color-mix(in_oklab,var(--ink-2)_50%,transparent)]" />
            Nobody is waiting on you.
          </p>
        )}
        {groups.map((g) => (
          // A block's own colour (`--blk`) draws its line and a faint tint; "No block" stays neutral.
          <section
            key={g.key}
            aria-label={g.name}
            data-block={g.color ?? undefined}
            className={`flex flex-col gap-1.5 rounded-r-md border-l-[3px] py-1.5 pr-1 pl-1.5 ${g.color ? "border-[var(--blk)] bg-[color-mix(in_oklab,var(--blk)_6%,transparent)]" : "border-[color-mix(in_oklab,var(--line)_70%,transparent)]"}`}
          >
            <h3 className="flex items-center gap-1.5 px-1 font-semibold text-[11px] text-ink-2">
              <span
                data-block={g.color ?? undefined}
                className={`size-1.5 rounded-full ${g.color ? "bg-[var(--blk)]" : "bg-[color-mix(in_oklab,var(--ink-2)_50%,transparent)]"}`}
              />
              {g.name}
              <span className="font-normal tabular-nums">
                {[g.items.length, waitWords(countKinds(waitKindsIn(g.items)))]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </h3>
            <TabsList aria-label={g.name} className="w-full gap-1.5 bg-transparent p-0">
              {g.items.map(card)}
            </TabsList>
          </section>
        ))}
        {/* Under the cards, so a long list of loose terminals never pushes it out of sight. */}
        <div
          data-new-deck
          {...toNewDeck}
          data-drop={overNew || undefined}
          className="group/new flex min-h-8 shrink-0 items-center justify-center rounded text-[12px] text-ink-2 data-[drop]:bg-[var(--selected)] data-[drop]:ring-1 data-[drop]:ring-primary"
        >
          <span className="pointer-events-none hidden items-center gap-1 group-data-[drop]/new:flex">
            <Icon name="plus" size={12} />
            New deck
          </span>
        </div>
        {loose.length > 0 && (
          <section aria-label="Outside the decks">
            <div className="flex items-center px-1 pb-0.5">
              <h3 className="font-semibold text-[11px] text-ink-2">
                Outside the decks <span className="font-normal tabular-nums">{loose.length}</span>
              </h3>
              {ended.length > 1 && (
                <button
                  type="button"
                  className="btn-ghost ml-auto text-[11px]"
                  disabled={action.isPending}
                  title="Finished or lost, outside the decks"
                  onClick={() => closeEnded(ended.map((t) => t.id))}
                >
                  Close finished ({ended.length})
                </button>
              )}
            </div>
            <ul className="space-y-px">
              {loose.map((t) => (
                <li key={t.id} className="group/loose flex items-center">
                  <button
                    type="button"
                    data-loose={t.id}
                    className="row min-w-0 flex-1 text-left text-[12px]"
                    title="Open in this deck · drag it to a deck"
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
                      aria-label={`Close ${rowText(t)}`}
                      title="Close the terminal: it is no longer running"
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
              <InlineError className="px-2 pt-1 text-[11px]">
                Could not close: {errorText(action.error)}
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
        {!narrow && rail({ body, count: views.length, waits: loudDecks })}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {(narrow || !listShown) && (
            <div className="flex min-h-11 shrink-0 items-center gap-1 border-line border-b bg-panel px-2 md:min-h-9">
              <select
                aria-label="Active deck"
                value={m.id}
                onChange={(e) => select(e.target.value)}
                className="min-h-11 min-w-0 flex-1 bg-panel px-2 text-[12px] md:min-h-8"
              >
                {groups.map((g) => (
                  <optgroup key={g.key} label={g.name}>
                    {g.items.map((v) => (
                      <option key={v.deck.id} value={v.deck.id}>
                        {v.icon ? `${v.icon} ` : ""}
                        {v.label}
                        {v.count ? " · needs attention" : ""}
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
                    aria-label="Deck options"
                    title="Deck options"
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
          aria-label="Empty deck"
          className="w-72 text-[12px]"
          // The user may be typing in a terminal: the question never takes the focus, and a
          // terminal taking it (the one just moved mounts focused) does not dismiss it. A click
          // outside or Esc does.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onFocusOutside={(e) => e.preventDefault()}
        >
          {emptiedView && (
            <>
              <p>
                “{views.find((v) => v.deck.id === emptiedView.id)?.label ?? emptiedView.name}” is
                now empty. Close it?
              </p>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn-ghost" onClick={() => onEmptied(null)}>
                  Keep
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
                  Close deck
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
          aria-label="Close deck"
          className="w-72 text-[12px]"
        >
          {closingView && (
            <>
              <p>
                Close “{closingView.label}”? Its{" "}
                {closingView.deck.ids.filter((id) => !isPanel(id)).length} terminals stay open,
                under "Outside the decks".
              </p>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn-ghost" onClick={() => setClosing(null)}>
                  Cancel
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
                  Close deck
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
        placeholder={views.find((v) => v.deck.id === editing?.id)?.label ?? "Automatic"}
      />
      <BlockEditor editing={blockEditing} onEditing={setBlockEditing} anchor={blockAnchor} />
      <OrganizeBlocks
        proposal={proposal}
        onProposal={setProposal}
        anchor={blockAnchor}
        deckLabel={(id) => views.find((v) => v.deck.id === id)?.label ?? id}
      />
    </Tabs>
  );
}
