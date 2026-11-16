import {
  type CSSProperties,
  type FocusEvent,
  Fragment,
  type KeyboardEvent,
  memo,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CanvasNote } from "../../../shared/notes.ts";
import type { CanvasPoint } from "../../../shared/workspace.ts";
import { errorDetail } from "../../api.ts";
import { relativeTime } from "../../format.ts";
import { Icon } from "../../icons.tsx";
import { isNextKey, typingIn } from "../../keys.ts";
import { hidden, reduced } from "../../motion.ts";
import { useStore } from "../../store.ts";
import { alerts } from "../alerts/alerts.ts";
import { looked } from "../alerts/signals.tsx";
import { useCoordination } from "../coordination/queries.ts";
import { useDeckCommands, useLaunchHere } from "../palette/palette.tsx";
import { ProjectTag } from "../projects/project-tag.tsx";
import { arrowFocus } from "./arrow-focus.ts";
import { camera, cameraTarget, focusOn, follow, following } from "./canvas-camera.ts";
import { CardControls, EdgeMarkers } from "./canvas-controls.tsx";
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
import { EXPANDED, ExpandedCard } from "./canvas-expanded.tsx";
import { GroupBar, SameQuestions } from "./canvas-group.tsx";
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
  type CanvasLayout,
  canvasLayout,
  clampZoom,
  type Detail,
  detailAt,
  fit,
  keepInView,
  NOTE,
  offscreen,
  reveal,
  zoomAt,
} from "./canvas-layout.ts";
import { CanvasLinks, TRIP_MS, type Trip } from "./canvas-links.tsx";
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
import { byBlock } from "./deck-blocks.ts";
import { DeckStatus, type DeckSummary, PlanBar, planText } from "./deck-view.tsx";
import { readDecks, type Workspace } from "./decks.ts";
import { isPanel } from "./grid-state.ts";
import { sendPrompt } from "./group-send.ts";
import { LaunchDialog } from "./launch-dialog.tsx";
import { HarnessLogo } from "./logos.tsx";
import {
  phaseOf,
  rowText,
  shortPath,
  standingOf,
  WAIT_KINDS,
  WaitPill,
  waitColor,
  waitCount,
} from "./panel.tsx";
import { kindLabel, type TerminalInfo } from "./queries.ts";
import { arrivals, type Edge, kinOf, relations, type Seen } from "./relations.ts";
import { TurnReplies } from "./turn-replies.tsx";

const STEP = 1.25;
// The same group number twice within this many ms brings the group into sight.
const AGAIN_MS = 500;

const FRAME_REST =
  "border-[color-mix(in_oklab,var(--line)_80%,transparent)] bg-[color-mix(in_oklab,var(--panel)_70%,transparent)]";
const FRAME_WAITS =
  "border-[color-mix(in_oklab,var(--kc)_55%,transparent)] bg-[color-mix(in_oklab,var(--kc)_9%,var(--panel))] data-[wait=turn]:border-[color-mix(in_oklab,var(--kc)_35%,transparent)] data-[wait=turn]:bg-[color-mix(in_oklab,var(--kc)_4%,var(--panel))]";
const CARD_REST = "border-line bg-[var(--panel)]";
const CARD_WAITS =
  "border-[color-mix(in_oklab,var(--kc)_65%,transparent)] bg-[color-mix(in_oklab,var(--kc)_10%,var(--panel))]";

// Every terminal of every Deck as a card on one canvas: a band per block, a frame per Deck.
// Drag the background to move, ⌘ or a pinch with the wheel to zoom, ⇧1 to fit everything.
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
  const input: CanvasBand[] = bands.map((b) => ({
    key: b.key,
    decks: b.items.map((v) => ({
      id: v.deck.id,
      cards: v.deck.ids.filter((id) => !isPanel(id) && byId.has(id)),
      ...(v.deck.at && { at: v.deck.at }),
      ...(v.deck.pos && { pos: v.deck.pos }),
    })),
  }));
  // The same shape keeps the same layout object, so a card whose place did not change keeps
  // its rect and is not drawn again (Card is memoised).
  const shape = JSON.stringify(input);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shape` is `input`, serialised.
  const placed = useMemo(() => canvasLayout(input), [shape]);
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
        k.runs > 0 && `Runs ${k.runs}${off.length ? `, ${off.length} off canvas` : ""}`,
        parent && `from ${rowText(parent)}`,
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
  const view = kept ?? fit(layout, size);
  // What the native listeners read: the camera in effect now.
  const now = useRef({ view, layout, size });
  now.current = { view, layout, size };

  // The cards picked for the group bar: only those on the Canvas count.
  const selectedIds = useStore(selection);
  const picked = [...selectedIds].flatMap((id) => (rects.has(id) ? (byId.get(id) ?? []) : []));
  // A note's text waits in the group bar only while cards are picked (the selection, not the
  // cards on screen now, which a refetch can empty for a moment).
  if (fill && !selectedIds.size) setFill(null);
  const nameOf = (id: string) => {
    const t = byId.get(id);
    return t ? rowText(t) : "a terminal no longer here";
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
    if (first && !onCard)
      viewport.current
        ?.querySelector<HTMLElement>(`[data-card="${CSS.escape(first)}"]`)
        ?.focus({ preventScroll: true });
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
        `Group ${n} has no card on the Canvas: Alt+${n} keeps the selection as group ${n}.`,
      );
    selectOnly(ids);
    setMoveNotice("");
    const again = lastPick.current.n === n && performance.now() - lastPick.current.at < AGAIN_MS;
    lastPick.current = { n, at: performance.now() };
    const box = around(ids.flatMap((id) => rects.get(id) ?? []));
    if (!again || !box) return;
    follow(null);
    camera.set(keepInView(view, box, size));
  };
  const keepAs = (n: GroupKey) => {
    if (!picked.length)
      return setMoveNotice("Pick cards first: a lasso with Shift, or S on a card.");
    const kept = keepGroup(
      n,
      picked.map((t) => t.id),
    );
    setMoveNotice(
      kept
        ? `Group ${n} holds ${picked.length} ${picked.length === 1 ? "card" : "cards"}: press ${n} to pick it again.`
        : `Group ${n} holds them until the page reloads: the browser did not keep it.`,
    );
  };
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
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
      // What scrolls inside an open card or a card's controls scrolls there; a pinch still zooms.
      if (!e.ctrlKey && !e.metaKey && (e.target as HTMLElement).closest("[data-no-pan]")) return;
      e.preventDefault();
      follow(null);
      const c = now.current.view;
      const r = el.getBoundingClientRect();
      camera.set(
        e.ctrlKey || e.metaKey
          ? zoomAt(c, c.z * Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top)
          : { ...c, x: c.x - e.deltaX, y: c.y - e.deltaY },
      );
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  // The user's own moves of the camera: each ends a follow.
  const zoomBy = (factor: number) => {
    follow(null);
    camera.set(zoomAt(view, clampZoom(view.z * factor), size.w / 2, size.h / 2));
  };
  const fitAll = () => {
    follow(null);
    camera.set(null);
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
    follow(null);
    camera.set(next);
  };
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    // What is typed into a card's field is the field's, never a zoom or a move. A dialog the
    // Canvas opens sits in a portal: its keys reach here through React, and are its own.
    if (typingIn(e.target) || !e.currentTarget.contains(e.target as Node)) return;
    if (e.shiftKey && e.code === "Digit1") {
      e.preventDefault();
      return fitAll();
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
    const plain = !e.metaKey && !e.ctrlKey && !e.shiftKey;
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
            `Not sent to ${nameOf(card.id)}: ${skipped[0]?.reason ?? "the terminal no longer exists"}.`,
          );
        await noteActions.remove(note.id);
        setMoveNotice(`Note sent to ${nameOf(card.id)}.`);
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
      .then(() => setMoveNotice(`The summary of ${nameOf(id)} is a note now.`))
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
    follow(null);
    camera.set({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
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
    const { view: c, layout: l, size: s } = now.current;
    if (!target || s.w === 0) return;
    const r = l.cards.find((card) => card.id === target);
    if (r) {
      follow(null);
      camera.set(reveal(c, r, s));
      // The keyboard lands on it too, so Enter opens it and Tab reaches its controls.
      viewport.current
        ?.querySelector<HTMLElement>(`[data-card="${CSS.escape(target)}"]`)
        ?.focus({ preventScroll: true });
    } else setMoveNotice(`${nameOf(target)} is not on the Canvas.`);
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

  // Dictation goes to the agent's card under the pointer, else the one the focus is in.
  const pointer = useRef({ hovered, focusedIn, byId });
  pointer.current = { hovered, focusedIn, byId };
  const voice = useCanvasVoice(() => {
    const { hovered: h, focusedIn: f, byId: all } = pointer.current;
    const t = all.get(h ?? f ?? "");
    return t && (t.harness === "claude" || t.harness === "codex") ? t.id : null;
  });

  // The card opened in its place (Space), brought into sight at its open size.
  const [expanded, setExpanded] = useState<string | null>(null);
  const expand = useCallback((id: string) => {
    const { view: c, layout: l, size: s } = now.current;
    const r = l.cards.find((card) => card.id === id);
    if (!r) return;
    setExpanded(id);
    const next = reveal(c, { x: r.x, y: r.y, w: EXPANDED.w / c.z, h: EXPANDED.h / c.z }, s);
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
  const arrange = () => {
    const step = arrangeAll(readDecks());
    if (!step) return setMoveNotice("Nothing to arrange: no Deck or card was moved by hand.");
    setMoveNotice("");
    commit(step);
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
          ? "It was moved since, here or on another device: nothing was undone."
          : done === "full"
            ? "The Deck it came from is full now: nothing was undone."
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
    viewport.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)?.focus();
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
      label: "Go to the newest waiting card",
      hint: "Canvas",
      icon: "compass",
      run: () => goNewest(layout.cards),
    },
    {
      key: "canvas:fit",
      label: "Fit the Canvas",
      hint: "⇧1",
      icon: "maximize",
      run: fitAll,
    },
    {
      key: "canvas:arrange",
      label: "Arrange the Canvas (undo with ⌘Z / Ctrl+Z)",
      icon: "grid",
      run: arrange,
    },
    {
      key: "canvas:launch",
      label: "Launch an agent here",
      hint: "Canvas: in the Deck in the middle of the view, or a new one",
      icon: "agents",
      run: () => launchAt({}, toCanvas({ x: size.w / 2, y: size.h / 2 })),
    },
    {
      key: "canvas:note",
      label: "Add a note here",
      hint: "Canvas: in the middle of the view",
      icon: "plus",
      run: () => setNoting(toCanvas({ x: size.w / 2, y: size.h / 2 })),
    },
    {
      key: "canvas:prompt-selected",
      label: "Prompt the selected cards",
      hint: picked.length ? `${picked.length} selected` : "Canvas",
      icon: "agents",
      run: () => {
        if (!picked.length)
          return setMoveNotice("Pick cards first: a lasso with Shift, or S on a card.");
        if (!promptLine.current)
          return setMoveNotice("Answer the group bar's open question first.");
        // After the palette closes: until then its modal dialog keeps the focus, and on closing
        // it gives the focus back to what had it.
        requestAnimationFrame(() => promptLine.current?.focus());
      },
    },
    {
      key: "canvas:follow",
      label: "Follow the focused card and the agents it launches",
      hint: "Canvas",
      icon: "route",
      run: () => {
        if (!focusedIn) return setMoveNotice("Focus a card first, then follow it.");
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
              label: `Go to ${rowText(t)} on the Canvas`,
              hint: kindLabel(t),
              icon: "compass" as const,
              run: () => focusOn(c.id),
            },
          ]
        : [];
    }),
  ]);

  const dictatedTo = byId.get(voice.pinned ?? "");
  const detail = detailAt(view.z);
  // A Deck's frame marks a wait only past the margin too, like its cards.
  const summaryOf = new Map(
    summaries.map((v) => {
      const waits = waitCount(
        v.deck.ids.flatMap((id) => byId.get(id) ?? []),
        settled,
      );
      return [v.deck.id, { ...v, waits, loud: WAIT_KINDS.find((k) => waits[k] > 0) ?? null }];
    }),
  );
  const bandOf = new Map(bands.map((b) => [b.key, b]));
  const cardsOf = Map.groupBy(layout.cards, (c) => c.deck);
  return (
    <section
      ref={viewport}
      aria-label="Deck canvas"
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
        if (!seed) return setMoveNotice("Only a ticket, a PR or a project's place launches here.");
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
                // Its controls: with the focus in it at any zoom; near, also under the pointer, and
                // for an asking card in sight once its wait is past the margin. Further out a
                // pointer passing by would open them over the cards around.
                const open = c.id === expanded;
                const controls =
                  !open &&
                  (c.id === focusedIn ||
                    (detail === "near" &&
                      (c.id === hovered ||
                        (phaseOf(t).key === "asks" &&
                          settled.has(c.id) &&
                          onScreen(view, c, size)))));
                return (
                  // No box of its own: the card and its controls are placed in the canvas. It holds
                  // them together, so moving from one to the other is not leaving.
                  // biome-ignore lint/a11y/noStaticElementInteractions: it only tracks where the pointer and focus are; the card's button and its controls are the interactive parts.
                  <div
                    key={c.id}
                    className="contents"
                    onPointerEnter={() => setHovered(c.id)}
                    onPointerLeave={() => setHovered((h) => (h === c.id ? null : h))}
                    onFocus={() => setFocusedIn(c.id)}
                    onBlur={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                        setFocusedIn((f) => (f === c.id ? null : f));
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
                      onHot={links.setHot}
                      onOpen={openDeck}
                      onExpand={expand}
                    />
                    {controls && (
                      <CardControls
                        t={t}
                        rect={c}
                        z={view.z}
                        noteSummary={{
                          busy: summarizingIds.has(t.id),
                          ask: () => summarizeAgent(t.id),
                        }}
                      />
                    )}
                    {open && (
                      <ExpandedCard
                        t={t}
                        rect={c}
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
                  follow(null);
                  camera.set(next);
                }}
                onEdit={(note, text) => noteActions.edit(note.id, text)}
                onRemove={(note) => {
                  forgetFirst(note.id);
                  noteActions
                    .remove(note.id)
                    .then(() =>
                      setNotice({
                        text: "Note deleted.",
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
          ? `${picked.length} selected`
          : everPicked.current
            ? "Selection cleared"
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
      <SameQuestions
        groups={sameQuestions(terminals.filter((t) => rects.has(t.id)))}
        nameOf={nameOf}
      />
      {dropping && (
        <p
          aria-hidden
          className="pointer-events-none absolute inset-2 z-10 grid place-items-center rounded-xl border-2 border-dashed border-[var(--accent)] text-[13px] text-ink-2"
        >
          Drop on a Deck or on the background to launch an agent there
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
              Undo
            </button>
          )}
          <button type="button" className="btn-ghost h-6 px-2" onClick={() => setMoveNotice("")}>
            Dismiss
          </button>
        </div>
      )}
      <VoiceStatus
        dictation={voice.dictation}
        notice={voice.notice}
        held={voice.held}
        name={dictatedTo ? rowText(dictatedTo) : "the card"}
      />
      {followed && byId.has(followed) && (
        <div
          role="status"
          className="absolute top-3 left-3 z-20 flex items-center gap-2 rounded-lg border border-[var(--accent)] bg-[var(--panel)] py-1 pr-1 pl-2.5 text-[12px] shadow-sm"
        >
          <span>
            Following <b className="font-medium">{rowText(byId.get(followed) as TerminalInfo)}</b>
          </span>
          <button type="button" className="btn-ghost h-6 px-2" onClick={() => follow(null)}>
            Stop <kbd className="text-[11px] text-ink-2">Esc</kbd>
          </button>
        </div>
      )}
      <button
        type="button"
        className="btn absolute right-3 bottom-12 h-7 px-2 text-[12px] shadow-sm"
        onClick={() => setNoting(toCanvas({ x: size.w / 2, y: size.h / 2 }))}
      >
        Add note
      </button>
      <fieldset
        aria-label="Canvas zoom"
        className="absolute right-3 bottom-3 flex items-center gap-0.5 rounded-lg border border-line bg-[var(--panel)] p-0.5 text-[12px] shadow-sm"
      >
        <button
          type="button"
          className="btn-ghost size-7 justify-center p-0"
          aria-label="Zoom out"
          title="Zoom out (−)"
          onClick={() => zoomBy(1 / STEP)}
        >
          <Icon name="minus" size={14} />
        </button>
        <output aria-live="off" className="w-11 text-center text-ink-2 tabular-nums">
          {Math.round(view.z * 100)} %
        </output>
        <button
          type="button"
          className="btn-ghost size-7 justify-center p-0"
          aria-label="Zoom in"
          title="Zoom in (+)"
          onClick={() => zoomBy(STEP)}
        >
          <Icon name="plus" size={14} />
        </button>
        <button type="button" className="btn-ghost h-7 gap-1.5 px-2" onClick={fitAll}>
          Fit
          <kbd className="text-[11px] text-ink-2">⇧1</kbd>
        </button>
        <button
          type="button"
          className="btn-ghost h-7 px-2 aria-disabled:cursor-default aria-disabled:opacity-50"
          title="Give every Deck and card back to the Canvas's own layout (⌘Z / Ctrl+Z undoes it)"
          aria-disabled={!anyPlaced}
          onClick={() => {
            if (anyPlaced) arrange();
          }}
        >
          Arrange
        </button>
      </fieldset>
    </section>
  );
}

// A Deck's frame around its cards; its title opens the Deck.
function Frame({
  v,
  rect,
  detail,
  open,
  onOpen,
}: {
  v: DeckSummary;
  rect: CanvasLayout["frames"][number];
  detail: Detail;
  open: boolean;
  onOpen: (deck: string) => void;
}) {
  const panels = v.deck.ids.filter(isPanel).length;
  const empty = !v.deck.ids.some((id) => !isPanel(id));
  return (
    <div
      data-wait={v.loud ?? undefined}
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        ...(v.loud && ({ "--kc": waitColor(v.loud) } as CSSProperties)),
      }}
      className={`absolute rounded-[14px] border ${v.loud ? FRAME_WAITS : FRAME_REST} ${open ? "ring-2 ring-[var(--accent)]" : ""}`}
    >
      <button
        type="button"
        data-frame={v.deck.id}
        aria-current={open || undefined}
        aria-keyshortcuts={MOVE_KEYS}
        title={[v.hover, planText(v.plan)].filter(Boolean).join("\n")}
        onClick={() => onOpen(v.deck.id)}
        className="flex h-9 w-full min-w-0 items-center gap-1.5 rounded-t-[14px] px-3 text-left hover:bg-[var(--hover)]"
        style={detail === "far" ? { fontSize: 26, height: 36 } : undefined}
      >
        {v.icon && <span aria-hidden>{v.icon}</span>}
        {v.badge && <span className="pill h-4 shrink-0 px-1 font-mono text-[10px]">{v.badge}</span>}
        <span className={`min-w-0 truncate font-semibold ${detail === "far" ? "" : "text-[13px]"}`}>
          {v.text || v.label}
        </span>
        {detail !== "far" && v.project && <ProjectTag name={v.project} className="max-w-32" />}
        {detail !== "far" && <DeckStatus v={v} wide />}
        {detail !== "far" && panels > 0 && (
          <span className="shrink-0 text-[11px] text-ink-2">
            +{panels} {panels === 1 ? "panel" : "panels"}
          </span>
        )}
      </button>
      {detail !== "far" && (
        <PlanBar plan={v.plan} harness={v.planBy} className="mx-3 w-[calc(100%-24px)]" />
      )}
      {empty && (
        <p
          className="px-3 pt-2 text-[12px] text-ink-2"
          style={detail === "far" ? { fontSize: 22 } : undefined}
        >
          No terminals
        </p>
      )}
    </div>
  );
}

// The keys that move a focused card or frame, as aria-keyshortcuts names them.
const MOVE_KEYS = Object.keys(ARROWS)
  .map((k) => `Shift+${k}`)
  .join(" ");

// What the Canvas leaves to a control inside it: a press there clicks or selects text.
const NO_PAN =
  "button,input,textarea,select,[contenteditable]:not([contenteditable=false]),[data-no-pan]";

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

// Whether any of a card lies in the viewport.
const onScreen = (
  c: Camera,
  r: { id: string; x: number; y: number; w: number; h: number },
  size: { w: number; h: number },
) => !Object.values(offscreen(c, [r], size)).some((ids) => ids.length > 0);

// A terminal as a card. Far: its harness and name, big enough to read. Mid: also where it
// stands, its task and its last words. Near: also what it asks and where it works.
// Memoised: the camera moves every frame of a drag, and a card that did not change is not
// drawn again. Its props are plain values or stable callbacks for that.
const Card = memo(function Card({
  t,
  deckId,
  deckLabel,
  rect,
  detail,
  waits,
  settled,
  place,
  kin,
  selected,
  onHot,
  onOpen,
  onExpand,
}: {
  t: TerminalInfo;
  deckId: string;
  deckLabel: string;
  rect: CanvasLayout["cards"][number];
  detail: Detail;
  // In the waiting list: a turn nobody has looked at yet.
  waits: boolean;
  // Waiting for longer than the Canvas's margin: only then is it marked.
  settled: boolean;
  place: string;
  // Its lines in words ("Runs 3 · from Lead"): the lines are never the only way to know.
  kin: string;
  // In the selection the group bar acts on.
  selected: boolean;
  onHot: (id: string | null) => void;
  onOpen: (deck: string, tile?: string) => void;
  onExpand: (id: string) => void;
}) {
  const phase = phaseOf(t);
  // Space opens the card in its place; Enter and a click still open its Deck. A button clicks
  // on Space's keyup, so both halves are taken, and a click with no pointer after a Space is
  // the browser's, not the user's.
  const spaced = useRef(false);
  const s = standingOf(t, waits);
  const loud = settled && s.group === "waits" && !s.seen ? s.kind : null;
  const name = rowText(t);
  const task = t.agent?.title && t.agent.title !== name ? t.agent.title : t.agent?.prompt;
  const at = t.lastOutputAt ?? t.endedAt ?? t.startedAt;
  return (
    // The replies sit beside the card's button, never inside it: a button holds no buttons.
    <div
      data-wait={loud ?? undefined}
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        ...(loud && ({ "--kc": waitColor(loud) } as CSSProperties)),
      }}
      className={`absolute overflow-hidden rounded-[10px] border shadow-[0_1px_2px_rgb(0_0_0/0.12)] hover:border-[var(--accent)] ${loud ? CARD_WAITS : CARD_REST} ${selected ? "outline-2 outline-offset-2 outline-[var(--accent)]" : ""}`}
    >
      <button
        type="button"
        data-card={t.id}
        aria-keyshortcuts={`Enter Space S ${MOVE_KEYS}`}
        onPointerEnter={() => onHot(t.id)}
        onPointerLeave={() => onHot(null)}
        onFocus={() => onHot(t.id)}
        onBlur={() => onHot(null)}
        aria-label={[name, kindLabel(t), phase.label, kin, deckLabel, selected && "selected"]
          .filter(Boolean)
          .join(" · ")}
        title={[name, `${kindLabel(t)} · ${phase.label}`, kin, place, planText(t.plan)]
          .filter(Boolean)
          .join("\n")}
        onKeyDown={(e) => {
          if (e.key !== " " || e.target !== e.currentTarget) return;
          e.preventDefault();
          spaced.current = true;
          // The keyup lands in the open card, which takes the focus: listened for on the
          // window. The browser's click, if any, comes right after it; an Enter later is not it.
          window.addEventListener(
            "keyup",
            () =>
              setTimeout(() => {
                spaced.current = false;
              }),
            { once: true, capture: true },
          );
          onExpand(t.id);
        }}
        onClick={(e) => {
          if (e.detail === 0 && spaced.current) {
            spaced.current = false;
            return;
          }
          onOpen(deckId, t.id);
        }}
        className="flex size-full flex-col gap-1 rounded-[9px] p-2.5 text-left"
      >
        {detail === "far" ? (
          <span className="flex min-w-0 flex-1 items-center gap-3">
            <HarnessLogo kind={t.harness} size={40} />
            <span className="line-clamp-2 min-w-0 font-semibold text-[26px] leading-tight">
              {name}
            </span>
          </span>
        ) : (
          <>
            <span className="flex min-w-0 items-center gap-1.5">
              <HarnessLogo kind={t.harness} size={13} />
              <span className="min-w-0 truncate font-medium text-[13px]">{name}</span>
              <span className="ml-auto shrink-0">
                {loud ? (
                  <WaitPill kind={loud} wide />
                ) : (
                  <span className={`text-[11px] ${phase.text}`}>{phase.label}</span>
                )}
              </span>
            </span>
            {detail === "near" && t.agent?.question ? (
              <span className="line-clamp-3 text-[12px] text-warn leading-snug">
                {t.agent.question}
              </span>
            ) : (
              <>
                {task && <span className="truncate text-[12px] text-ink-2">{task}</span>}
                {t.agent?.lastMessage && (
                  <span className="line-clamp-2 font-mono text-[11px] text-ink/80 leading-snug">
                    ❯ {t.agent.lastMessage}
                  </span>
                )}
              </>
            )}
            <span className="mt-auto flex min-w-0 items-center gap-1.5 text-[11px] text-ink-2">
              {kin && (
                <span data-kin className="min-w-0 truncate text-ink">
                  {kin}
                </span>
              )}
              {detail === "near" && <span className="min-w-0 truncate">{place}</span>}
              <span className="ml-auto shrink-0">{at ? relativeTime(at) : ""}</span>
            </span>
            <PlanBar plan={t.plan} harness={t.harness} />
          </>
        )}
      </button>
      {/* Near, a finished turn takes its reply here, over the card's foot. */}
      {detail === "near" && (
        <TurnReplies
          t={t}
          limit={2}
          className="absolute inset-x-0 bottom-0 bg-inherit px-2 pt-1 pb-2"
        />
      )}
    </div>
  );
});

const MAX_TRIPS = 6;
const STAGGER_MS = 80;

// The Canvas's lines and what moves on them: edges from launches and messages, the card the
// pointer or focus is on, and the messages travelling now (relations.ts, arrivals). Nothing
// travels while the page is hidden; with reduced motion a message lights its line instead.
function useLinks(terminals: TerminalInfo[], shown: ReadonlySet<string>) {
  const messages = useCoordination().data?.messages;
  const edges: Edge[] = useMemo(() => relations(terminals, messages ?? []), [terminals, messages]);
  const [hot, setHot] = useState<string | null>(null);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [flash, setFlash] = useState<ReadonlySet<string>>(new Set());
  const seen = useRef<Seen | null>(null);
  // The cards on the canvas now, read when a message arrives, not a reason to re-read them.
  const onCanvas = useRef(shown);
  onCanvas.current = shown;
  useEffect(() => {
    if (!messages) return;
    const next = arrivals(seen.current, messages);
    seen.current = next.seen;
    if (!next.travel.length || hidden()) return;
    // Oldest first, so a burst plays in the order it was sent.
    // Only between two cards on the canvas: a dot with no line would hold a place forever.
    const go = next.travel
      .toReversed()
      .filter((m) => onCanvas.current.has(m.from) && onCanvas.current.has(m.to))
      .slice(-MAX_TRIPS);
    if (reduced()) {
      const keys = go.flatMap((m) => [`${m.from} ${m.to}`, `${m.to} ${m.from}`]);
      setFlash(new Set(keys));
      return;
    }
    setTrips((now) =>
      [
        ...now,
        ...go.map((m, i) => ({ key: m.id, from: m.from, to: m.to, delay: i * STAGGER_MS })),
      ].slice(-MAX_TRIPS),
    );
  }, [messages]);
  // Its own effect: a status change re-reads the messages within TRIP_MS and must not keep it lit.
  useEffect(() => {
    if (!flash.size) return;
    const off = setTimeout(() => setFlash(new Set()), TRIP_MS);
    return () => clearTimeout(off);
  }, [flash]);
  const tripEnd = (key: string) => setTrips((now) => now.filter((t) => t.key !== key));
  return { edges, hot, setHot, trips, tripEnd, flash };
}

// What the two lines mean, beside the zoom; only when a line shows.
function Legend() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-3 rounded-lg border border-line bg-[var(--panel)] px-2.5 py-1.5 text-[11px] text-ink-2 shadow-sm"
    >
      <span className="flex items-center gap-1.5">
        <svg width="18" height="6" aria-hidden>
          <path d="M0 3 H18" stroke="var(--ink-2)" strokeWidth="1.5" />
        </svg>
        launched
      </span>
      <span className="flex items-center gap-1.5">
        <svg width="18" height="6" aria-hidden>
          <path d="M0 3 H18" stroke="var(--ink-2)" strokeWidth="1" strokeDasharray="4 4" />
        </svg>
        messages
      </span>
    </div>
  );
}
