import {
  type CSSProperties,
  type DragEvent,
  lazy,
  type ReactNode,
  Suspense,
  useRef,
  useState,
} from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { roomCrew } from "../../../shared/crews.ts";
import { CrashBoundary } from "../../crash.tsx";
import { t as tr } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { useRise } from "../../motion.ts";
import { ConfirmDialog, errorText, SkeletonRows } from "../../ui.tsx";
import { ObjectiveChip } from "../objectives/chip.tsx";
import { JobView } from "../projects/job-tile.tsx";
import { findNode, type Projects, useProjects } from "../projects/queries.ts";
import { agentStyle, agentTone, useAgentTones } from "./agent-tone.ts";
import { seen, useNeedsYou } from "./attention.tsx";
import { BRING_MIME, type BringItem, bringBlocked, decodeBring, PROMPT_MIME } from "./bring.ts";
import { deckTitle, useDecks } from "./decks.ts";
import {
  codeLocation,
  dropSide,
  gitLocation,
  isCode,
  isJob,
  isRec,
  isRoom,
  jobEnv,
  MAX_TILES,
  recId,
  type Side,
  TILE_MIME,
  type TileKind,
  tileKind,
} from "./grid-state.ts";
import { usePhone } from "./mobile.tsx";
import { phaseOf, shortPath, TERM_ICON } from "./panel.tsx";
import { useDeck } from "./place.ts";
import {
  openTerminalWindow,
  type TerminalInfo,
  terminalLabel,
  useCloseTerminal,
  useTerminals,
} from "./queries.ts";
import { TurnReplies } from "./turn-replies.tsx";

// One tile of the Deck and what names it: the terminal, git or job view inside its own crash
// boundary, the header that drags it, and the drop zones that split or swap it.

// xterm loads with the first tile, never with the picker; the git view with the first git
// tile, the code view (and its highlighter) with the first code tile.
const TerminalView = lazy(() => import("./window.tsx").then((m) => ({ default: m.TerminalView })));
const GitView = lazy(() => import("../git/tile.tsx").then((m) => ({ default: m.GitView })));
const RecView = lazy(() => import("../transcripts/tile.tsx").then((m) => ({ default: m.RecView })));
const CodeView = lazy(() => import("../code/tile.tsx").then((m) => ({ default: m.CodeView })));
const RoomView = lazy(() =>
  import("../crews/room-tile.tsx").then((m) => ({ default: m.RoomView })),
);
const NO_BRING = tr("this panel takes no tickets or PRs");

export const tileName = (t: TerminalInfo | undefined) =>
  t ? tr("{name} in {path}", { name: terminalLabel(t), path: shortPath(t.cwd) }) : tr("Terminal");

// A panel tile by what it shows: a checkout's git or code by its name in the tree, an env's
// output by the env, a recorded meeting as such.
export function panelName(p: Projects | undefined, id: string) {
  if (isJob(id)) return tr("Output of {env}", { env: jobEnv(id) ?? tr("an environment") });
  if (isRec(id)) return tr("Recorded meeting");
  if (isRoom(id)) return tr("Crew room");
  const location = isCode(id) ? codeLocation(id) : gitLocation(id);
  const name = (location && p && findNode(p, location)?.label) || location || tr("a checkout");
  return isCode(id) ? tr("Code of {name}", { name }) : tr("Git of {name}", { name });
}

// Below 30rem (480px: still two tiles side by side next to the rail and a node at 1280) the
// Deck drops its layout and stacks the tiles in reading order; the container query decides it as the browser lays out, with no measure.
const NARROW_FLOW = "@max-[30rem]:!static @max-[30rem]:!h-auto @max-[30rem]:!w-auto";

// The header a double click maximizes from (tile-header.tsx, window.tsx), and what in it keeps
// its own double click.
const TILE_HEADER = '[data-part="tile-header"]';
const NOT_ON_HEADER = 'button, a, input, select, textarea, [data-part="title"]';

// What a tile dropped on another does, and the part of that tile it will take.
const DROP_TEXT: Record<Side | "center", string> = {
  left: tr("Drop on the left"),
  right: tr("Drop on the right"),
  top: tr("Drop above"),
  bottom: tr("Drop below"),
  center: tr("Drop to swap them"),
};
const DROP_AREA: Record<Side | "center", string> = {
  left: "inset-y-0 left-0 w-1/2",
  right: "inset-y-0 right-0 w-1/2",
  top: "inset-x-0 top-0 h-1/2",
  bottom: "inset-x-0 bottom-0 h-1/2",
  center: "inset-0",
};

// A tile whose view throws shows the Crash inside its own frame; its neighbours keep working.
export const tileBoundary = (view: TileKind, node: ReactNode) => (
  <CrashBoundary
    what={
      {
        git: "Git",
        job: tr("The output"),
        code: tr("The code"),
        room: tr("The room"),
        rec: tr("The meeting"),
        terminal: tr("The terminal"),
      }[view]
    }
  >
    {node}
  </CrashBoundary>
);

// One tile: the terminal itself, numbered for "Move to…", its header carrying the Deck's own
// actions and, dragged, moving the tile. Another tile dropped near an edge splits this one;
// in the middle, they change places. A ticket or a PR dragged from the rail drops here too.
// A git tile is placed the same way and takes no ticket or PR.
export function Tile({
  id,
  n,
  maximized,
  focusSeq,
  dragging,
  style,
  onMax,
  onActive,
  onRemove,
  onOpen,
  onBring,
  onDrop,
  onSwap,
  onDrag,
}: {
  id: string;
  n: number;
  maximized: boolean;
  focusSeq?: number;
  // The tile being moved, so this one refuses a drop of itself.
  dragging: string | null;
  style?: CSSProperties;
  onMax: () => void;
  // The tile took the focus or a pointer press: the Deck's ⌘K tile commands act on it.
  onActive?: () => void;
  // Absent for a tile its Deck must keep: a crew's room in the crew's own Deck.
  onRemove?: () => void;
  onOpen: (t: TerminalInfo) => void;
  onBring: (item: BringItem) => void;
  onDrop: (tile: string, side: Side | "center") => void;
  onSwap: (step: number) => void;
  // Absent while the tile shows alone: there is nowhere to move it.
  onDrag?: (moving: boolean) => void;
}) {
  const tones = useAgentTones();
  const all = useTerminals().data?.terminals ?? [];
  const info = all.find((t) => t.id === id);
  const view = tileKind(id);
  const panel = view !== "terminal";
  const projects = useProjects().data;
  const name = panel ? panelName(projects, id) : tileName(info);
  const blockedFor = (prompt: boolean) => (panel ? NO_BRING : bringBlocked(info, prompt));
  // Enter and leave fire for every child the drag crosses; the depth says when it is out.
  const depth = useRef(0);
  const [over, setOver] = useState<"bring" | "prompt" | Side | "center" | null>(null);
  const blocked = blockedFor(over === "prompt");
  // React bubbles a portal's events through its owner: a drag over the image picker is not
  // over this tile. Files from the system only light the tile: the terminal pastes them.
  const kind = (e: DragEvent) =>
    !(e.currentTarget as Node).contains(e.target as Node)
      ? null
      : e.dataTransfer.types.includes(TILE_MIME)
        ? "tile"
        : e.dataTransfer.types.includes(PROMPT_MIME)
          ? "prompt"
          : e.dataTransfer.types.includes(BRING_MIME)
            ? "bring"
            : e.dataTransfer.types.includes("Files")
              ? "files"
              : null;
  const out = () => {
    depth.current = 0;
    setOver(null);
  };
  const side = (e: DragEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return dropSide(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
  };
  const takesTile = n > 0 && dragging !== id;
  const refused = (over === "bring" || over === "prompt") && blocked;
  const needsYou = useNeedsYou(id);
  // The ring pulses again when the user comes back to the page (web/motion.ts).
  const rise = useRise(needsYou ? 1 : 0);
  const workspace = useDecks().workspace;
  const deck = useDeck();
  const what = {
    git: "Git",
    job: tr("output", { ctx: "tile" }),
    code: tr("code", { ctx: "tile" }),
    rec: tr("meeting", { ctx: "tile" }),
    room: tr("room", { ctx: "tile" }),
    terminal: tr("terminal", { ctx: "tile" }),
  }[view];
  // Chromium cancels a drag whose dragstart changes what lies under the pointer, and the Docks
  // that the move state draws cover the headers of the top row; so the state lands on the next
  // task, and dragend queues behind it to keep the order.
  const drag = onDrag && {
    onDragStart: (e: DragEvent<HTMLElement>) => {
      e.dataTransfer.setData(TILE_MIME, id);
      e.dataTransfer.effectAllowed = "move";
      setTimeout(() => onDrag(true));
    },
    onDragEnd: () => setTimeout(() => onDrag(false)),
  };
  const lead =
    n > 0 ? (
      <button
        type="button"
        className="tile-num"
        aria-label={tr("Move {what} {n}", { what, n })}
        title={tr("Drag the header to move it; ← → swap its place")}
        onKeyDown={(e) => {
          const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
          if (!step) return;
          e.preventDefault();
          onSwap(step);
        }}
      >
        {n}
      </button>
    ) : (
      <span className="tile-num" title={tr("Outside the grid: the deck is full")}>
        ·
      </span>
    );
  // A desktop maximizes with a double click on the header or from ⌘K; "Back to the grid" stays
  // in sight while maximized. The phone's menu keeps Maximize, Move and the separate window.
  const phone = usePhone();
  const maxButton = (maximized || phone) && (
    <button
      type="button"
      className={TERM_ICON}
      aria-label={maximized ? tr("Back to the grid") : tr("Maximize")}
      title={maximized ? tr("Back to the grid") : tr("Maximize")}
      onClick={onMax}
    >
      <Icon name={maximized ? "restore" : "maximize"} size={14} />
    </button>
  );
  // A panel's × takes it off the grid. A terminal's closes it for good, after one question:
  // stopped if it runs, freed, and off the Deck. Taking it off the grid and leaving it running
  // is ⌘K's (tile-commands.ts). A failure keeps the tile and says why.
  const close = useCloseTerminal();
  const [closeError, setCloseError] = useState<string | null>(null);
  const [askClose, setAskClose] = useState<{ ask: string; running: boolean } | null>(null);
  const runClose = (running: boolean) => {
    if (!onRemove) return;
    setCloseError(null);
    close.mutate(
      { id, running },
      {
        onSuccess: onRemove,
        onError: (err) => setCloseError(tr("Could not close: {error}", { error: errorText(err) })),
      },
    );
  };
  const closeTerminal = () => {
    if (!info || !onRemove) return;
    const running = info.state === "running";
    const ask =
      running && info.agent?.state === "working"
        ? tr("Cut the turn and close {name}? The agent stops and the terminal is removed.", {
            name,
          })
        : running
          ? tr("Close {name}? It stops and the terminal is removed.", { name })
          : tr("Close {name}? The terminal is removed.", { name });
    setAskClose({ ask, running });
  };
  const removeButton =
    onRemove &&
    (panel || !info ? (
      <button
        type="button"
        className={TERM_ICON}
        aria-label={tr("Remove {name} from the grid", { name })}
        title={tr("Remove from the grid")}
        onClick={onRemove}
      >
        <Icon name="close" size={14} />
      </button>
    ) : (
      <button
        type="button"
        className={`${TERM_ICON} hover:text-bad`}
        aria-label={tr("Close {name}", { name })}
        title={tr("Close: stops it and removes the terminal")}
        disabled={close.isPending}
        onClick={closeTerminal}
      >
        <Icon name="close" size={14} />
      </button>
    ));
  return (
    <section
      aria-label={name}
      data-harness={
        {
          git: "git",
          job: "env",
          code: "code",
          rec: "rec",
          room: "room",
          terminal: info?.harness,
        }[view]
      }
      {...(view === "git"
        ? { "data-git-tile": gitLocation(id) ?? "" }
        : view === "job"
          ? { "data-job-tile": jobEnv(id) ?? "" }
          : view === "code"
            ? { "data-code-tile": codeLocation(id) ?? "" }
            : view === "rec"
              ? { "data-rec-tile": recId(id) ?? "" }
              : view === "room"
                ? { "data-room-tile": roomCrew(id) ?? "" }
                : { "data-terminal-id": id })}
      style={
        view === "terminal" && info
          ? ({
              ...style,
              "--phase": phaseOf(info).color,
              // The agent's own hue (agent-tone.ts), read by the parts it tints while the tile
              // has the focus: the Terminal/Read button, the question's frame, the composer's ring.
              ...agentStyle(agentTone(info, tones)),
            } as CSSProperties)
          : style
      }
      onPointerDownCapture={() => {
        seen(id);
        onActive?.();
      }}
      onFocusCapture={() => {
        seen(id);
        onActive?.();
      }}
      // A double click on the tile's own header maximizes it, or brings it back to the grid;
      // never on its controls, its title (which renames) or a header the body draws (a diff's).
      onDoubleClick={(e) => {
        const at = e.target as Element;
        const header = at.closest?.(TILE_HEADER);
        if (!header || !e.currentTarget.contains(header)) return;
        if (at.closest(NOT_ON_HEADER)) return;
        window.getSelection()?.removeAllRanges();
        onMax();
      }}
      data-drop={over ? (refused ? "refused" : "ok") : undefined}
      className={`tile group/tile ${NARROW_FLOW} relative min-h-0 overflow-hidden`}
      onDragEnterCapture={(e) => {
        const k = kind(e);
        if (!k) return;
        depth.current += 1;
        if (k === "bring" || k === "files") setOver("bring");
        if (k === "prompt") setOver("prompt");
      }}
      onDragLeaveCapture={(e) => {
        if (!kind(e)) return;
        depth.current -= 1;
        if (depth.current <= 0) out();
      }}
      // Only a drop this tile can take is allowed; xterm's textarea never sees it. A bar
      // button drops even when refused, so the notice says why.
      onDragOverCapture={(e) => {
        const k = kind(e);
        const no = k === "bring" || k === "files" ? blockedFor(false) : null;
        if (!k || no || (k === "tile" && !takesTile) || (k === "prompt" && panel)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = k === "tile" ? "move" : "copy";
        if (k === "tile") setOver(side(e));
      }}
      onDropCapture={(e) => {
        const k = kind(e);
        if (!k) return;
        if (k === "files") return out();
        e.preventDefault();
        e.stopPropagation();
        out();
        if (k === "tile") {
          const tile = e.dataTransfer.getData(TILE_MIME);
          if (tile && takesTile) onDrop(tile, side(e));
          return;
        }
        if (k === "prompt") {
          const item = panel ? null : decodeBring(e.dataTransfer.getData(BRING_MIME));
          if (item && "prompt" in item) onBring(item);
          return;
        }
        const item = blockedFor(false) ? null : decodeBring(e.dataTransfer.getData(BRING_MIME));
        if (item && !("prompt" in item)) onBring(item);
      }}
    >
      {tileBoundary(
        view,
        <Suspense fallback={<SkeletonRows count={1} />}>
          {view === "git" ? (
            <GitView
              location={gitLocation(id)}
              drag={drag}
              lead={lead}
              actions={
                <>
                  {maxButton}
                  {removeButton}
                </>
              }
            />
          ) : view === "code" ? (
            <CodeView
              location={codeLocation(id)}
              drag={drag}
              lead={lead}
              actions={
                <>
                  {maxButton}
                  {removeButton}
                </>
              }
            />
          ) : view === "rec" ? (
            <RecView
              recording={recId(id)}
              drag={drag}
              lead={lead}
              actions={
                <>
                  {maxButton}
                  {removeButton}
                </>
              }
            />
          ) : view === "room" ? (
            <RoomView
              crew={roomCrew(id)}
              drag={drag}
              lead={lead}
              actions={
                <>
                  {maxButton}
                  {removeButton}
                </>
              }
            />
          ) : view === "job" ? (
            <JobView
              env={jobEnv(id)}
              drag={drag}
              lead={lead}
              actions={
                <>
                  {maxButton}
                  {removeButton}
                </>
              }
            />
          ) : (
            <TerminalView
              id={id}
              autoFocus={false}
              maximized={maximized}
              onOpen={onOpen}
              onGone={onRemove}
              focusSeq={focusSeq}
              drag={drag}
              lead={lead}
              overlay={
                info && (
                  <TurnReplies
                    t={info}
                    className="absolute top-2 right-3 z-[5] max-w-[calc(100%-1.5rem)]"
                    // The pills cover the screen's top right: in sight while the turn is unseen,
                    // else on hover or focus (always on touch). The "⋯" stays in sight.
                    pillsClassName={
                      needsYou
                        ? ""
                        : "opacity-0 transition-opacity duration-120 ease-out group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 [@media(hover:none)]:opacity-100"
                    }
                  />
                )
              }
              actions={
                <>
                  {info && info.harness !== "env" && <ObjectiveChip t={info} />}
                  {phone && workspace.decks.length > 1 && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          className={TERM_ICON}
                          aria-label={tr("Move to another deck")}
                          title={tr("Move to another deck")}
                        >
                          <Icon name="deck" size={14} />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {workspace.decks
                          .filter((m) => m.id !== deck?.id)
                          .map((m) => (
                            <DropdownMenuItem
                              key={m.id}
                              disabled={m.ids.length >= MAX_TILES}
                              onSelect={() => deck?.move?.(id, m.id)}
                            >
                              {deckTitle(m, all)}
                              {m.ids.length >= MAX_TILES ? tr(" · full") : ""}
                            </DropdownMenuItem>
                          ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  {phone && (
                    <button
                      type="button"
                      className={TERM_ICON}
                      aria-label={tr("Separate window")}
                      title={tr("Separate window")}
                      onClick={() => openTerminalWindow(id)}
                    >
                      <Icon name="external" size={14} />
                    </button>
                  )}
                </>
              }
              pinned={
                <>
                  {maxButton}
                  {removeButton}
                </>
              }
            />
          )}
        </Suspense>,
      )}
      {closeError && (
        // Under the header, over the screen, as the view's own notices look.
        <div
          role="alert"
          className="absolute inset-x-0 top-9 z-[6] flex items-center gap-3 bg-term-error px-3 py-1.5 text-xs"
        >
          <span className="min-w-0 flex-1">{closeError}</span>
          <button
            type="button"
            className={TERM_ICON}
            aria-label={tr("Dismiss notice")}
            onClick={() => setCloseError(null)}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      )}
      {/* Waiting for the user (attention.tsx): a halo in its phase's colour (a question amber, a
          finished turn green, a failure red), blinking three times, until the tile is clicked or
          focused. It follows the tile's corners (a square ring vanished in them); the
          light outside is the tile's own (tokens.css `.tile:has(> [data-part=attention])`). */}
      {needsYou && (
        <div
          key={rise}
          aria-hidden
          data-part="attention"
          className="pointer-events-none absolute inset-0 z-10 rounded-[inherit] shadow-[inset_0_0_0_2px_var(--phase,var(--warn)),inset_0_0_28px_color-mix(in_oklab,var(--phase,var(--warn))_14%,transparent)] motion-safe:animate-attention"
        />
      )}
      {over === "bring" || over === "prompt" ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-10 grid place-items-center bg-black/30"
        >
          <span className="float-glass rounded-md px-3 py-1.5 font-medium text-ui text-ink">
            {refused
              ? tr("Cannot: {reason}", { reason: String(blocked) })
              : over === "prompt"
                ? tr("Drop to send here")
                : tr("Drop to bring here")}
          </span>
        </div>
      ) : (
        over && (
          <div aria-hidden className="pointer-events-none absolute inset-0 z-10 bg-black/20">
            <div
              className={`absolute ${DROP_AREA[over]} grid place-items-center bg-primary/25 ring-2 ring-primary ring-inset`}
            >
              <span className="float-glass rounded-md px-3 py-1.5 font-medium text-ui text-ink">
                {DROP_TEXT[over]}
              </span>
            </div>
          </div>
        )
      )}
      {askClose && (
        <ConfirmDialog
          title={tr("Close terminal")}
          body={askClose.ask}
          confirmLabel={tr("Close terminal")}
          danger
          onConfirm={() => runClose(askClose.running)}
          onClose={() => setAskClose(null)}
        />
      )}
    </section>
  );
}
