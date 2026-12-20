import { useNavigate } from "@tanstack/react-router";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { roomTile } from "../../../shared/crews.ts";
import { plural, t as tr } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { isSwitchKey, switchKeyLabel } from "../../keys.ts";
import { reduced } from "../../motion.ts";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import { useOpen } from "../../ui.tsx";
import { useCrews } from "../crews/queries.ts";
import { pickIfMember, roomCrewOf, useIsCrewDeck } from "../crews/selection.ts";
import { useDeckBridge, useDeckCommands, usePalette } from "../palette/palette.tsx";
import { useProjects } from "../projects/queries.ts";
import { RailSources } from "../projects/rail-sources.tsx";
import { agentTone, useAgentTones } from "./agent-tone.ts";
import {
  type BringItem,
  bringBlocked,
  bringErrorText,
  bringLabel,
  bringTo,
  type Target,
} from "./bring.ts";
import { blocksOf } from "./deck-blocks.ts";
import { Border, Dock, GAP, PAD, Slot } from "./deck-layout.tsx";
import { Rail } from "./deck-rail.tsx";
import { DeckSwitcher } from "./deck-switcher.tsx";
import { DeckTabs, type RailFolds, useEmptiedDeck, useRailFolds } from "./deck-tabs.tsx";
import {
  activeDeck,
  changeDecks,
  type DeckState,
  deckTitle,
  moveTerminal,
  openInDeck,
  readDecks,
  resolveDeckSearch,
  updateDeck,
  useDecks,
  type Workspace,
} from "./decks.ts";
import { DraftShelf } from "./draft-strip.tsx";
import {
  closeSlot,
  cssLen,
  dock,
  fill,
  type GridSearch,
  inset,
  isPanel,
  isSlot,
  type Layout,
  layoutRects,
  MAX_TILES,
  preset,
  readLayout,
  reconcile,
  resizeSplit,
  type Side,
  swap,
  tiles,
} from "./grid-state.ts";
import { AgentDot } from "./harness.tsx";
import { useNarrow } from "./mobile.tsx";
import {
  DeckOverview,
  type DeckView,
  deckView,
  type Overview,
  ViewSwitch,
  viewName,
} from "./overview.tsx";
import { DeckContext } from "./place.ts";
import {
  createTerminal,
  openTerminalWindow,
  type TerminalInfo,
  terminalLabel,
  useLaunch,
  useTerminals,
} from "./queries.ts";
import { panelName, Tile, tileName } from "./tile.tsx";
import { layoutCommands, tileCommands } from "./tile-commands.ts";
import { sendIntent, tileIntents, WorkspaceReady } from "./workspace-sync.tsx";

// The route (web/app.tsx) types its search with it.
export type { GridSearch } from "./grid-state.ts";

type Notice = { ok: boolean; text: string };
const NOTICE_MS = 6000;

// The Deck: terminals and panels (git, an env's output) side by side, each live and numbered,
// with a rail that lists the Decks over the projects, whose tickets and PRs drag into a tile. Each named Deck keeps its view in the workspace store; URL intents resolve once.
export function GridPage({ search }: { search: GridSearch }) {
  const navigate = useNavigate();
  const { workspace, saved } = useDecks();
  const ready = useContext(WorkspaceReady);
  // A link to a crew's member opens its room, so it waits for the crews (a failed read opens it
  // as a tile).
  const crewsRead = useCrews();
  const crewsKnown = crewsRead.data !== undefined || crewsRead.isError;
  const [importNotice, setImportNotice] = useState("");
  const [emptied, setEmptied] = useEmptiedDeck(workspace, ready);
  // The rail's open folds outlive the Deck page, which remounts on each switch.
  const folds = useRailFolds();
  const narrow = useNarrow();
  // A link that names a terminal, a node or tiles opens Terminals; a narrow screen has no
  // overview. A plain visit returns to the view seen last.
  // Any `view=` is a link, not a plain visit, even an old `?view=mosaic` (retired 2026-12-07),
  // which validates to "terminals" (app.tsx): it opens Terminals, never the view kept last.
  // Read from `search` alone: the router's location runs ahead of it while a navigation loads.
  const bare = Object.values(search).every((v) => v === undefined);
  const intent = search.ids !== undefined || !!search.t || !!search.max || !!search.node;
  const linkedView = search.view === "canvas" ? search.view : undefined;
  const shown = narrow || intent ? undefined : linkedView;
  // Where "Back" leads after a Deck opened from an overview, and the tile it opened on.
  const [back, setBack] = useState<Overview | null>(null);
  const [focus, setFocus] = useState<{ deck: string; tile: string } | null>(null);
  // Resolve URL intent against current ownership once per navigation. Tile/layout changes
  // write the store directly and never replay an old URL snapshot.
  useEffect(() => {
    if (!ready || (search.t && !crewsKnown)) return;
    const before = readDecks();
    if (search.t) pickIfMember(search.t);
    const result = resolveDeckSearch(before, search);
    // A link only adds what it names (or, an old one, its tiles): one intent per tile.
    const [first, ...more] = result.workspace.decks.flatMap((m) =>
      tileIntents(m.id, before.decks.find((b) => b.id === m.id)?.ids ?? [], m.ids),
    );
    if (first) sendIntent(first, () => result.workspace);
    else changeDecks(() => result.workspace);
    for (const next of more) sendIntent(next, (s) => s);
    if (result.omitted.length)
      setImportNotice(
        tr("Some terminals remain in {decks}. Open them from the list.", {
          decks: result.omitted.join(", "),
        }),
      );
    const stored = deckView.get();
    const view = narrow
      ? undefined
      : bare
        ? stored === "terminals"
          ? undefined
          : stored
        : intent
          ? undefined
          : linkedView;
    if (intent || view !== search.view || search.deck !== result.workspace.activeId)
      void navigate({
        to: "/terminals",
        search: { deck: result.workspace.activeId, ...(view && { view }) },
        replace: true,
      });
  }, [search, navigate, ready, crewsKnown, narrow, bare, intent, linkedView]);
  // The view in the URL is the one to return to; a plain visit leaves it as it was.
  useEffect(() => {
    if (ready && !narrow && !bare) deckView.set(shown ?? "terminals");
  }, [ready, narrow, bare, shown]);
  // Resolve during render too: direct/legacy links and server-rendered tests show the same
  // view before the canonical URL is written. Resolution is pure.
  if (!ready)
    return (
      <p role="status" className="p-3 text-ink-2">
        {tr("Loading the deck…")}
      </p>
    );
  const view = resolveDeckSearch(workspace, search).workspace;
  const active = activeDeck(view);
  const onView = (v: DeckView) => {
    setBack(null);
    void navigate({
      to: "/terminals",
      search: { deck: active.id, ...(v !== "terminals" && { view: v }) },
    });
  };
  const onOpen = (deck: string, tile?: string) => {
    setBack(shown ?? null);
    setFocus(tile ? { deck, tile } : null);
    void navigate({ to: "/terminals", search: { deck } });
  };
  return (
    <>
      {!saved && (
        <p role="alert" className="bg-panel px-3 py-1 text-warn text-xs">
          {tr("The panel layout will not be saved on reload: local storage is not available.")}
        </p>
      )}
      {importNotice && (
        <p role="status" className="bg-panel px-3 py-1 text-xs text-ink-2">
          {importNotice}
        </p>
      )}
      {shown ? (
        <DeckOverview view={shown} workspace={view} onView={onView} onOpen={onOpen} />
      ) : (
        <DeckPage
          key={active.id}
          search={{ node: active.node }}
          current={active}
          workspace={view}
          emptied={emptied}
          onEmptied={setEmptied}
          folds={folds}
          onView={onView}
          back={back}
          focusTile={focus?.deck === active.id ? focus.tile : undefined}
          onFocusTaken={() => setFocus(null)}
        />
      )}
    </>
  );
}

function DeckPage({
  search,
  current,
  workspace,
  emptied,
  onEmptied,
  folds,
  onView,
  back,
  focusTile,
  onFocusTaken,
}: {
  search: GridSearch;
  current: DeckState;
  workspace: Workspace;
  emptied: string | null;
  onEmptied: (id: string | null) => void;
  folds: RailFolds;
  onView: (v: DeckView) => void;
  // The overview this Deck was opened from, for "Back".
  back: Overview | null;
  // The terminal it was opened on, which takes the keys once.
  focusTile?: string;
  onFocusTaken: () => void;
}) {
  const navigate = useNavigate();
  const select = (id: string) => {
    void navigate({ to: "/terminals", search: { deck: id } });
  };
  const read = useTerminals().data;
  const all = read?.terminals ?? [];
  const ids = current.ids;
  const narrow = useNarrow();
  const mobileTile = current.mobileId;
  // A terminal opened on a full Deck shows alone without joining the grid, so a command
  // asking a question is never out of sight. Until the terminals are read it is kept.
  const max =
    current.max &&
    (ids.includes(current.max) ||
      isPanel(current.max) ||
      !read ||
      all.some((t) => t.id === current.max))
      ? current.max
      : undefined;
  // The rail starts open and remembers being folded.
  const [picking, togglePicking] = useOpen("deck:rail:left", true);
  // A link to a node lands on it: the rail opens, and its sources show the projects tree.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new node opens the rail
  useEffect(() => {
    if (search.node && !picking) togglePicking();
  }, [search.node]);
  // "+ Claude": an agent about no project, in the free folder, opened in this Deck.
  const claude = useLaunch();
  const [notice, setNotice] = useState<Notice | null>(null);
  // The 3D stack of every Deck (deck-switcher.tsx), from its button, ⌘K or the switch key
  // (keys.ts; held: 1 or -1).
  const [stack, setStack] = useState<false | "open" | 1 | -1>(false);
  useEffect(() => {
    if (stack) return;
    const down = (e: KeyboardEvent) => {
      if (!isSwitchKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setStack(e.shiftKey ? -1 : 1);
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, [stack]);
  useDeckCommands("stack", [
    {
      key: "deck-stack",
      label: tr("Deck stack"),
      hint: tr("Every Deck as a stack of cards"),
      icon: "deck",
      run: () => setStack("open"),
    },
  ]);
  // The bar's notice says what just happened, then gives the room back; a new one starts over.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  const [focus, setFocus] = useState({ id: focusTile ?? "", seq: focusTile ? 1 : 0 });
  // The tile that last took the focus or a pointer press: the one the tile commands of ⌘K act
  // on. It counts only while it is in this Deck.
  const [last, setLast] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: taken once, on mount
  useEffect(() => {
    if (focusTile) onFocusTaken();
  }, []);
  // A crew's Deck (same id as the crew) is its room: the room has no ✕ there. A live crew's
  // Deck that lost it (an older build, another device) gets it back once per visit, if it fits.
  // ponytail: stopped crews are not in the crews list, so only the ✕ rule covers them; list
  // their ids too if a stopped crew's Deck is ever found without its room.
  const ownRoom = roomTile(current.id);
  const crewDeck = useIsCrewDeck(current.id);
  const restored = useRef<string | null>(null);
  useEffect(() => {
    if (!crewDeck || ids.includes(ownRoom) || restored.current === current.id) return;
    restored.current = current.id;
    if (ids.length >= MAX_TILES) return;
    sendIntent({ kind: "add", deck: current.id, tile: ownRoom }, (s) =>
      updateDeck(s, current.id, { ids: [ownRoom, ...activeDeck(s, current.id).ids] }),
    );
  }, [crewDeck, ownRoom, ids, current.id]);
  const kept = current.layout;
  const [dragging, setDragging] = useState<string | null>(null);
  // The browser places the tiles from the grid's own size. The size is read only for what the
  // layout cannot say by itself: how many columns a first layout gets and which way a new tile
  // splits. It is read before the first paint, so a first layout never shows in one column.
  const gridRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const read = () => setBox({ w: el.clientWidth - 2 * PAD, h: el.clientHeight - 2 * PAD });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const tree = reconcile(kept, ids, box);
  // Tiles are numbered in the layout's reading order, so a number matches its place.
  const order = tiles(tree);
  const shape = JSON.stringify(tree);
  useEffect(() => {
    if (!box.w || !box.h) return;
    changeDecks((s) => updateDeck(s, current.id, { layout: readLayout(JSON.parse(shape)) }));
  }, [shape, current.id, box.w, box.h]);

  // Maximising is this browser's view; taking a tile out of the Deck asks the server.
  const maximise = (tile?: string) => {
    const apply = () => changeDecks((s) => updateDeck(s, current.id, { max: tile }));
    const vt = typeof document !== "undefined" ? document.startViewTransition : undefined;
    if (vt && !reduced()) {
      try {
        vt.call(document, () => flushSync(apply));
        return;
      } catch {
        // Fallback cleanly if a transition cannot start in this context.
      }
    }
    apply();
  };
  const remove = (id: string) =>
    sendIntent({ kind: "remove", deck: current.id, tile: id }, (s) =>
      updateDeck(s, current.id, {
        ids: activeDeck(s, current.id).ids.filter((x) => x !== id),
        max: max === id ? undefined : max,
      }),
    );
  const openTile = (id: string) => {
    const before = readDecks();
    pickIfMember(id);
    const local = (s: Workspace) => openInDeck(s, id, current.id);
    const target = activeDeck(local(before));
    // A tile already in a Deck opens there; a full Deck shows it alone, outside the grid.
    const joins = target.ids.includes(id) && !activeDeck(before, target.id).ids.includes(id);
    const next = joins
      ? sendIntent({ kind: "add", deck: target.id, tile: id }, local)
      : changeDecks(local);
    select(next.activeId);
    if (!activeDeck(next).ids.includes(id) && !roomCrewOf(id))
      setNotice({
        ok: true,
        text: tr("The deck is full ({n} panels): it shows alone, outside the grid.", {
          n: MAX_TILES,
        }),
      });
  };
  const open = (t: TerminalInfo) => openTile(t.id);
  const move = (id: string, target: string) =>
    select(
      sendIntent({ kind: "move", deck: target, tile: id }, (s) => moveTerminal(s, id, target))
        .activeId,
    );

  // Panel tiles keep their number in the Deck but take no ticket or PR.
  const targets: Target[] = order.flatMap((id, i) => {
    if (isPanel(id)) return [];
    const t = all.find((x) => x.id === id);
    return [{ id, n: i + 1, name: tileName(t), blocked: bringBlocked(t) }];
  });
  const bring = async (id: string, item: BringItem) => {
    // A terminal shown outside the grid's order (maximized from elsewhere) takes it too.
    const shownAlone = all.find((x) => x.id === id);
    const target =
      targets.find((t) => t.id === id) ??
      (shownAlone && {
        id,
        n: 0,
        name: tileName(shownAlone),
        blocked: bringBlocked(shownAlone),
      });
    if (!target) return;
    const what = bringLabel(item);
    const to = target.n ? `${target.n} · ${target.name}` : target.name;
    const prompt = "prompt" in item;
    const blocked = prompt ? bringBlocked(shownAlone, true) : target.blocked;
    if (blocked)
      return setNotice({
        ok: false,
        text: tr("Could not bring {what} to {to}: {error}.", { what, to, error: blocked }),
      });
    try {
      await bringTo(id, item);
      setNotice({
        ok: true,
        text: prompt
          ? tr("{what} → {to}. Sent.", { what, to })
          : tr("{what} → {to}. Check the text and press Enter in the terminal.", { what, to }),
      });
      setFocus((f) => ({ id, seq: f.seq + 1 }));
    } catch (err) {
      setNotice({
        ok: false,
        text: tr("Could not bring {what} to {to}: {error}.", {
          what,
          to,
          error: bringErrorText(err),
        }),
      });
    }
  };

  const mobileSelected = max ?? (mobileTile && order.includes(mobileTile) ? mobileTile : order[0]);
  const shown = narrow ? (mobileSelected ? [mobileSelected] : []) : max ? [max] : order;
  // A tile shown alone fills the grid; a narrow grid stacks the tiles (NARROW_FLOW).
  const placed = layoutRects(max || narrow ? null : tree, inset(PAD), GAP);
  const commit = (next: Layout | null) => {
    changeDecks((s) => updateDeck(s, current.id, { layout: next, max }));
  };
  const place = (tile: string, at: string | null, side: Side | "center") => {
    if (!tree) return;
    if (side !== "center") return commit(dock(tree, tile, at, side));
    if (at) commit(isSlot(at) ? fill(tree, at, tile) : swap(tree, tile, at));
  };
  const palette = usePalette();
  // A border is named by the tiles on each side: "Width between terminals 1 and 2 · 3".
  const nums = (xs: string[]) =>
    xs.map((x) => (isSlot(x) ? tr("slot") : order.indexOf(x) + 1)).join(" · ");
  // The three layouts are palette commands ("Layout: Grid"), under the same condition as the
  // buttons they replaced: two or more tiles, none maximized.
  useDeckCommands(
    "layout",
    layoutCommands({ tiles: order.length, max, apply: (p) => commit(preset(p, order)) }),
  );
  // Each tile command names its tile ("2 · Claude in agentic-os") and keeps the condition of
  // the header button it replaced: Move and the separate window only for a terminal, a full
  // Deck refused. Code Mode is the tile's own (window.tsx), for its reattach and notices.
  const projects = useProjects().data;
  const lastIn = last && ids.includes(last) ? last : undefined;
  const lastN = lastIn ? order.indexOf(lastIn) + 1 : 0;
  const lastName = lastIn
    ? isPanel(lastIn)
      ? panelName(projects, lastIn)
      : tileName(all.find((t) => t.id === lastIn))
    : "";
  const lastTile = lastIn
    ? { id: lastIn, label: lastN ? `${lastN} · ${lastName}` : lastName }
    : undefined;
  useDeckCommands(
    "tile",
    tileCommands({
      tile: lastTile,
      terminal: !!lastTile && !isPanel(lastTile.id),
      decks: workspace.decks.map((m) => ({ id: m.id, ids: m.ids, title: deckTitle(m, all) })),
      current: current.id,
      max,
      move,
      maximise,
      openWindow: openTerminalWindow,
      remove: lastTile?.id === ownRoom ? undefined : remove,
    }),
  );
  const deck = { id: current.id, ids, max, node: search.node, open, openTile, move, lastTile };
  useDeckBridge({ targets, bring: (id, item) => void bring(id, item), open });

  const launchClaude = () => void claude.launch(() => createTerminal("claude", "scratch"));
  const claudeButton = (
    <button
      type="button"
      className="bar-btn gap-1"
      disabled={claude.pending}
      title={tr("Claude in the free folder, with no project chosen")}
      onClick={launchClaude}
    >
      <Icon name="plus" size={14} />
      Claude
    </button>
  );

  return (
    <DeckContext.Provider value={deck}>
      <div className="flex min-h-0 flex-1 flex-col">
        <DeckTabs
          workspace={workspace}
          selected={current.id}
          onSelect={select}
          onNotice={setNotice}
          emptied={emptied}
          onEmptied={onEmptied}
          folds={folds}
          listShown={picking}
          onOpenTerminal={openTile}
          bar={
            <PageBar>
              <PageTitle>Deck</PageTitle>
              {/* The Deck and its stack as one 32px glass control. Below 1440 px the
                  main menu leaves it no room: the stack is still ⌥Tab, ⌘K and the rail. */}
              <DeckPill
                block={blocksOf(workspace).find((b) => b.id === current.block) ?? null}
                name={deckTitle(current, all)}
                terminals={order.flatMap((id) => {
                  const found = all.find((t) => t.id === id);
                  return found ? [found] : [];
                })}
                onOpenStack={() => setStack("open")}
              />
              {stack && (
                <DeckSwitcher
                  workspace={workspace}
                  current={current.id}
                  hold={typeof stack === "number" ? stack : undefined}
                  onClose={() => setStack(false)}
                  onOpen={(id) => {
                    setStack(false);
                    select(id);
                  }}
                />
              )}
              <ViewSwitch view="terminals" onView={onView} />
              {back && (
                <button type="button" className="bar-btn gap-1" onClick={() => onView(back)}>
                  <Icon name="undo" size={14} />
                  {tr("Back to {view}", { view: viewName(back) })}
                </button>
              )}
              <p
                role="status"
                className={`min-w-0 max-w-[40%] shrink truncate text-xs ${claude.error || notice?.ok === false ? "text-bad" : "text-ink-2"}`}
                title={claude.error ?? notice?.text}
              >
                {claude.error
                  ? tr("Could not open Claude: {error}", { error: claude.error })
                  : notice?.text}
              </p>
              {claudeButton}
            </PageBar>
          }
          rail={({ body, count, waits, add }) => (
            // The rail sits beside the tiles and takes its room from them, so nothing covers a
            // tile. The app is used on a desktop: below md there is no rail.
            <Rail
              id="grid-picker"
              label={tr("Decks and projects")}
              name={tr("the rail")}
              open={picking}
              onToggle={togglePicking}
              head={
                <h2 className="flex items-center gap-1.5 px-1 font-semibold text-sm">
                  Decks
                  <span className="font-normal text-ink-2 text-xs tabular-nums">{count}</span>
                  {waits > 0 && (
                    <span className="sr-only">
                      {plural(waits, { one: "{n} needs you", other: "{n} need you" })}
                    </span>
                  )}
                </h2>
              }
              actions={add}
              foot={(vertical) => <DraftShelf vertical={vertical} />}
            >
              {/* The Decks at their own height, up to 70 %; the sources take the rest. One column of the
                  rail's width: an auto one would grow to its widest row and push past the edge. */}
              <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[fit-content(70%)_minmax(160px,1fr)]">
                <div className="flex min-h-0 flex-col">{body}</div>
                <RailSources node={search.node} />
              </div>
            </Rail>
          )}
        >
          {/* Below md there is no rail: the shelf floats over the bottom left corner. */}
          {narrow && <DraftShelf floating />}
          {narrow && (
            <label className="flex shrink-0 items-center gap-2 px-3 py-2">
              {tr("Panel")}
              <select
                aria-label={tr("Visible panel")}
                value={mobileSelected ?? ""}
                onChange={(e) => {
                  changeDecks((s) => updateDeck(s, current.id, { mobileId: e.target.value }));
                  if (max) maximise(undefined);
                }}
                className="min-h-11 min-w-0 flex-1 rounded-sm border border-line bg-panel px-2"
              >
                {order.map((id) => (
                  <option key={id} value={id}>
                    {all.find((t) => t.id === id)
                      ? terminalLabel(all.find((t) => t.id === id) as TerminalInfo)
                      : id}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div
            ref={gridRef}
            className={`@container relative grid min-h-0 min-w-0 flex-1 auto-rows-fr overflow-y-auto md:auto-rows-fr ${narrow ? `gap-px ${shown.length > 1 ? "bg-line" : ""}` : "deck-air"}`}
          >
            {shown.length === 0 ? (
              <div className="space-y-1 p-3 text-xs text-ink-2">
                <p className="font-medium text-ui text-ink">{tr("This deck is empty")}</p>
                <p>
                  {tr(
                    'Open a terminal with a project\'s "+" or with "+ Claude", and drag a ticket or a PR onto it.',
                  )}
                </p>
              </div>
            ) : (
              // Every tile is a sibling under its own key wherever the layout puts it, so a move
              // or a resize never remounts its terminal.
              shown.map((id) => {
                const r = placed.tiles.get(id);
                const n = order.indexOf(id) + 1;
                return (
                  <Tile
                    key={id}
                    id={id}
                    n={n}
                    maximized={max === id}
                    focusSeq={focus.id === id ? focus.seq : undefined}
                    dragging={dragging}
                    style={
                      r && {
                        position: "absolute",
                        left: cssLen(r.x),
                        top: cssLen(r.y),
                        width: cssLen(r.w),
                        height: cssLen(r.h),
                      }
                    }
                    onMax={() => maximise(max === id ? undefined : id)}
                    onActive={() => setLast(id)}
                    onRemove={id === ownRoom ? undefined : () => remove(id)}
                    onOpen={open}
                    onBring={(item) => void bring(id, item)}
                    onDrop={(tile, side) => place(tile, id, side)}
                    onSwap={(step) => {
                      const other = order[n - 1 + step];
                      if (other) place(id, other, "center");
                    }}
                    onDrag={max ? undefined : (moving) => setDragging(moving ? id : null)}
                  />
                );
              })
            )}
            {[...placed.tiles].map(
              ([slot, r]) =>
                isSlot(slot) && (
                  <Slot
                    key={slot}
                    dragging={dragging}
                    style={{
                      position: "absolute",
                      left: cssLen(r.x),
                      top: cssLen(r.y),
                      width: cssLen(r.w),
                      height: cssLen(r.h),
                    }}
                    onClaude={launchClaude}
                    onSearch={() => palette?.show()}
                    onClose={() => tree && commit(closeSlot(tree, slot))}
                    onDrop={(tile) => place(tile, slot, "center")}
                  />
                ),
            )}
            {placed.gaps.map((g) => (
              <Border
                key={`${g.path.join(".")}/${g.k}`}
                gap={g}
                label={
                  g.axis === "x"
                    ? tr("Width between terminals {a} and {b}", {
                        a: nums(g.pair[0]),
                        b: nums(g.pair[1]),
                      })
                    : tr("Height between terminals {a} and {b}", {
                        a: nums(g.pair[0]),
                        b: nums(g.pair[1]),
                      })
                }
                onSize={(next) => tree && commit(resizeSplit(tree, g.path, next))}
              />
            ))}
            {dragging &&
              !max &&
              (["left", "right", "top", "bottom"] as const).map((side) => (
                <Dock key={side} side={side} onDrop={(tile) => place(tile, null, side)} />
              ))}
          </div>
        </DeckTabs>
      </div>
    </DeckContext.Provider>
  );
}

// The open Deck and its stack trigger as one 32px glass button: a quiet block dot and
// label, hairline divider, the Deck title brightest, agent dots in tile reading order (collapsing
// to a compact count before the title truncates on tight widths or long names), and the stack cue.
const DOTS = 4;
const LONG_DECK_NAME = 22;

function DeckPill({
  block,
  name,
  terminals,
  onOpenStack,
}: {
  block: { name: string; color: string } | null;
  name: string;
  terminals: TerminalInfo[];
  onOpenStack: () => void;
}) {
  const tones = useAgentTones();
  const agents = terminals.flatMap((t) => {
    const tone = agentTone(t, tones);
    return tone ? [{ id: t.id, tone }] : [];
  });
  const agentCount =
    agents.length > 0 ? plural(agents.length, { one: "{n} agent", other: "{n} agents" }) : null;
  const summary = [block?.name, name, agentCount].filter(Boolean).join(" · ");
  const compactCountOnly = name.length > LONG_DECK_NAME;
  return (
    <button
      type="button"
      className="bar-btn min-w-0 shrink gap-2 overflow-hidden border-white/[0.09] bg-white/[0.035] px-2.5 text-ink shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] hover:border-white/14 hover:bg-white/[0.07] max-[1440px]:hidden"
      aria-haspopup="dialog"
      aria-label={tr("Deck stack")}
      aria-description={summary}
      title={`${summary} · ${tr("Every Deck as a stack of cards")} (${switchKeyLabel()})`}
      onClick={onOpenStack}
    >
      {block && (
        <>
          <span
            data-block={block.color}
            aria-hidden
            className="size-1.5 shrink-0 rounded-full bg-[var(--blk)]"
          />
          <span
            data-i18n="server"
            className="max-w-[9rem] shrink-0 truncate font-medium text-ink-2 text-xs"
          >
            {block.name}
          </span>
          <span aria-hidden className="h-3 w-px shrink-0 bg-white/12" />
        </>
      )}
      <span data-i18n="server" className="min-w-0 truncate font-semibold text-ink text-sm">
        {name}
      </span>
      {agents.length > 0 && (
        <span aria-hidden className="ml-0.5 flex shrink-0 items-center gap-1">
          {!compactCountOnly && (
            <span className="hidden items-center gap-1 min-[1600px]:inline-flex">
              {agents.slice(0, DOTS).map((a) => (
                <AgentDot key={a.id} tone={a.tone} />
              ))}
              {agents.length > DOTS && (
                <span className="text-ink-2 text-xs tabular-nums">+{agents.length - DOTS}</span>
              )}
            </span>
          )}
          <span
            className={`text-ink-2 text-xs tabular-nums ${compactCountOnly ? "inline" : "min-[1600px]:hidden"}`}
          >
            {agents.length}
          </span>
        </span>
      )}
      <span aria-hidden className="ml-0.5 inline-grid shrink-0 place-items-center text-ink-2">
        <Icon name="deck" size={14} />
      </span>
    </button>
  );
}
