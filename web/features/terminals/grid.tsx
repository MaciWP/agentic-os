import { useNavigate } from "@tanstack/react-router";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../../icons.tsx";
import { PageBar } from "../../page-bar.tsx";
import { useOpen } from "../../ui.tsx";
import { useDeckBridge, usePalette } from "../palette/palette.tsx";
import { RailSources } from "../projects/rail-sources.tsx";
import {
  type BringItem,
  bringBlocked,
  bringErrorText,
  bringLabel,
  bringTo,
  type Target,
} from "./bring.ts";
import { Border, Dock, GAP, PAD, PRESETS, Slot } from "./deck-layout.tsx";
import { Rail } from "./deck-rail.tsx";
import { DeckTabs, useEmptiedDeck } from "./deck-tabs.tsx";
import {
  activeDeck,
  changeDecks,
  type DeckState,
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
  type TerminalInfo,
  terminalLabel,
  useLaunch,
  useTerminals,
} from "./queries.ts";
import { Tile, tileName } from "./tile.tsx";
import { WorkBar } from "./work-bar.tsx";
import { sendIntent, tileIntents, WorkspaceReady } from "./workspace-sync.tsx";

// The route (web/app.tsx) types its search with it.
export type { GridSearch } from "./grid-state.ts";

type Notice = { ok: boolean; text: string };

// The Deck: terminals and panels (git, an env's output) side by side, each live and numbered,
// with a rail that lists the Decks over the projects, whose tickets and PRs drag into a tile. Each named Deck keeps its view in the workspace store; URL intents resolve once.
export function GridPage({ search }: { search: GridSearch }) {
  const navigate = useNavigate();
  const { workspace, saved } = useDecks();
  const ready = useContext(WorkspaceReady);
  const [importNotice, setImportNotice] = useState("");
  const [emptied, setEmptied] = useEmptiedDeck(workspace, ready);
  const narrow = useNarrow();
  // A link that names a terminal, a node or tiles opens Terminals; a narrow screen has no
  // overview. A plain visit returns to the view seen last.
  const bare = Object.values(search).every((v) => v === undefined);
  const intent = search.ids !== undefined || !!search.t || !!search.max || !!search.node;
  const shown = narrow || intent ? undefined : search.view;
  // Where "Back" leads after a Deck opened from an overview, and the tile it opened on.
  const [back, setBack] = useState<Overview | null>(null);
  const [focus, setFocus] = useState<{ deck: string; tile: string } | null>(null);
  // Resolve URL intent against current ownership once per navigation. Tile/layout changes
  // write the store directly and never replay an old URL snapshot.
  useEffect(() => {
    if (!ready) return;
    const before = readDecks();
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
        `Some terminals remain in ${result.omitted.join(", ")}. Open them from the list.`,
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
          : search.view;
    if (intent || view !== search.view || search.deck !== result.workspace.activeId)
      void navigate({
        to: "/terminals",
        search: { deck: result.workspace.activeId, ...(view && { view }) },
        replace: true,
      });
  }, [search, navigate, ready, narrow, bare, intent]);
  // The view in the URL is the one to return to; a plain visit leaves it as it was.
  useEffect(() => {
    if (ready && !narrow && !bare) deckView.set(shown ?? "terminals");
  }, [ready, narrow, bare, shown]);
  // Resolve during render too: direct/legacy links and server-rendered tests show the same
  // view before the canonical URL is written. Resolution is pure.
  if (!ready)
    return (
      <p role="status" className="p-3 text-ink-2">
        Loading the deck…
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
        <p role="alert" className="bg-panel px-3 py-1 text-warn text-[12px]">
          The panel layout will not be saved on reload: local storage is not available.
        </p>
      )}
      {importNotice && (
        <p role="status" className="bg-panel px-3 py-1 text-[12px] text-ink-2">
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
  const [focus, setFocus] = useState({ id: focusTile ?? "", seq: focusTile ? 1 : 0 });
  // biome-ignore lint/correctness/useExhaustiveDependencies: taken once, on mount
  useEffect(() => {
    if (focusTile) onFocusTaken();
  }, []);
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
  const maximise = (tile?: string) => changeDecks((s) => updateDeck(s, current.id, { max: tile }));
  const remove = (id: string) =>
    sendIntent({ kind: "remove", deck: current.id, tile: id }, (s) =>
      updateDeck(s, current.id, {
        ids: activeDeck(s, current.id).ids.filter((x) => x !== id),
        max: max === id ? undefined : max,
      }),
    );
  const openTile = (id: string) => {
    const before = readDecks();
    const local = (s: Workspace) => openInDeck(s, id, current.id);
    const target = activeDeck(local(before));
    // A tile already in a Deck opens there; a full Deck shows it alone, outside the grid.
    const joins = target.ids.includes(id) && !activeDeck(before, target.id).ids.includes(id);
    const next = joins
      ? sendIntent({ kind: "add", deck: target.id, tile: id }, local)
      : changeDecks(local);
    select(next.activeId);
    if (!activeDeck(next).ids.includes(id))
      setNotice({
        ok: true,
        text: `The deck is full (${MAX_TILES} panels): it shows alone, outside the grid.`,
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
      return setNotice({ ok: false, text: `Could not bring ${what} to ${to}: ${blocked}.` });
    try {
      await bringTo(id, item);
      setNotice({
        ok: true,
        text: prompt
          ? `${what} → ${to}. Sent.`
          : `${what} → ${to}. Check the text and press Enter in the terminal.`,
      });
      setFocus((f) => ({ id, seq: f.seq + 1 }));
    } catch (err) {
      setNotice({ ok: false, text: `Could not bring ${what} to ${to}: ${bringErrorText(err)}.` });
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
    xs.map((x) => (isSlot(x) ? "slot" : order.indexOf(x) + 1)).join(" · ");
  const presets = (vertical: boolean) =>
    order.length >= 2 &&
    !max && (
      <fieldset aria-label="Layout" className={`flex gap-0.5 ${vertical ? "flex-col" : ""}`}>
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className="btn-ghost justify-center"
            aria-label={`Layout: ${p.label}`}
            title={`Layout: ${p.label}`}
            onClick={() => commit(preset(p.id, order))}
          >
            <Icon name={p.icon} size={14} />
          </button>
        ))}
      </fieldset>
    );
  const deck = { id: current.id, ids, max, node: search.node, open, openTile, move };
  useDeckBridge({ targets, bring: (id, item) => void bring(id, item), open });

  const launchClaude = () => void claude.launch(() => createTerminal("claude", "scratch"));
  const claudeButton = (
    <button
      type="button"
      className="btn-ghost shrink-0 gap-1"
      disabled={claude.pending}
      title="Claude in the free folder, with no project chosen"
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
          listShown={picking}
          onOpenTerminal={openTile}
          bar={
            <PageBar>
              <h1 className="font-semibold">Deck</h1>
              <ViewSwitch view="terminals" onView={onView} />
              {back && (
                <button
                  type="button"
                  className="btn-ghost shrink-0 gap-1"
                  onClick={() => onView(back)}
                >
                  <Icon name="undo" size={14} />
                  Back to {viewName(back)}
                </button>
              )}
              <WorkBar />
              <p
                role="status"
                className={`min-w-0 max-w-[40%] shrink truncate text-[12px] ${claude.error || notice?.ok === false ? "text-bad" : "text-ink-2"}`}
                title={claude.error ?? notice?.text}
              >
                {claude.error ? `Could not open Claude: ${claude.error}` : notice?.text}
              </p>
              {claudeButton}
            </PageBar>
          }
          rail={({ body, count, waits }) => (
            // The rail sits beside the tiles and takes its room from them, so nothing covers a
            // tile. The app is used on a desktop: below md there is no rail.
            <Rail
              id="grid-picker"
              label="Decks and projects"
              name="the rail"
              open={picking}
              onToggle={togglePicking}
              head={
                <h2 className="flex items-center gap-1.5 px-1 font-semibold text-[12px]">
                  Decks
                  <span className="font-normal text-[11px] text-ink-2 tabular-nums">{count}</span>
                  {waits > 0 && (
                    <span className="sr-only">
                      {waits} {waits === 1 ? "needs" : "need"} you
                    </span>
                  )}
                </h2>
              }
              tools={presets}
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
              Panel
              <select
                aria-label="Visible panel"
                value={mobileSelected ?? ""}
                onChange={(e) => {
                  changeDecks((s) => updateDeck(s, current.id, { mobileId: e.target.value }));
                  if (max) maximise(undefined);
                }}
                className="min-h-11 min-w-0 flex-1 rounded border border-line bg-panel px-2"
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
            className="@container relative grid min-h-0 min-w-0 flex-1 auto-rows-fr gap-3 overflow-y-auto p-3 md:auto-rows-fr"
          >
            {shown.length === 0 ? (
              <div className="space-y-1 text-[12px] text-ink-2">
                <p className="font-medium text-[13px] text-ink">This deck is empty</p>
                <p>
                  Open a terminal with a project's "+" or with "+ Claude", and drag a ticket or a PR
                  onto it.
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
                    onRemove={() => remove(id)}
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
                label={`${g.axis === "x" ? "Width" : "Height"} between terminals ${nums(g.pair[0])} and ${nums(g.pair[1])}`}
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
