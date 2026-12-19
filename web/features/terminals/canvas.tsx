import {
  type FocusEvent,
  Fragment,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Tip } from "@/components/ui/tooltip";

import type { CanvasNote } from "../../../shared/notes.ts";
import type { CanvasPoint } from "../../../shared/workspace.ts";
import { errorDetail } from "../../api.ts";
import { plural, t as tr } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { isNextKey, typingIn } from "../../keys.ts";
import { useStore } from "../../store.ts";
import { alerts } from "../alerts/alerts.ts";
import { looked } from "../alerts/signals.tsx";
import { useCrews } from "../crews/queries.ts";
import { useDeckCommands, useLaunchHere } from "../palette/palette.tsx";
import { useGiveAgentTones } from "./agent-tone.ts";
import { arrowFocus } from "./arrow-focus.ts";
import { pruneDrafts } from "./ask-panel.tsx";
import {
  camera,
  cameraTarget,
  canvasRow,
  focusOn,
  follow,
  following,
  moveCamera,
} from "./canvas-camera.ts";
import { Card, Frame, focusCard } from "./canvas-card.tsx";
import { CardControls, EdgeMarkers, FOCUSABLE } from "./canvas-controls.tsx";
import { DecisionBody } from "./canvas-decision.tsx";
import {
  ARROWS,
  arrangeAll,
  canvasUndo,
  commit,
  DRAG_START_PX,
  type Drag,
  dropOf,
  frameAt,
  KEY_STEP,
  SNAP_PX,
  shifted,
  snapped,
  undoLast,
} from "./canvas-drag.ts";
import { ExpandedCard, openSize } from "./canvas-expanded.tsx";
import { GroupBar } from "./canvas-group.tsx";
import {
  type Landing,
  type LaunchSeed,
  land,
  landingAt,
  launches,
  seedOf,
} from "./canvas-launch.ts";
import {
  around,
  type Camera,
  type CanvasBand,
  canvasLayout,
  clampZoom,
  detailAt,
  fitBox,
  fitReadable,
  keepInView,
  keepPlace,
  NOTE,
  nearestMiddle,
  offscreen,
  panelAt,
  reveal,
  rowFor,
  wheelPixels,
  wheelZoom,
  zoomAt,
} from "./canvas-layout.ts";
import { CanvasLinks, Legend, useLinks } from "./canvas-links.tsx";
import { NewNoteDialog, NoteCard } from "./canvas-note.tsx";
import {
  awaitFirst,
  firstMessages,
  forgetFirst,
  noteLanding,
  notePoint,
  sendFirstMessages,
  summaryLanding,
  useNoteActions,
  useNotes,
} from "./canvas-notes.ts";
import { useCardPanel } from "./canvas-panel.ts";
import {
  canvasGroups,
  clearSelection,
  type GroupKey,
  isGroupKey,
  keepGroup,
  lassoed,
  sameQuestions,
  selection,
  selectOnly,
  toggleSelected,
} from "./canvas-selection.ts";
import { useCanvasVoice, VoiceStatus } from "./canvas-voice.tsx";
import { useSettled } from "./canvas-wait.ts";
import { decides, decisionList, nextAfter, stepFrom } from "./decisions.ts";
import { byBlock } from "./deck-blocks.ts";
import { type DeckSummary, withCrewWaits } from "./deck-view.tsx";
import { readDecks, type Workspace } from "./decks.ts";
import { isPanel } from "./grid-state.ts";
import { sendPrompt } from "./group-send.ts";
import { LaunchDialog } from "./launch-dialog.tsx";
import { rowText, shortPath, WAIT_KINDS, waitCount } from "./panel.tsx";
import { kindLabel, type TerminalInfo, useTerminals } from "./queries.ts";
import { kinOf } from "./relations.ts";

const STEP = 1.25;
// The same group number twice within this many ms brings the group into sight.
const AGAIN_MS = 500;

// Every terminal of every Deck as a card on one canvas: a band per block, a frame per Deck.
// Drag the background to move, ⌘ or a pinch with the wheel to zoom, ⇧1 to fit everything, ⇧2
// the selection (or the focused card), ⇧0 to 100 %.
// The cards are text, never live terminals: a page holds only so many.
export function Canvas({
  summaries,
  workspace,
  terminals,
  waiting,
  placeOf,
  onOpen,
}: {
  summaries: DeckSummary[];
  workspace: Workspace;
  terminals: TerminalInfo[];
  waiting: ReadonlySet<string>;
  placeOf: Map<string, { label: string }>;
  onOpen: (deck: string, tile?: string) => void;
}) {
  const bands = byBlock(summaries, workspace);
  const byId = new Map(terminals.map((t) => [t.id, t]));
  const crewsRead = useCrews();
  // A new agent takes its hue the first time a browser shows it, here as on the rail.
  useGiveAgentTones(crewsRead.data, terminals);
  // The agents that wait on the user's decision. Each card grows to answer there once
  // the wait has lasted the Canvas's margin, or at once when its hook brought what it asks;
  // it shrinks as soon as the agent carries on.
  const decidingKey = terminals
    .filter(decides)
    .map((t) => t.id)
    .join("\n");
  const deciding = useMemo(
    () => new Set(decidingKey ? decidingKey.split("\n") : []),
    [decidingKey],
  );
  const decidedLong = useSettled(deciding);
  const grownKey = [...deciding]
    .filter((id) => decidedLong.has(id) || byId.get(id)?.agent?.ask !== undefined)
    .sort()
    .join("\n");
  const grown = useMemo(() => new Set(grownKey ? grownKey.split("\n") : []), [grownKey]);
  const input: CanvasBand[] = bands.map((b) => ({
    key: b.key,
    decks: b.items.map((v) => {
      const cards = v.deck.ids.filter((id) => !isPanel(id) && byId.has(id));
      const wide = cards.filter((id) => grown.has(id));
      return {
        id: v.deck.id,
        cards,
        ...(v.deck.at && { at: v.deck.at }),
        ...(v.deck.pos && { pos: v.deck.pos }),
        ...(wide.length && { wide }),
      };
    }),
  }));
  // The same shape keeps the same layout object, so a card whose place did not change keeps
  // its rect and is not drawn again (Card is memoised).
  const shape = JSON.stringify(input);
  // The bands wrap at the room the Canvas had when it first opened in this tab, or when it was
  // last arranged, never on a resize, which would move every card under the pointer.
  // ponytail: kept per tab, not with the arrangement; save it in the workspace if another device
  // or a reload should keep a wider row.
  const row = useStore(canvasRow);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shape` is `input`, serialised.
  const placed = useMemo(() => canvasLayout(input, row ?? undefined), [shape, row]);
  // A card or a frame being moved shows where it would land; everything else keeps its rect.
  const [dragging, setDragging] = useState<Drag | null>(null);
  const layout = useMemo(() => shifted(placed, dragging), [placed, dragging]);
  const rects = new Map(layout.cards.map((c) => [c.id, c]));
  // What the last action said, and how to take it back when it can be.
  const [notice, setNotice] = useState<{ text: string; undo?: () => void }>({ text: "" });
  const moveNotice = notice.text;
  const setMoveNotice = useCallback((text: string) => setNotice({ text }), []);
  // A launch waiting in its dialog, and where the new terminal lands.
  // Counts the launches this view began, so each has its own dialog (never reset).
  const launchCount = useRef(0);
  const [launching, setLaunching] = useState<{
    seed: LaunchSeed;
    landing: Landing;
    n: number;
  } | null>(null);
  // A ticket, a PR or a place dragged over the Canvas.
  const [dropping, setDropping] = useState(false);
  // The notes, and a new one's place while its text is asked for.
  const notes = useNotes();
  const noteActions = useNoteActions();
  const [noting, setNoting] = useState<CanvasPoint | null>(null);
  // A note's text put in the group bar's prompt line, and the note it came from.
  const [fill, setFill] = useState<{ text: string; n: number; note: string } | null>(null);
  const [summarizingIds, setSummarizingIds] = useState<ReadonlySet<string>>(new Set());
  // Where each running summary will land, by terminal.
  const summaryPlaces = useRef(new Map<string, Pick<CanvasNote, "deck" | "x" | "y">>());
  const firsts = useStore(firstMessages);
  const links = useLinks(terminals, new Set(rects.keys()));
  // Each card's lines in words, worked out once per change of the lines or the cards, not on
  // every frame the camera moves.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `rects` and `byId` follow `placed` and `terminals`; a drag moves rects, not lines.
  const kin = useMemo(() => {
    const out = new Map<string, string>();
    for (const id of rects.keys()) {
      const k = kinOf(links.edges, id);
      const off = links.edges.filter(
        (e) => e.kind === "spawn" && e.from === id && !rects.has(e.to),
      );
      const parent = k.parent && byId.get(k.parent);
      const text = [
        k.runs > 0 &&
          (off.length
            ? tr("Runs {n}, {off} off canvas", { n: k.runs, off: off.length })
            : tr("Runs {n}", { n: k.runs })),
        parent && tr("from {name}", { name: rowText(parent) }),
      ]
        .filter(Boolean)
        .join(" · ");
      if (text) out.set(id, text);
    }
    return out;
  }, [links.edges, placed, terminals]);
  const viewport = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const kept = useStore(camera);
  const view = kept ?? fitReadable(layout, size);
  // What the native listeners read: the camera in effect now.
  const now = useRef({ view, layout, size, grown });
  now.current = { view, layout, size, grown };

  // The cards picked for the group bar: only those on the Canvas count.
  const selectedIds = useStore(selection);
  const picked = [...selectedIds].flatMap((id) => (rects.has(id) ? (byId.get(id) ?? []) : []));
  // A note's text waits in the group bar only while cards are picked (the selection, not the
  // cards on screen now, which a refetch can empty for a moment).
  if (fill && !selectedIds.size) setFill(null);
  const nameOf = (id: string) => {
    const t = byId.get(id);
    return t ? rowText(t) : tr("a terminal no longer here");
  };
  // A card that left the Canvas leaves the selection too, so no action reaches it unseen.
  useEffect(() => {
    const on = new Set(placed.cards.map((c) => c.id));
    selection.update((s) =>
      [...s].every((id) => on.has(id)) ? s : new Set([...s].filter((id) => on.has(id))),
    );
  }, [placed]);
  // The group bar's prompt line, and whether anything was picked (to say it was cleared).
  const promptLine = useRef<HTMLInputElement>(null);
  const everPicked = useRef(false);
  everPicked.current ||= picked.length > 0;
  // Clearing from the bar takes the focus with it: it goes to the first card the bar held.
  const clearPicked = () => {
    const first = picked[0]?.id;
    const onCard =
      document.activeElement instanceof HTMLElement && document.activeElement.dataset.card;
    clearSelection();
    if (first && !onCard) focusCard(first, viewport.current);
  };
  // A lasso being drawn, in the viewport's pixels.
  const [lasso, setLasso] = useState<{
    a: { x: number; y: number };
    b: { x: number; y: number };
  } | null>(null);
  // The last group picked and when: the same number again soon after brings it into sight.
  const lastPick = useRef({ n: "", at: 0 });
  const pickGroup = (n: GroupKey) => {
    const ids = (canvasGroups.get()[n] ?? []).filter((id) => rects.has(id));
    if (!ids.length)
      return setMoveNotice(
        tr("Group {n} has no card on the Canvas: Alt+{n} keeps the selection as group {n}.", { n }),
      );
    selectOnly(ids);
    setMoveNotice("");
    const again = lastPick.current.n === n && performance.now() - lastPick.current.at < AGAIN_MS;
    lastPick.current = { n, at: performance.now() };
    const box = around(ids.flatMap((id) => rects.get(id) ?? []));
    if (!again || !box) return;
    moveCamera(keepInView(view, box, size));
  };
  const keepAs = (n: GroupKey) => {
    if (!picked.length)
      return setMoveNotice(tr("Pick cards first: a lasso with Shift, or S on a card."));
    const kept = keepGroup(
      n,
      picked.map((t) => t.id),
    );
    setMoveNotice(
      kept
        ? plural(
            picked.length,
            {
              one: "Group {g} holds {n} card: press {g} to pick it again.",
              other: "Group {g} holds {n} cards: press {g} to pick it again.",
            },
            { g: n },
          )
        : tr("Group {n} holds them until the page reloads: the browser did not keep it.", { n }),
    );
  };
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const read = () => {
      setSize({ w: el.clientWidth, h: el.clientHeight });
      if (el.clientWidth > 0 && canvasRow.get() === null) canvasRow.set(rowFor(el.clientWidth));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // React's wheel listener is passive: the page would zoom or scroll instead of the canvas.
  // A pinch arrives as a wheel with ctrlKey.
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      // What scrolls inside an open card or a card's controls scrolls there, and a decision's
      // answer while it has more to show; a pinch still zooms.
      const at = e.target as HTMLElement;
      if (!e.ctrlKey && !e.metaKey && (at.closest("[data-no-pan]") || scrollsUnder(at))) return;
      e.preventDefault();
      const c = now.current.view;
      const r = el.getBoundingClientRect();
      const dx = wheelPixels(e.deltaX, e.deltaMode, r.width);
      const dy = wheelPixels(e.deltaY, e.deltaMode, r.height);
      moveCamera(
        e.ctrlKey || e.metaKey
          ? zoomAt(c, c.z * wheelZoom(dy), e.clientX - r.left, e.clientY - r.top)
          : { ...c, x: c.x - dx, y: c.y - dy },
      );
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  // The user's own moves of the camera: each ends a follow.
  const zoomBy = (factor: number) => {
    moveCamera(zoomAt(view, clampZoom(view.z * factor), size.w / 2, size.h / 2));
  };
  // Every card in sight (⇧1), even below 1:1; the Canvas opens at 1:1 instead (fitReadable).
  const fitAll = () => {
    const box = around(layout.frames);
    if (box) moveCamera(fitBox(box, size));
  };
  // The selection, else the focused card, else the one whose panel is open.
  const fitPicked = () => {
    const one = (document.activeElement as HTMLElement | null)?.dataset.card ?? panel.open?.id;
    const ids = picked.length ? picked.map((t) => t.id) : one ? [one] : [];
    const box = around(ids.flatMap((id) => rects.get(id) ?? []));
    if (box) moveCamera(fitBox(box, size));
    else setMoveNotice(tr("Nothing to fit: select cards or focus one first."));
  };
  const rectOf = (el: HTMLElement) => {
    const id = el.dataset.card ?? el.dataset.frame;
    return (
      layout.cards.find((c) => c.id === el.dataset.card) ??
      layout.frames.find((f) => f.id === id) ??
      null
    );
  };
  // A card reached by the keyboard comes into sight by moving the camera, never by the
  // browser scrolling the viewport (which would shift everything under the camera).
  const bringIn = (el: HTMLElement) => {
    const noteId = el.closest<HTMLElement>("[data-note]")?.dataset.note;
    const note = noteId && notes.data?.notes.find((n) => n.id === noteId);
    const at = note && notePoint(note, layout.frames);
    const r = at ? { ...at, w: NOTE.w, h: NOTE.h } : rectOf(el);
    if (!r) return;
    // A frame shows by its head; a card or a note whole.
    const next = reveal(view, el.dataset.frame ? { ...r, h: 36 } : r, size);
    // Moving the camera to another card ends a follow; a card already in sight keeps it.
    if (next === view) return;
    moveCamera(next);
  };
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    // What is typed into a card's field is the field's, never a zoom or a move. A dialog the
    // Canvas opens sits in a portal: its keys reach here through React, and are its own. A key
    // a control inside already took (an option's digit, the changes' J and K) is its own too.
    if (e.defaultPrevented || typingIn(e.target) || !e.currentTarget.contains(e.target as Node))
      return;
    if (e.shiftKey && e.code === "Digit1") {
      e.preventDefault();
      return fitAll();
    }
    if (e.shiftKey && e.code === "Digit2") {
      e.preventDefault();
      return fitPicked();
    }
    if (e.shiftKey && e.code === "Digit0") {
      e.preventDefault();
      return moveCamera(zoomAt(view, 1, size.w / 2, size.h / 2));
    }
    // Esc closes the open card first (its focus may be back on the card it covers), then
    // ends a follow.
    if (e.key === "Escape" && expanded) {
      e.preventDefault();
      return collapse(expanded);
    }
    if (e.key === "Escape" && following.get()) {
      e.preventDefault();
      return follow(null);
    }
    if (e.key === "Escape" && picked.length) {
      e.preventDefault();
      return clearPicked();
    }
    // Last, the open panel: a focused card always has one, so it would take every first Esc.
    if (e.key === "Escape" && panel.open) {
      e.preventDefault();
      return panel.close();
    }
    const plain = !e.metaKey && !e.ctrlKey && !e.shiftKey;
    // Tab from a card goes into its panel, which sits apart, after the canvas: to its text
    // field when it has one (the prompt line), else to its first control.
    const cardId = (e.target as HTMLElement).dataset.card;
    if (e.key === "Tab" && plain && !e.altKey && cardId) {
      const box = viewport.current?.querySelector(`[data-controls="${CSS.escape(cardId)}"]`);
      const first =
        box?.querySelector<HTMLElement>("input, textarea") ??
        box?.querySelector<HTMLElement>(FOCUSABLE);
      if (first) {
        e.preventDefault();
        return first.focus({ preventScroll: true });
      }
    }
    // J and K: the next or the previous decision, newest first, from the one the focus is on.
    const k = e.key;
    if (
      plain &&
      !e.altKey &&
      (k === "j" || k === "k") &&
      !(e.target as HTMLElement).closest("[data-expanded]")
    ) {
      e.preventDefault();
      if (!asking.length) return setMoveNotice(tr("Nothing waits on your decision."));
      const on = (e.target as HTMLElement).closest<HTMLElement>("[data-card],[data-controls]");
      const id = stepFrom(
        asking,
        on?.dataset.card ?? on?.dataset.controls ?? null,
        k === "j" ? 1 : -1,
      );
      if (id) toDecision(id);
      return;
    }
    // S on a focused card puts it in the selection or takes it out (Space opens it).
    if (
      plain &&
      !e.altKey &&
      e.key.toLowerCase() === "s" &&
      (e.target as HTMLElement).dataset.card
    ) {
      e.preventDefault();
      return toggleSelected((e.target as HTMLElement).dataset.card ?? "");
    }
    // N picks numbered group N again, N twice brings it into sight; Alt+N keeps the selection
    // as group N (Ctrl+N changes tabs in Chrome on the PC). By the key's place: Alt changes
    // the character on a Mac.
    const n = e.code.match(/^Digit([1-9])$/)?.[1];
    if (plain && n && isGroupKey(n)) {
      e.preventDefault();
      return e.altKey ? keepAs(n) : pickGroup(n);
    }
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      return zoomBy(STEP);
    }
    if (e.key === "-") {
      e.preventDefault();
      return zoomBy(1 / STEP);
    }
    // Shift+arrows move the focused card or frame a step; the place goes when the key is let go.
    const el = e.target as HTMLElement;
    const item = el.dataset.card ?? el.dataset.frame;
    const step = ARROWS[e.key];
    if (e.shiftKey && step && item) {
      e.preventDefault();
      const kind = el.dataset.card ? "card" : "frame";
      const d: Drag =
        dragging && dragging.id === item
          ? {
              ...dragging,
              dx: dragging.dx + step[0] * KEY_STEP,
              dy: dragging.dy + step[1] * KEY_STEP,
            }
          : { kind, id: item, dx: step[0] * KEY_STEP, dy: step[1] * KEY_STEP };
      setDragging(d);
      // The camera stays put (a fitted one would refit on the drop) and follows what moves.
      const r = shifted(placed, d)[kind === "card" ? "cards" : "frames"].find((x) => x.id === item);
      const next = r ? reveal(view, kind === "card" ? r : { ...r, h: 36 }, size) : view;
      if (next !== view) follow(null);
      camera.set(next);
      return;
    }
    arrowFocus(e, "[data-card],[data-frame]", (el) => {
      el.focus({ preventScroll: true });
      bringIn(el);
    });
  };
  const focused = (e: FocusEvent<HTMLElement>) => {
    const el = viewport.current;
    if (el) el.scrollTo(0, 0);
    bringIn(e.target as HTMLElement);
  };

  // Dragging the background moves the camera.
  const drag = useRef<{ x: number; y: number; from: Camera } | null>(null);
  // Pressing a card or a frame's title may become a move of it, past DRAG_START_PX; until
  // then it is a click. The pointer is captured only once it moves, or the click would land
  // on the Canvas instead of the button.
  const grab = useRef<{
    kind: Drag["kind"];
    id: string;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const justMoved = useRef(false);
  // Keys pressed during a move: their release is taken too, or a button would click on it.
  const swallowed = useRef(new Set<string>());
  const down = (e: PointerEvent<HTMLElement>) => {
    // A press in a dialog the Canvas opened (a portal) is the dialog's, never a pan or a lasso.
    if (!e.currentTarget.contains(e.target as Node)) return;
    // A move cancelled with Esc leaves no click behind to swallow: the next press starts clean.
    justMoved.current = false;
    const el = e.target as HTMLElement;
    const item = el.closest<HTMLElement>("[data-card],[data-frame]");
    if (e.button === 0 && item && !el.closest("[data-no-pan]")) {
      const kind = item.dataset.card ? "card" : "frame";
      const id = item.dataset.card ?? item.dataset.frame ?? "";
      grab.current = { kind, id, x: e.clientX, y: e.clientY, moved: false };
      return;
    }
    if (e.button !== 0 || el.closest(NO_PAN)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    // Shift: a lasso picks the cards it touches; without it, the press moves the camera.
    if (e.shiftKey) {
      const at = inViewport(e);
      setLasso({ a: at, b: at });
      return;
    }
    drag.current = { x: e.clientX, y: e.clientY, from: view };
  };
  const inViewport = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const toCanvas = (p: { x: number; y: number }) => ({
    x: (p.x - view.x) / view.z,
    y: (p.y - view.y) / view.z,
  });
  // The launch dialog for `seed`, landing at `p` (canvas units): in the Deck there, or in a new
  // one on the background. A full Deck says so first, so nothing launches to be left out.
  const launchAt = (seed: LaunchSeed, p: { x: number; y: number }) => {
    const decks = readDecks().decks;
    const landing = landingAt(
      layout.frames,
      p,
      (id) => decks.find((m) => m.id === id)?.ids.length ?? 0,
    );
    if ("refused" in landing) return setMoveNotice(landing.refused);
    setMoveNotice("");
    launchCount.current += 1;
    setLaunching({ seed, landing, n: launchCount.current });
  };
  // A note let go on a card is that card's prompt (the note goes once it is sent); anywhere
  // else it stays where it was let go.
  const failed = (e: unknown) => setMoveNotice(errorDetail(e as Error));
  const dropNote = (note: CanvasNote, to: CanvasPoint, pointer: CanvasPoint | null) => {
    // A note whose first message is on its way only moves: it is not sent twice.
    const first = firstMessages.get()[note.id];
    const card = pointer && first?.state !== "sending" && frameAt(layout.cards, pointer);
    if (!card)
      return noteActions.move(note.id, noteLanding(layout.frames, to, pointer ?? to)).catch(failed);
    // Sent by hand, it no longer waits for the agent it was launched with.
    if (first) forgetFirst(note.id);
    const t = byId.get(card.id);
    return sendPrompt(t ? [t] : [], note.text)
      .then(async ({ sent, skipped }) => {
        if (!sent.length)
          return setMoveNotice(
            tr("Not sent to {name}: {reason}.", {
              name: nameOf(card.id),
              reason: skipped[0]?.reason ?? tr("the terminal no longer exists"),
            }),
          );
        await noteActions.remove(note.id);
        setMoveNotice(tr("Note sent to {name}.", { name: nameOf(card.id) }));
      })
      .catch(failed);
  };
  // «Summarize»: a cheap model reads the agent's conversation; its summary lands as a note
  // beside the card's Deck (summaryLanding), at the place fixed when it was asked. One at a time
  // per card; the server refuses what it cannot summarize.
  const summarizeAgent = (id: string) => {
    if (summarizingIds.has(id)) return;
    // Summaries still running keep their places too, or two asked together would share one.
    const running = [...summaryPlaces.current].map(([n, p]) => ({ id: n, text: "", ...p }));
    const place = summaryLanding(layout, id, [...(notes.data?.notes ?? []), ...running]);
    if (!place) return;
    const done = (on: boolean) => {
      if (on) summaryPlaces.current.set(id, place);
      else summaryPlaces.current.delete(id);
      setSummarizingIds((s) => {
        const n = new Set(s);
        if (on) n.add(id);
        else n.delete(id);
        return n;
      });
    };
    done(true);
    noteActions
      .summarize(id, { id: crypto.randomUUID(), ...place })
      .then(() => setMoveNotice(tr("The summary of {name} is a note now.", { name: nameOf(id) })))
      .catch(failed)
      .finally(() => done(false));
  };
  // A note launched: the dialog, landing where the note is; its text goes once the agent is free.
  const launchNote = (note: CanvasNote) => {
    const p = notePoint(note, layout.frames);
    if (p) launchAt({ note: { id: note.id, text: note.text } }, p);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: the actions are the same calls on every render.
  useEffect(() => {
    if (!notes.data || !Object.keys(firsts).length) return;
    void sendFirstMessages(terminals, notes.data.notes, noteActions.remove).catch(failed);
  }, [terminals, firsts, notes.data]);
  const moveTo = (e: PointerEvent<HTMLElement>) => {
    if (lasso) {
      const b = inViewport(e);
      setLasso((l) => l && { ...l, b });
      return;
    }
    const g = grab.current;
    if (g) {
      const dx = e.clientX - g.x;
      const dy = e.clientY - g.y;
      if (!g.moved && Math.hypot(dx, dy) < DRAG_START_PX) return;
      if (!g.moved) {
        g.moved = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        // A fitted camera would refit to the grown Canvas on the drop and jump: it stays put.
        camera.set(view);
      }
      const d: Drag = { kind: g.kind, id: g.id, dx: dx / view.z, dy: dy / view.z };
      // Alt held: no snapping.
      setDragging(e.altKey ? d : snapped(placed, d, SNAP_PX / view.z));
      return;
    }
    const d = drag.current;
    if (!d) return;
    moveCamera({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
  };

  // During a move by pointer no key opens what is being moved, and Esc cancels it: back where
  // it was, nothing sent. On the window: a press does not always move the focus to the Canvas.
  useEffect(() => {
    const onDown = (e: globalThis.KeyboardEvent) => {
      if (!grab.current?.moved || ![" ", "Enter", "Escape"].includes(e.key)) return;
      swallowed.current.add(e.key);
      e.preventDefault();
      e.stopPropagation();
      if (e.key !== "Escape") return;
      grab.current = null;
      justMoved.current = true;
      setDragging(null);
    };
    const onUp = (e: globalThis.KeyboardEvent) => {
      if (!swallowed.current.delete(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
    return () => {
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
    };
  }, []);

  // A card asked for from outside (the palette, the next one waiting) comes into sight.
  const target = useStore(cameraTarget);
  // Asked before the Canvas measured itself: it waits for its size, or the card would land
  // off screen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the size is read through `now`; it is listed to run again once known.
  useEffect(() => {
    const { view: c, layout: l, size: s, grown: g } = now.current;
    if (!target || s.w === 0) return;
    const r = l.cards.find((card) => card.id === target);
    if (r && g.has(target)) {
      // A decision: whole in sight and the keyboard on its answer.
      moveCamera(fitBox(r, s));
      answerNext.current = target;
    } else if (r) {
      moveCamera(reveal(c, r, s));
      // The keyboard lands on it too, so Enter opens it and Tab reaches its controls.
      focusCard(target, viewport.current);
    } else setMoveNotice(tr("{name} is not on the Canvas.", { name: nameOf(target) }));
    cameraTarget.set(null);
  }, [target, size.w, size.h]);
  // Following a card: the camera keeps it and the cards it launched in sight, zooming out
  // when they no longer fit. A card that left the Canvas ends the follow.
  const followed = useStore(following);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the camera is read through `now`; the layout, the lines and the size are listed to follow again when they change, never mid-drag.
  useEffect(() => {
    if (!followed) return;
    const { view: c, layout: l, size: s } = now.current;
    if (s.w === 0) return;
    const kids = new Set(
      links.edges.filter((e) => e.kind === "spawn" && e.from === followed).map((e) => e.to),
    );
    const box = around(l.cards.filter((r) => r.id === followed || kids.has(r.id)));
    if (!box || !l.cards.some((r) => r.id === followed)) return follow(null);
    camera.set(keepInView(c, box, s));
  }, [followed, placed, links.edges, size.w, size.h]);

  // A card that grows or shrinks never moves what the user looks at. The card the focus
  // is on (else the one nearest the middle) keeps its place on screen; a fitted camera stays
  // at the fit it had, and keeps it until ⇧1. Not while a card is dragged or followed.
  const lastIn = useRef<string | null>(null);
  // Whether the focus was on the Canvas when the layout last changed: only then is it put back.
  const focusWasIn = useRef(false);
  const before = useRef({ placed, grownKey });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the grown set changes `placed`; the rest is read through refs.
  useLayoutEffect(() => {
    const prev = before.current;
    before.current = { placed, grownKey };
    const wasIn = focusWasIn.current;
    focusWasIn.current = !!viewport.current?.contains(document.activeElement);
    if (prev.grownKey === grownKey || prev.placed === placed) return;
    // A jump to a card that shrank meanwhile is dropped: it has no answer to focus.
    if (answerNext.current && !grown.has(answerNext.current)) answerNext.current = null;
    // A card shrunk under the focus: back to its head, or the Canvas keys go dead.
    const focusAt = document.activeElement;
    if (wasIn && (!focusAt || focusAt === document.body) && lastIn.current) {
      focusCard(lastIn.current, viewport.current);
      focusWasIn.current = true;
    }
    const s = now.current.size;
    if (s.w === 0 || grab.current?.moved || following.get()) return;
    const c = camera.get() ?? fitReadable(prev.placed, s);
    const on = viewport.current?.contains(document.activeElement) ? lastIn.current : null;
    const was =
      prev.placed.cards.find((r) => r.id === on) ?? nearestMiddle(prev.placed.cards, c, s);
    const is = was && placed.cards.find((r) => r.id === was.id);
    camera.set(was && is ? keepPlace(c, was, is) : c);
  }, [placed]);

  // The decisions on the Canvas, newest first, and those asking the very same.
  // Answers half given that no ask needs any more go, by the whole list (every Mesa), once read.
  const everyTerminal = useTerminals().data?.terminals;
  useEffect(() => {
    if (everyTerminal) pruneDrafts(everyTerminal);
  }, [everyTerminal]);
  const asking = useMemo(() => {
    const on = new Set(placed.cards.map((c) => c.id));
    return decisionList(terminals).filter((t) => grown.has(t.id) && on.has(t.id));
  }, [terminals, grown, placed]);
  const groups = useMemo(() => sameQuestions(asking), [asking]);
  // A jump to a decision (J, K, ⌘⇧., an answer sent, «Answer here»): its card whole in sight,
  // never past 1:1, and the keyboard on its first answer once it is drawn.
  const answerNext = useRef<string | null>(null);
  const toDecision = (id: string) => {
    const r = rects.get(id);
    if (!r) return;
    moveCamera(fitBox(r, size));
    // A card opened in its place shows no answer to land on.
    if (id !== expanded) answerNext.current = id;
  };
  useEffect(() => {
    const id = answerNext.current;
    const box = id && viewport.current?.querySelector(`[data-controls="${CSS.escape(id)}"]`);
    if (!box) return;
    answerNext.current = null;
    const first =
      box.querySelector<HTMLElement>("ol button, input, textarea") ??
      box.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus({ preventScroll: true });
  });
  // Answered (or answered meanwhile in its terminal): on to the next one, none of those the
  // answer reached; with none left, back to its card.
  const sentFrom = (id: string, gone?: readonly string[]) => {
    const next = nextAfter(asking, id, new Set(gone ?? [id]));
    if (next) toDecision(next);
    else focusCard(id, viewport.current);
  };
  // Stable for the memoised decision cards: the camera re-renders the Canvas every frame.
  const decide = useRef({ toDecision, sentFrom, nameOf });
  decide.current = { toDecision, sentFrom, nameOf };
  const onDecided = useCallback(
    (id: string, gone?: readonly string[]) => decide.current.sentFrom(id, gone),
    [],
  );
  const onHere = useCallback((id: string) => decide.current.toDecision(id), []);
  const nameOfStable = useCallback((id: string) => decide.current.nameOf(id), []);

  // A stable callback for the memoised cards: the parent's may change every render.
  const open = useRef(onOpen);
  open.current = onOpen;
  const openDeck = useCallback((deck: string, tile?: string) => open.current(deck, tile), []);

  // A wait shows on the Canvas only once it has lasted SETTLE_MS (canvas-wait.ts).
  const settled = useSettled(waiting);
  const marked = layout.cards.filter((c) => settled.has(c.id));
  const off = offscreen(view, marked, size);

  // The card the pointer is on and the one the focus is in (its button or its controls): each
  // shows its controls.
  const [hovered, setHovered] = useState<string | null>(null);
  const [focusedIn, setFocusedIn] = useState<string | null>(null);
  // The one card panel open: the focus in a panel keeps it; then the card the pointer rests on;
  // then the card the focus is on. Never while a card opens in its place or moves.
  const panel = useCardPanel();

  // Dictation goes to the agent's card under the pointer, else the one the focus is in.
  const pointer = useRef({ hovered, focusedIn, byId });
  pointer.current = { hovered, focusedIn, byId };
  const voice = useCanvasVoice(() => {
    const { hovered: h, focusedIn: f, byId: all } = pointer.current;
    const t = all.get(h ?? f ?? "");
    return t && (t.harness === "claude" || t.harness === "codex") ? t.id : null;
  });

  // The card opened in its place (Space, a double click or a tap), brought into sight at its open size.
  const [expanded, setExpanded] = useState<string | null>(null);
  const expand = useCallback((id: string) => {
    const { view: c, layout: l, size: s } = now.current;
    const r = l.cards.find((card) => card.id === id);
    if (!r) return;
    setExpanded(id);
    const box = openSize(s);
    const next = reveal(c, { x: r.x, y: r.y, w: box.w / c.z, h: box.h / c.z }, s);
    // Like any move of the camera by hand: it ends a follow, or the follow would pull it back.
    if (next === c) return;
    // Opening the followed card itself keeps the follow.
    if (id !== following.get()) follow(null);
    camera.set(next);
  }, []);
  // A drop: the intent goes to the server and shows here at once, then the preview ends.
  const drop = (d: Drag, over: { x: number; y: number } | null) => {
    setDragging(null);
    const step = dropOf(placed, d, over, readDecks());
    if (step) commit(step);
  };
  const anyPlaced = workspace.decks.some((m) => m.at || m.pos);
  // Arranging also wraps the bands at the room the Canvas has now; ⌘Z does not undo that.
  const rewrap = size.w > 0 && rowFor(size.w) !== row;
  const arrange = () => {
    if (rewrap) canvasRow.set(rowFor(size.w));
    const step = arrangeAll(readDecks());
    if (!step && !rewrap)
      return setMoveNotice(tr("Nothing to arrange: no Deck or card was moved by hand."));
    setMoveNotice(
      rewrap ? tr("The bands now wrap at this window's width (⌘Z does not undo that).") : "",
    );
    if (step) commit(step);
  };
  // ⌘Z (Ctrl+Z on the PC) undoes this tab's last move on the Canvas, unless it was moved since.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z")
        return;
      if (typingIn(e.target) || !canvasUndo.get().length) return;
      e.preventDefault();
      const done = undoLast();
      setMoveNotice(
        done === "moved"
          ? tr("It was moved since, here or on another device: nothing was undone.")
          : done === "full"
            ? tr("The Deck it came from is full now: nothing was undone.")
            : "",
      );
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setMoveNotice]);

  // A card that left the Canvas closes: it would come back open.
  useEffect(() => {
    if (expanded && !placed.cards.some((c) => c.id === expanded)) setExpanded(null);
  }, [expanded, placed]);
  const collapse = (id: string) => {
    setExpanded(null);
    focusCard(id, viewport.current);
  };

  // ⌘⇧. on the Canvas moves the camera to the newest waiting card instead of leaving the
  // Canvas. Listened for before the global one, which it stops.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!isNextKey(e) || !goNewest(now.current.layout.cards)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  // A ticket or PR launched from ⌘K's second step lands here too, in the middle of the view.
  useLaunchHere((seed) => launchAt(seed, toCanvas({ x: size.w / 2, y: size.h / 2 })));
  useDeckCommands("canvas", [
    {
      key: "canvas:next",
      label: tr("Go to the newest waiting card"),
      hint: "Canvas",
      icon: "compass",
      run: () => goNewest(layout.cards),
    },
    {
      key: "canvas:fit",
      label: tr("Fit the Canvas"),
      hint: "⇧1",
      icon: "maximize",
      run: fitAll,
    },
    {
      key: "canvas:fit-selected",
      label: tr("Fit the selected cards"),
      hint: "⇧2",
      icon: "maximize",
      run: fitPicked,
    },
    {
      key: "canvas:arrange",
      label: tr("Arrange the Canvas (undo with ⌘Z / Ctrl+Z)"),
      icon: "grid",
      run: arrange,
    },
    {
      key: "canvas:launch",
      label: tr("Launch an agent here"),
      hint: tr("Canvas: in the Deck in the middle of the view, or a new one"),
      icon: "agents",
      run: () => launchAt({}, toCanvas({ x: size.w / 2, y: size.h / 2 })),
    },
    {
      key: "canvas:note",
      label: tr("Add a note here"),
      hint: tr("Canvas: in the middle of the view"),
      icon: "plus",
      run: () => setNoting(toCanvas({ x: size.w / 2, y: size.h / 2 })),
    },
    {
      key: "canvas:prompt-selected",
      label: tr("Prompt the selected cards"),
      hint: picked.length ? `${picked.length} selected` : "Canvas",
      icon: "agents",
      run: () => {
        if (!picked.length)
          return setMoveNotice(tr("Pick cards first: a lasso with Shift, or S on a card."));
        if (!promptLine.current)
          return setMoveNotice(tr("Answer the group bar's open question first."));
        // After the palette closes: until then its modal dialog keeps the focus, and on closing
        // it gives the focus back to what had it.
        requestAnimationFrame(() => promptLine.current?.focus());
      },
    },
    {
      key: "canvas:follow",
      label: tr("Follow the focused card and the agents it launches"),
      hint: "Canvas",
      icon: "route",
      run: () => {
        if (!focusedIn) return setMoveNotice(tr("Focus a card first, then follow it."));
        follow(focusedIn);
      },
    },
    // Any card on the Canvas by its name.
    ...layout.cards.flatMap((c) => {
      const t = byId.get(c.id);
      return t
        ? [
            {
              key: `canvas:go:${c.id}`,
              label: tr("Go to {name} on the Canvas", { name: rowText(t) }),
              hint: kindLabel(t),
              icon: "compass" as const,
              run: () => focusOn(c.id),
            },
          ]
        : [];
    }),
  ]);

  const crewWaits = new Map((crewsRead.data ?? []).map((c) => [c.id, c]));
  const dictatedTo = byId.get(voice.pinned ?? "");
  const detail = detailAt(view.z);
  // Far away a decision shows only its question: the focus in its answer goes back to its head.
  useEffect(() => {
    if (detail === "far" && document.activeElement === document.body && lastIn.current)
      focusCard(lastIn.current, viewport.current);
  }, [detail]);
  // A Deck's frame marks a wait only past the margin too, like its cards.
  // Its terminals include a crew's members (`v.ids`), and a crew's decisions add to its asks.
  const summaryOf = new Map(
    summaries.map((v) => {
      const waits = waitCount(
        v.ids.flatMap((id) => byId.get(id) ?? []),
        settled,
      );
      return [
        v.deck.id,
        withCrewWaits(
          { ...v, waits, loud: WAIT_KINDS.find((k) => waits[k] > 0) ?? null },
          crewWaits.get(v.deck.id),
        ),
      ];
    }),
  );
  const bandOf = new Map(bands.map((b) => [b.key, b]));
  const cardsOf = Map.groupBy(layout.cards, (c) => c.deck);
  // A card that decides carries its answer: no panel for it.
  const panelId =
    expanded || dragging || !panel.open || grown.has(panel.open.id) ? null : panel.open.id;
  const panelT = panelId ? byId.get(panelId) : undefined;
  const panelRect = panelId ? rects.get(panelId) : undefined;
  return (
    <section
      ref={viewport}
      aria-label={tr("Deck canvas")}
      // A press on the background keeps the focus here, so the Canvas keys still answer.
      tabIndex={-1}
      data-detail={detail}
      className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden bg-[var(--bg)] outline-none active:cursor-grabbing"
      style={{
        backgroundImage:
          "radial-gradient(color-mix(in oklab, var(--ink) 16%, transparent) 1px, transparent 1px)",
        backgroundSize: `${24 * view.z}px ${24 * view.z}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
      onKeyDown={keys}
      onFocus={focused}
      onScroll={(e) => e.currentTarget.scrollTo(0, 0)}
      onPointerDown={down}
      onPointerMove={moveTo}
      onDragOver={(e) => {
        if (!e.currentTarget.contains(e.target as Node) || !launches(e.dataTransfer.types)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDropping(true);
      }}
      onDragLeave={(e) => {
        // Out of the Canvas, not from one card to another: dragged out, nothing launches.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(e) => {
        if (!e.currentTarget.contains(e.target as Node) || !launches(e.dataTransfer.types)) return;
        e.preventDefault();
        setDropping(false);
        const seed = seedOf(e.dataTransfer);
        if (!seed)
          return setMoveNotice(tr("Only a ticket, a PR or a project's place launches here."));
        const r = e.currentTarget.getBoundingClientRect();
        launchAt(seed, toCanvas({ x: e.clientX - r.left, y: e.clientY - r.top }));
      }}
      onPointerUp={(e) => {
        drag.current = null;
        if (lasso) {
          setLasso(null);
          const ids = lassoed(layout.cards, toCanvas(lasso.a), toCanvas(inViewport(e)));
          selectOnly([...selectedIds, ...ids]);
          return;
        }
        const g = grab.current;
        grab.current = null;
        if (!g?.moved || !dragging) return;
        justMoved.current = true;
        const r = e.currentTarget.getBoundingClientRect();
        const over = {
          x: (e.clientX - r.left - view.x) / view.z,
          y: (e.clientY - r.top - view.y) / view.z,
        };
        drop(dragging, over);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setLasso(null);
        grab.current = null;
        setDragging(null);
      }}
      // The click that ends a move is not a click on what was moved.
      onClickCapture={(e) => {
        if (!justMoved.current) return;
        justMoved.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
      onKeyUp={(e) => {
        if (dragging && !grab.current && ARROWS[e.key]) drop(dragging, null);
      }}
    >
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{
          width: layout.w,
          height: layout.h,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`,
        }}
      >
        {layout.bands.map((b) => {
          const band = bandOf.get(b.key);
          return (
            <h2
              key={b.key || "none"}
              className="absolute flex items-center gap-2 font-semibold text-ink-2"
              style={{ left: b.x, top: b.y, fontSize: detail === "far" ? 30 : 15 }}
            >
              <span
                aria-hidden
                data-block={band?.color ?? undefined}
                className={`size-[0.6em] rounded-full ${band?.color ? "bg-[var(--blk)]" : "border border-line"}`}
              />
              {band?.name}
            </h2>
          );
        })}
        {layout.frames.map((f) => {
          const v = summaryOf.get(f.id);
          if (!v) return null;
          // Each frame, then its own cards: a frame drawn later lies over the ones before and
          // their cards, as the drop reads it (dropOf takes the last frame under the pointer).
          return (
            <Fragment key={f.id}>
              <Frame
                v={v}
                rect={f}
                detail={detail}
                open={f.id === workspace.activeId}
                onOpen={onOpen}
              />
              {(cardsOf.get(f.id) ?? []).map((c) => {
                const t = byId.get(c.id);
                if (!t) return null;
                const open = c.id === expanded;
                return (
                  // No box of its own: the card and its open view are placed in the canvas. It holds
                  // them together, so moving from one to the other is not leaving.
                  // biome-ignore lint/a11y/noStaticElementInteractions: it only tracks where the pointer and focus are; the card's button and its open view are the interactive parts.
                  <div
                    key={c.id}
                    className="contents"
                    onPointerEnter={() => {
                      setHovered(c.id);
                      panel.enter(c.id);
                    }}
                    onPointerLeave={() => {
                      setHovered((h) => (h === c.id ? null : h));
                      panel.leave();
                    }}
                    onFocus={() => {
                      lastIn.current = c.id;
                      setFocusedIn(c.id);
                      panel.focus(c.id);
                    }}
                    onBlur={(e) => {
                      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                      setFocusedIn((f) => (f === c.id ? null : f));
                      panel.blur(c.id, e.relatedTarget);
                    }}
                  >
                    <Card
                      t={t}
                      deckId={v.deck.id}
                      deckLabel={v.label}
                      rect={c}
                      detail={detail}
                      waits={waiting.has(t.id)}
                      settled={settled.has(t.id)}
                      place={placeOf.get(t.id)?.label ?? shortPath(t.cwd)}
                      kin={kin.get(t.id) ?? ""}
                      selected={selectedIds.has(t.id)}
                      deciding={grown.has(t.id)}
                      onHot={links.setHot}
                      onOpen={openDeck}
                      onExpand={expand}
                    />
                    {grown.has(t.id) && !open && (
                      <DecisionBody
                        t={t}
                        rect={c}
                        detail={detail}
                        group={groups.find((g) => g.members.some((m) => m.id === t.id))}
                        nameOf={nameOfStable}
                        deckId={v.deck.id}
                        onOpen={openDeck}
                        onSent={onDecided}
                        onHere={onHere}
                        live={hovered === t.id || focusedIn === t.id}
                      />
                    )}
                    {open && (
                      <ExpandedCard
                        t={t}
                        rect={c}
                        box={openSize(size)}
                        z={view.z}
                        following={followed === c.id}
                        voice={voice}
                        onClose={() => collapse(c.id)}
                        onOpen={() => openDeck(v.deck.id, t.id)}
                      />
                    )}
                  </div>
                );
              })}
            </Fragment>
          );
        })}
        {notes.data?.notes.map((n) => {
          const at = notePoint(n, layout.frames);
          return (
            at && (
              <NoteCard
                key={n.id}
                note={n}
                at={at}
                z={view.z}
                name={nameOf}
                onDrop={dropNote}
                onStep={(p) => {
                  const next = reveal(view, { ...p, w: NOTE.w, h: NOTE.h }, size);
                  if (next === view) return;
                  moveCamera(next);
                }}
                onEdit={(note, text) => noteActions.edit(note.id, text)}
                onRemove={(note) => {
                  forgetFirst(note.id);
                  noteActions
                    .remove(note.id)
                    .then(() =>
                      setNotice({
                        text: tr("Note deleted."),
                        // The same id: a create of what was there is the same note again.
                        undo: () => {
                          const { id, deck, x, y, text } = note;
                          noteActions.create({ id, deck, x, y, text }).catch(failed);
                        },
                      }),
                    )
                    .catch(failed);
                }}
                canSend={picked.length > 0}
                onSend={(note) =>
                  setFill((f) => ({ text: note.text, n: (f?.n ?? 0) + 1, note: note.id }))
                }
                onLaunch={launchNote}
              />
            )
          );
        })}
        <CanvasLinks
          edges={links.edges}
          rects={rects}
          harnessOf={(id) => byId.get(id)?.harness ?? "shell"}
          zoom={view.z}
          hot={links.hot && rects.has(links.hot) ? links.hot : null}
          flash={links.flash}
          trips={links.trips}
          onTripEnd={links.tripEnd}
          size={{ w: layout.w, h: layout.h }}
        />
      </div>
      {panelT && panelRect && !Object.values(offscreen(view, [panelRect], size)).flat().length && (
        <CardControls
          key={panelT.id}
          t={panelT}
          place={panelAt(view, panelRect, size, layout.cards)}
          hold={{
            onPointerEnter: panel.keep,
            onPointerLeave: panel.leave,
            onFocus: () => panel.focus(panelT.id),
            onBlur: (e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                panel.blur(panelT.id, e.relatedTarget);
            },
          }}
          noteSummary={{
            busy: summarizingIds.has(panelT.id),
            ask: () => summarizeAgent(panelT.id),
          }}
        />
      )}
      {links.edges.some((e) => rects.has(e.from) && rects.has(e.to)) && <Legend />}
      <EdgeMarkers off={off} />
      {lasso && (
        <div
          aria-hidden
          className="pointer-events-none absolute z-20 rounded border border-[var(--accent)] bg-[color-mix(in_oklab,var(--accent)_12%,transparent)]"
          style={{
            left: Math.min(lasso.a.x, lasso.b.x),
            top: Math.min(lasso.a.y, lasso.b.y),
            width: Math.abs(lasso.b.x - lasso.a.x),
            height: Math.abs(lasso.b.y - lasso.a.y),
          }}
        />
      )}
      <p aria-live="polite" className="sr-only">
        {picked.length
          ? tr("{n} selected", { n: picked.length })
          : everPicked.current
            ? tr("Selection cleared")
            : ""}
      </p>
      {picked.length > 0 && (
        <GroupBar
          selected={picked}
          nameOf={nameOf}
          prompt={promptLine}
          fill={fill ?? undefined}
          onSent={(text) => {
            // The note it came from goes once what was sent is its text now.
            const now = fill && notes.data?.notes.find((n) => n.id === fill.note)?.text;
            if (fill && now?.trim() === text) noteActions.remove(fill.note).catch(failed);
            setFill(null);
          }}
          onClear={clearPicked}
        />
      )}
      {dropping && (
        <p
          aria-hidden
          className="pointer-events-none absolute inset-2 z-10 grid place-items-center rounded-xl border-2 border-dashed border-[var(--accent)] text-[13px] text-ink-2"
        >
          {tr("Drop on a Deck or on the background to launch an agent there")}
        </p>
      )}
      {launching && (
        <LaunchDialog
          // Each launch its own dialog: the native `close` of the one before comes as a task
          // of its own, after a new launch may have begun, and closes only its own.
          key={launching.n}
          seed={launching.seed}
          onStarted={(t) => {
            land(t.id, launching.landing);
            if ("note" in launching.seed) awaitFirst(launching.seed.note.id, t.id);
          }}
          onClose={() => setLaunching((l) => (l?.n === launching.n ? null : l))}
        />
      )}
      {noting && (
        <NewNoteDialog
          onClose={() => setNoting(null)}
          onSave={(text) =>
            noteActions.create({
              id: crypto.randomUUID(),
              ...noteLanding(layout.frames, noting),
              text,
            })
          }
        />
      )}
      {moveNotice && (
        // Only the words are announced; the buttons sit beside them, outside the alert.
        <div className="absolute top-12 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-line bg-[var(--panel)] px-2.5 py-1 text-[12px] shadow-sm">
          <p role="alert">{moveNotice}</p>
          {notice.undo && (
            <button
              type="button"
              className="btn-ghost h-6 px-2"
              onClick={() => {
                notice.undo?.();
                setMoveNotice("");
              }}
            >
              {tr("Undo")}
            </button>
          )}
          <button type="button" className="btn-ghost h-6 px-2" onClick={() => setMoveNotice("")}>
            {tr("Dismiss")}
          </button>
        </div>
      )}
      <VoiceStatus
        dictation={voice.dictation}
        notice={voice.notice}
        held={voice.held}
        name={dictatedTo ? rowText(dictatedTo) : tr("the card")}
      />
      {followed && byId.has(followed) && (
        <div
          role="status"
          className="absolute top-3 left-3 z-20 flex items-center gap-2 rounded-lg border border-[var(--accent)] bg-[var(--panel)] py-1 pr-1 pl-2.5 text-[12px] shadow-sm"
        >
          <span>
            {tr("Following")}{" "}
            <b className="font-medium">{rowText(byId.get(followed) as TerminalInfo)}</b>
          </span>
          <button type="button" className="btn-ghost h-6 px-2" onClick={() => follow(null)}>
            {tr("Stop")} <kbd className="text-[11px] text-ink-2">Esc</kbd>
          </button>
        </div>
      )}
      <button
        type="button"
        className="btn absolute right-3 bottom-12 h-7 px-2 text-[12px] shadow-sm"
        onClick={() => setNoting(toCanvas({ x: size.w / 2, y: size.h / 2 }))}
      >
        {tr("Add note")}
      </button>
      <fieldset
        aria-label={tr("Canvas zoom")}
        className="absolute right-3 bottom-3 flex items-center gap-0.5 rounded-lg border border-line bg-[var(--panel)] p-0.5 text-[12px] shadow-sm"
      >
        <Tip label={tr("Zoom out (−)")}>
          <button
            type="button"
            className="btn-ghost size-7 justify-center p-0"
            aria-label={tr("Zoom out")}
            aria-keyshortcuts="-"
            onClick={() => zoomBy(1 / STEP)}
          >
            <Icon name="minus" size={14} />
          </button>
        </Tip>
        <output aria-live="off" className="w-11 text-center text-ink-2 tabular-nums">
          {Math.round(view.z * 100)} %
        </output>
        <Tip label={tr("Zoom in (+)")}>
          <button
            type="button"
            className="btn-ghost size-7 justify-center p-0"
            aria-label={tr("Zoom in")}
            aria-keyshortcuts="Plus ="
            onClick={() => zoomBy(STEP)}
          >
            <Icon name="plus" size={14} />
          </button>
        </Tip>
        <button type="button" className="btn-ghost h-7 gap-1.5 px-2" onClick={fitAll}>
          {tr("Fit")}
          <kbd className="text-[11px] text-ink-2">⇧1</kbd>
        </button>
        <Tip
          label={tr(
            "Give every Deck and card back to the Canvas's own layout (⌘Z / Ctrl+Z undoes it), and wrap the bands at this window's width",
          )}
        >
          <button
            type="button"
            className="btn-ghost h-7 px-2 aria-disabled:cursor-default aria-disabled:opacity-50"
            aria-disabled={!anyPlaced && !rewrap}
            onClick={() => {
              if (anyPlaced || rewrap) arrange();
            }}
          >
            {tr("Arrange")}
          </button>
        </Tip>
      </fieldset>
    </section>
  );
}

// What the Canvas leaves to a control inside it: a press there clicks or selects text.
const NO_PAN =
  "button,input,textarea,select,[contenteditable]:not([contenteditable=false]),[data-no-pan]";

// The wheel over a decision's answer scrolls it, or a box in it, while there is more to show.
function scrollsUnder(el: HTMLElement) {
  const root = el.closest("[data-scrolls]");
  for (let n: HTMLElement | null = el; root && n; n = n === root ? null : n.parentElement)
    if (n.scrollHeight > n.clientHeight + 1 && getComputedStyle(n).overflowY !== "visible")
      return true;
  return false;
}

// The newest alert about a card on the Canvas: the camera goes there and the alert counts as
// looked at (as "Next" does elsewhere), so the next press reaches the next one. False when
// none is on the Canvas.
function goNewest(cards: readonly { id: string }[]): boolean {
  const a = alerts.get().find((x) => x.terminal && cards.some((c) => c.id === x.terminal));
  if (!a?.terminal) return false;
  focusOn(a.terminal);
  looked(a);
  return true;
}
