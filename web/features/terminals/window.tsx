import { isAgentHarness } from "../../../shared/harness-capabilities.ts";
import { draftTranscriptions } from "./drafts.ts";
import "@xterm/xterm/css/xterm.css";
import "./scrollbar.css";
import { useQueryClient } from "@tanstack/react-query";
import type { Terminal } from "@xterm/xterm";
import { type DragEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useAccess } from "../../access.ts";
import { t as tr } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { spinRef, workBarRef } from "../../motion.ts";
import { ConfirmDialog, errorText } from "../../ui.tsx";
import { useDeckCommands } from "../palette/palette.tsx";
import { DictationButton, DictationOverlay } from "../voice/dictation-button.tsx";
import { useDictation, useVoice } from "../voice/use-dictation.ts";
import { agentStyle, agentTone, useAgentTones } from "./agent-tone.ts";
import { attachPicked, attachTerminalFiles } from "./attachments.tsx";
import { useNeedsYou } from "./attention.tsx";
import {
  BRING_MIME,
  bringBlocked,
  bringErrorText,
  bringTo,
  carriesFiles,
  decodeBring,
  reportTarget,
  terminalFiles,
} from "./bring.ts";
import { publishDrafts } from "./draft-strip.tsx";
import { AgentDot } from "./harness.tsx";
import { CLOSED, ImagePicker, PasteStatus, type Picker, useImagePaste } from "./images.tsx";
import { HarnessLogo } from "./logos.tsx";
import {
  savedFontSize,
  savedView,
  saveFontSize,
  saveView,
  TouchDock,
  usePhone,
  useTouchLayout,
} from "./mobile.tsx";
import {
  PhasePill,
  phaseOf,
  rowText,
  shortPath,
  TERM_ICON,
  terminalHover,
  terminalState,
  waitKindOf,
} from "./panel.tsx";
import { PhoneDock, PhoneMenu, terminalMenu } from "./phone-chrome.tsx";
import { useDeck } from "./place.ts";
import {
  kindLabel,
  markSays,
  type TerminalInfo,
  terminalLabel,
  useCloseTerminal,
  useOpenFolder,
  useRenameTerminal,
  useResumeTerminal,
  useTerminalAction,
  useTerminals,
} from "./queries.ts";
import { ConversationReader, canRead } from "./reader.tsx";
import { ReaderComposer } from "./reader-controls.tsx";
import { StopDialog } from "./stop-dialog.tsx";
import { TerminalSearch } from "./terminal-search.tsx";
import { useTerminal } from "./terminal-socket.ts";
import { canHibernate, codeModeCommand, hibernateCommand } from "./tile-commands.ts";
import {
  actionError,
  bannerFor,
  EnvNext,
  exitText,
  MoreMenu,
  NameField,
  ToolGroup,
} from "./window-parts.tsx";

// One terminal, live: the popped-out window and the embedded views use it. Only one view
// holds a terminal at a time. `take` lets the first attach displace the view holding it (an
// explicit open); otherwise, and on every automatic retry, the host keeps that view and this
// one offers "Bring here". A view never takes a terminal back on its own.
// `onOpen` shows a terminal this view started (the next step after an env create) in its place.
// `lead` goes before the name (the Deck's tile number), `actions` after the header's own icons
// (the Deck tile's goal, Move and Separate window) and `pinned` last, never folded into
// "⋯" (the tile's Maximize and Remove); `overlay` sits
// over the screen without resizing it (the tile's replies to a finished turn). A new
// `focusSeq` puts the keys here.
// `drag` makes the header the handle that moves the view (the Deck's tiles), except while
// renaming, so the name field keeps its text selection.
type HeaderDrag = { onDragStart: (e: DragEvent<HTMLElement>) => void; onDragEnd: () => void };
type ViewProps = {
  id: string;
  take?: boolean;
  autoFocus?: boolean;
  actions?: ReactNode;
  pinned?: ReactNode;
  lead?: ReactNode;
  overlay?: ReactNode;
  focusSeq?: number;
  drag?: HeaderDrag;
  // Whether the phone's dock offers this terminal on a page of its own ("Full screen").
  expand?: boolean;
  // No header: the host shows the name, the state and its own actions (the Canvas's open card).
  compact?: boolean;
  // Shown full-width (maximized tile or standalone window): Read mode enables the KPI
  // strip and centered 78ch focus sheet.
  maximized?: boolean;
  onOpen: (terminal: TerminalInfo) => void;
  // Stop and close removed the terminal: the host takes its tile off the Deck (tile.tsx).
  onGone?: () => void;
};

// Keyed by id: a view switched to another terminal starts over, so a "Bring here" given to
// the previous one never carries to the next.
export const TerminalView = (props: ViewProps) => <View key={props.id} {...props} />;

function View({
  id,
  take = false,
  autoFocus = true,
  actions,
  pinned,
  lead,
  overlay,
  focusSeq,
  drag,
  expand = true,
  compact = false,
  maximized = false,
  onOpen,
  onGone,
}: ViewProps) {
  const desktop = useAccess().data?.desktop;
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const [font, setFont] = useState(savedFontSize);
  // Read once per connection, when the terminal is made; later changes go through `refit`.
  const fontRef = useRef(font);
  fontRef.current = font;
  const list = useTerminals().data;
  const info = list?.terminals.find((t) => t.id === id);
  const tones = useAgentTones(info);
  // Read by the touch handling, set up once per connection.
  const harness = useRef(info?.harness);
  harness.current = info?.harness;
  const action = useTerminalAction();
  const rename = useRenameTerminal();
  const resume = useResumeTerminal();
  const openFolder = useOpenFolder();
  const [editing, setEditing] = useState(false);
  // Side-by-side Read + live Terminal while maximized on desktop.
  const [split, setSplit] = useState(false);
  // A rename ended with Enter or Esc gives the keys back to the title; one ended by a click
  // elsewhere leaves them where the click put them.
  const titleRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (wasEditing.current && !editing && lost) titleRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const [notice, setNotice] = useState<string | null>(null);
  // Stop asks first, then closes the terminal for good.
  const [stopAsking, setStopAsking] = useState(false);
  const [picker, setPicker] = useState<Picker>(CLOSED);
  const canInsert = useRef(false);
  const images = useImagePaste(id, setNotice, canInsert);
  // Read by the terminal's paste handler, which is set up once per connection.
  const pasteFiles = useRef(images.paste);
  const captureImage = useRef(images.capture);
  captureImage.current = images.capture;
  // ⌘F's search over the screen; the key handler opens it, set once per connection.
  const [finding, setFinding] = useState(false);
  const openFind = useRef(() => setFinding(true));
  const client = useQueryClient();
  const voice = useVoice().data;
  const phone = usePhone();
  // A terminal opens on its screen; Read, the conversation from the transcript, is one click
  // away, and each terminal keeps the view it was left on.
  const [view, setView] = useState(() => savedView(id));
  const readable = canRead(info);
  // Compact, the host has its own way to the conversation: the terminal shows.
  const reading = readable && view === "read" && !compact;
  // Dictated text goes in as a paste, as Cmd+V would put it: never followed by Enter. The
  // server pastes it, so it lands even when this view was left before the text came back. On a
  // phone, and while reading, it goes to the composer instead, to be read before it is sent.
  const dictation = useDictation(
    id,
    () => !phone && !reading && termRef.current?.focus(),
    (message) => setNotice(tr("Could not transcribe: {message}.", { message })),
    phone || reading ? draftTranscriptions : undefined,
    // Released in a card's own field (its question's "Other…"), the text goes there.
    () => setNotice(tr("The field had closed when the text came back: it is in the message box.")),
  );
  // Read by the terminal's key handler, which is set up once per connection.
  const dictate = useRef(dictation);
  dictate.current = dictation;
  const canDictate = useRef(false);
  const { sendInput, refit, status, exit, reattach, drafts } = useTerminal(id, {
    take,
    autoFocus,
    host,
    termRef,
    font: fontRef,
    harness,
    dictate,
    canDictate,
    setPicker,
    pasteFiles,
    captureImage,
    openFind,
    onNotice: setNotice,
  });
  // The draft's images show on the shelf beside the terminals, never over this screen.
  useEffect(() => publishDrafts(id, drafts), [id, drafts]);
  useEffect(() => () => publishDrafts(id, []), [id]);

  // The list is not polled: a window that loaded it while the server was away reads it
  // again once its terminal is live.
  useEffect(() => {
    if (status.kind === "live" && !info) void client.invalidateQueries({ queryKey: ["terminals"] });
  }, [status.kind, info, client]);

  // Focusing the tile focuses where it types: the composer while reading, else the terminal.
  const composerRef = useRef<HTMLDivElement>(null);
  const focusInput = () => {
    const box = reading ? composerRef.current?.querySelector("textarea") : null;
    if (box) box.focus();
    else termRef.current?.focus();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new focus request focuses.
  useEffect(() => {
    if (focusSeq) focusInput();
  }, [focusSeq]);
  // A view switched from the header focuses where the new view types once it has drawn: a frame
  // asked for in the click reads the view before the switch, so "Read" focused the xterm, which
  // reading makes inert.
  const viewFocus = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the switch it asked for focuses.
  useEffect(() => {
    if (!viewFocus.current) return;
    viewFocus.current = false;
    focusInput();
  }, [reading]);

  // The terminal focused last is where ⌃⌘4 types its capture, from any app on the Mac.
  const target = info && `${terminalLabel(info)} · ${shortPath(info.cwd)}`;
  useEffect(() => {
    const el = host.current;
    if (!el || !target) return;
    const focused = () => reportTarget(id, target);
    if (el.contains(document.activeElement)) focused();
    el.addEventListener("focusin", focused);
    return () => el.removeEventListener("focusin", focused);
  }, [id, target]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `refit` is a ref from useTerminal; only the size changes.
  useEffect(() => {
    const term = termRef.current;
    if (!term || term.options.fontSize === font) return;
    term.options.fontSize = font;
    refit.current();
  }, [font]);

  const running = info?.state === "running" && !exit;
  const live = running && status.kind === "live";
  canInsert.current = live && !reading;
  const onFiles = (files: File[], notice: string | null = null) => {
    if (!reading) return images.paste(files, notice);
    if (notice) setNotice(notice);
    void attachTerminalFiles(id, files);
  };
  pasteFiles.current = onFiles;
  const touch = useTouchLayout();
  // The phone's composer sends a coordination message instead of typing.
  const [message, setMessage] = useState(false);
  const agent = Boolean(info && isAgentHarness(info.harness));
  const needsYou = useNeedsYou(id);
  const state = info ? terminalState(info, needsYou) : "";
  // The header shows work only while nothing waits on the user.
  const atWork = info !== undefined && !needsYou && phaseOf(info).key === "working";
  // "Restart" cuts a turn in progress: the agent works, also while a subagent's permission
  // makes the header read "asks".
  const working = info?.state === "running" && info.agent?.state === "working";
  const restarting =
    action.isPending &&
    (action.variables?.action === "restart" || action.variables?.action === "code-mode");
  // Same terminal, same id: the window attaches to the new process once the host answers.
  // "code-mode" starts a new Claude session there with Code Mode on.
  const restart = (kind: "restart" | "code-mode" = "restart") => {
    setNotice(null);
    action.mutate(
      { id, action: kind },
      {
        onSuccess: () => reattach(false),
        onError: (err) => setNotice(tr("Could not restart: {error}", { error: actionError(err) })),
      },
    );
  };
  // The microphone is the browser's, so a remote device dictates too; the Mac only transcribes.
  const dictable = Boolean(live && !bringBlocked(info));
  canDictate.current = dictable && Boolean(voice?.configured);
  const changeView = (next: typeof view) => {
    setView(next);
    saveView(id, next);
  };
  const changeFont = (size: number) => {
    setFont(size);
    saveFontSize(size);
  };
  // Reading never needs the terminal here either, so it never offers to bring it.
  const hibernated = info?.state === "hibernated";
  const banner = bannerFor(status, reading, hibernated);
  // "Resume" for a lost terminal and "Wake" for a hibernated one are the same call.
  const comeBack = (take: boolean) => {
    if (resume.isPending) return;
    setNotice(null);
    resume.mutate(id, {
      onSuccess: () => reattach(take),
      onError: (err) =>
        setNotice(
          hibernated
            ? tr("Could not wake: {error}.", { error: errorText(err) })
            : tr("Could not resume: {error}.", { error: errorText(err) }),
        ),
    });
  };

  // A ticket, a PR or images of the history dropped here, or image files from the system (they
  // are pasted as Cmd+V pastes them); in the Deck the tile takes the app's own drops first.
  // Drops on the image picker are not drops on this terminal, though React bubbles them out of
  // its portal.
  const ownDrop = (e: DragEvent<HTMLElement>) =>
    (e.dataTransfer.types.includes(BRING_MIME) || carriesFiles(e.dataTransfer)) &&
    e.currentTarget.contains(e.target as Node) &&
    !bringBlocked(info);
  // Every action in sight, as an icon. On a touch screen that is not a phone the secondary ones
  // go into "⋯" (at a size a finger can hit); a phone's has its own menu, in words (PhoneMenu).
  const secondary = (
    <>
      {/* A desktop renames from the title (double click, F2, Enter); touch keeps the pencil in "⋯". */}
      {touch && info && !editing && (
        <button
          type="button"
          className={TERM_ICON}
          aria-label={tr("Rename")}
          title={tr("Rename")}
          onClick={() => setEditing(true)}
        >
          <Icon name="pencil" size={14} />
        </button>
      )}
      {actions}
      {info && desktop && (
        <button
          type="button"
          className={`${TERM_ICON} disabled:opacity-40 disabled:hover:bg-transparent`}
          aria-label={tr("Open folder")}
          title={
            list?.openFolder
              ? tr("Open {path} in the editor", { path: info.cwd })
              : tr("Open folder: add terminals.editor to config.json")
          }
          disabled={!list?.openFolder || openFolder.isPending}
          onClick={() => {
            setNotice(null);
            openFolder.mutate(id, { onError: (err) => setNotice(actionError(err)) });
          }}
        >
          <Icon name="folder" size={14} />
        </button>
      )}
    </>
  );
  // "Restart" and "Hibernate" ask first only when they would cut a turn in progress (glass ConfirmDialog).
  const [askAction, setAskAction] = useState<"restart" | "code-mode" | "hibernate" | null>(null);
  const confirmRestart = () => (working ? setAskAction("restart") : restart());
  // Always asks: Code Mode cannot resume this session, so its conversation stays behind.
  const confirmCodeMode = () => setAskAction("code-mode");
  // ⌘K "Restart N · name in Code Mode", while this is the Deck's last touched tile and a running
  // Claude; one owner per terminal, so another tile never takes it away.
  const deck = useDeck();
  const lastTile = deck?.lastTile;
  // In the Deck, the last touched tile offers it; a terminal on its own page offers it always.
  useDeckCommands(
    `tile-files:${id}`,
    info && (deck ? lastTile?.id === id : true) && !bringBlocked(info)
      ? [
          {
            key: `tile:files:${id}`,
            label: tr("Attach files to {tile}…", { tile: lastTile?.label ?? rowText(info) }),
            icon: "plus",
            run: () => {
              const input = document.createElement("input");
              input.type = "file";
              input.multiple = true;
              input.onchange = () => pasteFiles.current(Array.from(input.files ?? []));
              input.click();
            },
          },
        ]
      : [],
  );
  useDeckCommands(
    `tile-code:${id}`,
    codeModeCommand({
      id,
      tile: lastTile,
      running,
      harness: info?.harness,
      restarting,
      run: confirmCodeMode,
    }),
  );
  // Stops the process and keeps the tile: it wakes with its conversation. The host refuses an
  // agent that has no session to come back to.
  const runHibernate = () => {
    setNotice(null);
    action.mutate(
      { id, action: "hibernate" },
      {
        onSuccess: (r) => {
          if ((r as { hibernating?: boolean } | undefined)?.hibernating === false)
            setNotice(
              tr("Could not hibernate: this agent has no conversation to come back to yet."),
            );
        },
        onError: (err) =>
          setNotice(tr("Could not hibernate: {error}", { error: actionError(err) })),
      },
    );
  };
  const hibernate = () =>
    working || info?.agent?.asks ? setAskAction("hibernate") : runHibernate();
  const sleeps = canHibernate(running, info?.harness);
  useDeckCommands(
    `tile-hibernate:${id}`,
    hibernateCommand({ id, tile: lastTile, running, harness: info?.harness, run: hibernate }),
  );
  // Stop asks once, then closes for good: the same the tile's × runs, its tile off the Deck too.
  // A stopped tile left behind was one more thing to close.
  // A hibernated one has nothing to stop: the same ■ only closes it.
  const close = useCloseTerminal();
  const confirmStop = () => setStopAsking(true);
  const stopClose = () => {
    setStopAsking(false);
    close.mutate(
      { id, running },
      {
        onSuccess: onGone,
        onError: (err) => setNotice(tr("Could not close: {error}", { error: errorText(err) })),
      },
    );
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop target only; the picker's Paste button does the same from the keyboard
    <div
      className="@container term-glass flex h-full min-h-0 flex-col text-term-ink"
      // The agent's hue for its parts (the working line's spinner among them), here too so a
      // separate window, which has no tile around it (tile.tsx sets the same), has it.
      style={agentStyle(info ? agentTone(info, tones) : null)}
      // Typing in a hibernated tile wakes it; the key itself is not sent, the agent is not up yet.
      onKeyDownCapture={(e) => {
        if (!hibernated || e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key.length === 1 || e.key === "Enter") comeBack(false);
      }}
      onDragOver={(e) => {
        if (!ownDrop(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(e) => {
        if (!ownDrop(e)) return;
        e.preventDefault();
        if (carriesFiles(e.dataTransfer)) {
          try {
            onFiles(terminalFiles(e.dataTransfer));
          } catch (err) {
            setNotice(bringErrorText(err));
          }
          focusInput();
          return;
        }
        const item = decodeBring(e.dataTransfer.getData(BRING_MIME));
        if (!item) return;
        setNotice(null);
        // What is brought is typed into the terminal, so the tile shows the terminal for it:
        // text typed under the reader would go out with the next message, unseen.
        const read = reading;
        if (read) changeView("terminal");
        bringTo(id, item)
          .then(() => (read ? termRef.current?.focus() : focusInput()))
          .catch((err) =>
            setNotice(
              tr("Could not bring it to the terminal: {error}.", { error: bringErrorText(err) }),
            ),
          );
      }}
    >
      {/* The harness's chip, then what the terminal is about (the rail's text: its name,
          else the agent's session title or last prompt), which takes the room; ticket, cwd, the
          phase pill, then the actions. A narrow tile drops the cwd first, then the phase's words,
          then folds the secondary actions into "⋯" (asked of the view: a container cannot query
          itself); the text and an exit text truncate. The state's words live in the title's
          `title` and in an sr-only span. */}
      {!compact && (
        <header
          // A double click on it maximizes the tile in the Deck (tile.tsx).
          data-part="tile-header"
          className={`@container term-header-glass relative flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 @max-[20rem]:gap-0.5 border-b px-3 text-ui pointer-coarse:min-h-11 pointer-coarse:[&>a]:size-10 pointer-coarse:[&>button:not([data-part=title])]:size-10 ${
            drag && !editing ? "cursor-grab active:cursor-grabbing" : ""
          }`}
          {...(drag && !editing && { draggable: true, ...drag })}
        >
          {lead}
          {info && editing ? (
            <NameField
              initial={info.name ?? ""}
              onDone={(name) => {
                setEditing(false);
                if (name === undefined || name.trim() === (info.name ?? "")) return;
                setNotice(null);
                rename.mutate({ id, name }, { onError: (err) => setNotice(actionError(err)) });
              }}
            />
          ) : info ? (
            // An agent's dot in its own colour (agent-tone.ts), what runs as a solid pill of its
            // harness's colour, then the name in bold. The pill shows the
            // harness's mark, so the name keeps the room; it keeps its words when the
            // mark cannot say what runs (a local Claude, an env command). The sr-only line below
            // names it.
            <>
              <AgentDot tone={agentTone(info, tones)} />
              {markSays(info) ? (
                <span
                  data-part="harness"
                  className="harness-pill harness-mark shrink-0"
                  data-harness={info.harness}
                  title={kindLabel(info)}
                >
                  <HarnessLogo kind={info.harness} size={14} />
                </span>
              ) : (
                <span
                  data-part="harness"
                  className="harness-pill shrink-0"
                  data-harness={info.harness}
                >
                  {kindLabel(info)}
                </span>
              )}
              <button
                ref={titleRef}
                type="button"
                data-part="title"
                // Basis 0, so a long title never pushes the header's wrap (kept for the actions of
                // a narrow tile) onto a second row: it grows to its own width at most and
                // truncates, ahead of the cwd, which takes what is left.
                className="min-w-0 max-w-fit grow-[999] basis-0 truncate text-left font-semibold text-[0.9375rem]"
                title={terminalHover(info, state)}
                aria-description={tr("Double click, F2 or Enter to rename")}
                onDoubleClick={() => setEditing(true)}
                onKeyDown={(e) => {
                  if (e.key !== "F2" && e.key !== "Enter") return;
                  e.preventDefault();
                  setEditing(true);
                }}
              >
                {rowText(info)}
              </button>
            </>
          ) : (
            <span className="whitespace-nowrap font-semibold">{tr("Terminal")}</span>
          )}
          {/* The state's words only once connected, as before: until then the header says
            "connecting…", and tests wait on these words to know the terminal is live. */}
          {info && (
            <span className="sr-only">
              {live ? `${kindLabel(info)}, ${state}` : kindLabel(info)}
            </span>
          )}
          {info?.ticket && (
            <span className="pill min-w-0 max-w-[10rem] shrink font-mono" title={info.ticket}>
              <span className="truncate">{info.ticket}</span>
            </span>
          )}
          {/* Takes the room left, so the buttons stay right. The cwd shows only when that room is
            worth a path: a long title leaves it a sliver, which would draw a stray ellipsis. */}
          <span
            className="@container min-w-0 flex-1 truncate font-mono text-white/70"
            title={info?.cwd}
          >
            <span className="hidden @[5rem]:inline">{info && shortPath(info.cwd)}</span>
          </span>
          {/* V1: a question shows only the tile's frame and its card, so no pill; a turn that ended or
            failed keeps its pill. A working agent shows the spinner alone, in both views, in the
            agent's hue (agentTone), as the working line's spinner, in a tile and in a separate
            window: motion, not a word. Its name is the `sr-only` state
            above and the title. */}
          {info && !atWork && !(needsYou && waitKindOf(info) === "asks") && (
            <PhasePill t={info} needsYou={needsYou} />
          )}
          {atWork && (
            <span
              data-phase="working"
              title={tr("Working")}
              className="tone-run tone-ink inline-flex shrink-0 items-center"
              style={{ color: agentTone(info, tones) ?? undefined }}
            >
              {/* On the shared 8 Hz timer (web/motion.ts). `tone-run tone-ink` colours it only for a
                harness agentTone gives no hue; the inline hue wins otherwise. */}
              <span aria-hidden className="grid" data-spin="" ref={spinRef}>
                <Icon name="spinner" size={14} />
              </span>
            </span>
          )}
          {readable && !phone && (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                className={`inline-flex h-6 shrink-0 items-center rounded-md border px-2 text-xs font-medium transition-[color,background-color,border-color,transform] duration-140 [transition-timing-function:var(--ease-out)] motion-safe:active:scale-[0.97] ${
                  reading && !split
                    ? "border-[color-mix(in_oklab,var(--agent,var(--block,var(--accent)))_48%,transparent)] bg-[color-mix(in_oklab,var(--agent,var(--block,var(--accent)))_16%,transparent)] text-[color:color-mix(in_oklab,var(--agent,var(--block,var(--accent)))_72%,white)]"
                    : "border-white/12 bg-white/[0.04] text-ink hover:bg-white/[0.08]"
                }`}
                aria-label={reading ? tr("Show the terminal") : tr("Read the conversation")}
                title={reading ? tr("Show the terminal") : tr("Read the conversation")}
                onClick={() => {
                  setSplit(false);
                  viewFocus.current = true;
                  changeView(reading ? "terminal" : "read");
                }}
              >
                {reading ? tr("Terminal") : tr("Read")}
              </button>
              {maximized && (
                <button
                  type="button"
                  aria-pressed={split}
                  title={split ? tr("Close split view") : tr("Split Read and Terminal")}
                  className={`inline-flex h-6 shrink-0 items-center rounded-md border px-2 text-xs font-medium transition-[color,background-color,border-color,transform] duration-140 [transition-timing-function:var(--ease-out)] motion-safe:active:scale-[0.97] ${
                    split
                      ? "border-[color-mix(in_oklab,var(--agent,var(--block,var(--accent)))_52%,transparent)] bg-[color-mix(in_oklab,var(--agent,var(--block,var(--accent)))_18%,transparent)] text-[color:color-mix(in_oklab,var(--agent,var(--block,var(--accent)))_75%,white)]"
                      : "border-white/10 bg-transparent text-ink-2 hover:bg-white/[0.06] hover:text-ink"
                  }`}
                  onClick={() => setSplit((v) => !v)}
                >
                  {tr("Split")}
                </button>
              )}
            </div>
          )}
          {(restarting ||
            status.kind === "connecting" ||
            status.kind === "reconnecting" ||
            exit) && (
            <span
              className="ml-auto min-w-0 max-w-[60%] truncate text-ink-2"
              title={exit ? exitText(exit) : undefined}
            >
              {restarting
                ? tr("restarting…")
                : status.kind === "connecting"
                  ? tr("connecting…")
                  : status.kind === "reconnecting"
                    ? tr("reconnecting…")
                    : exit && exitText(exit)}
            </span>
          )}
          {/* The actions in three groups, a 10px gap between them and no divider: the tile's tools
            [Objective, Open folder, Images] in the secondary ink, [Restart, Stop] and the view's
            pinned ones in the ink. On a narrow tile they take a second line of the header instead
            of running off the edge. */}
          <span className="ml-auto flex shrink-0 items-center gap-2.5 pointer-coarse:[&>a]:size-10 pointer-coarse:[&>button]:size-10 @max-[30rem]:w-full @max-[30rem]:flex-wrap @max-[30rem]:justify-end @max-[30rem]:pb-1">
            <ToolGroup
              own={
                dictable &&
                !phone &&
                !reading && (
                  <DictationButton dictation={dictation} configured={Boolean(voice?.configured)} />
                )
              }
            >
              {phone ? null : touch ? <MoreMenu>{secondary}</MoreMenu> : secondary}
              {info && (
                <ImagePicker
                  id={id}
                  blocked={bringBlocked(info)}
                  picker={picker}
                  onChange={setPicker}
                  onClosed={focusInput}
                  onCapture={images.capture}
                  onFiles={onFiles}
                  onPick={reading ? (ids) => attachPicked(id, ids) : undefined}
                />
              )}
            </ToolGroup>
            {(running || hibernated) && !phone && (
              <span className="flex shrink-0 items-center gap-0.5 pointer-coarse:[&>a]:size-10 pointer-coarse:[&>button]:size-10 [&>button]:text-ink">
                {running && agent && (
                  <button
                    type="button"
                    className={TERM_ICON}
                    aria-label={tr("Restart")}
                    title={working ? tr("Cut the turn and restart") : tr("Restart")}
                    disabled={restarting}
                    onClick={confirmRestart}
                  >
                    <Icon name="refresh" size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className={`${TERM_ICON} hover:text-bad`}
                  aria-label={tr("Stop")}
                  title={
                    working
                      ? tr("Cut the turn and stop")
                      : hibernated
                        ? tr("Close: it is hibernated")
                        : tr("Stop")
                  }
                  onClick={confirmStop}
                >
                  <Icon name="stop" size={14} />
                </button>
              </span>
            )}
            {phone ? (
              <PhoneMenu
                font={font}
                onFont={changeFont}
                actions={
                  <>
                    {actions}
                    {pinned}
                  </>
                }
                items={terminalMenu({
                  id,
                  reading: readable ? reading : null,
                  onView: changeView,
                  onMessage: agent && !message && (() => setMessage(true)),
                  agent,
                  onRename: Boolean(info) && (() => setEditing(true)),
                  onRestart: running && agent && confirmRestart,
                  onHibernate: sleeps && hibernate,
                  onStop: (running || hibernated) && confirmStop,
                })}
              />
            ) : (
              <span className="flex shrink-0 items-center gap-0.5 pointer-coarse:[&>a]:size-10 pointer-coarse:[&>button]:size-10 [&_button]:text-ink">
                {pinned}
              </span>
            )}
          </span>
          {atWork && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden"
            >
              <span
                ref={workBarRef}
                className="block h-full w-1/3 rounded-full opacity-90 transition-transform duration-130 ease-linear motion-reduce:w-full motion-reduce:transition-none"
                style={{
                  background: `linear-gradient(90deg, transparent, ${agentTone(info, tones) ?? "var(--block, var(--accent))"}, transparent)`,
                }}
              />
            </div>
          )}
        </header>
      )}
      {notice && (
        <div role="alert" className="flex items-center gap-3 bg-term-error px-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1">{notice}</span>
          <button
            type="button"
            className={TERM_ICON}
            aria-label={tr("Dismiss notice")}
            onClick={() => setNotice(null)}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      )}
      {banner && (
        <div
          role="alert"
          className="flex items-center gap-3 border-b border-glass-line bg-white/[0.06] px-3 py-2 text-xs"
        >
          <span>{banner.text}</span>
          {banner.action && (
            <button
              type="button"
              className="rounded-md bg-term-accent px-2 py-0.5 font-medium text-[var(--on-accent)] disabled:opacity-60"
              disabled={resume.isPending}
              onClick={() => {
                if (hibernated || status.kind === "lost") comeBack(banner.take);
                else reattach(banner.take);
              }}
            >
              {banner.action}
            </button>
          )}
        </div>
      )}
      {/* Only a create has a new env to launch in; other commands end with nothing to offer. */}
      {info?.harness === "env" && info.action === "create" && (
        <EnvNext info={info} exit={exit} onOpen={onOpen} />
      )}
      {/* The margin sits here, not on the screen: the fit takes the screen's whole box for rows,
          padding included, and the last row would fall under the bottom edge. When maximized with
          Split active, Read sits beside the live interactive terminal instead of covering it. */}
      {(() => {
        const splitActive = maximized && readable && !phone && split && Boolean(info);
        const readerFooter = !phone && info && (
          // The box keeps pasted images until Send (attachments.tsx); Cmd+Shift+V opens
          // this terminal's history, whose Attach puts them there too.
          // biome-ignore lint/a11y/noStaticElementInteractions: the box's own shortcut, caught as it bubbles
          <div
            ref={composerRef}
            onKeyDown={(e) => {
              if (e.key.toLowerCase() !== "v" || !e.shiftKey || !(e.metaKey || e.ctrlKey)) return;
              e.preventDefault();
              setPicker((p) => (p.open ? p : { ...CLOSED, open: true }));
            }}
          >
            <ReaderComposer
              info={info}
              onTerminal={() => (splitActive ? setSplit(false) : changeView("terminal"))}
              id={id}
              enabled={running}
              dictation={dictation}
              voice={dictable ? voice?.configured : false}
              dense
              held={info.agent?.asks === "permission"}
              label={tr("Message to {name}", { name: kindLabel(info) })}
            />
          </div>
        );
        return (
          <div
            className={`relative flex min-h-0 flex-1 ${splitActive ? "flex-row divide-x divide-white/[0.08]" : "flex-col px-2 py-1.5"}`}
          >
            {splitActive && info && (
              <div className="flex min-h-0 min-w-0 flex-[1.15] flex-col">
                <ConversationReader
                  info={info}
                  font={font - 1}
                  status
                  maximized
                  embedded
                  onTerminal={() => setSplit(false)}
                  footer={readerFooter}
                />
              </div>
            )}
            {/* While reading (non-split), the screen keeps its size underneath but takes no keys or clicks. */}
            <div
              ref={host}
              data-terminal-screen
              inert={reading && !splitActive}
              className={`min-h-0 flex-1 overflow-hidden ${splitActive ? "px-2 py-1.5" : ""} ${reading && !splitActive ? "invisible" : ""}`}
            />
            {(!reading || splitActive) && overlay}
            {finding && (!reading || splitActive) && (
              <TerminalSearch
                termRef={termRef}
                onClose={() => {
                  setFinding(false);
                  termRef.current?.focus();
                }}
              />
            )}
            <DictationOverlay dictation={dictation} />
            <PasteStatus
              pasting={images.pasting}
              onHistory={(marks) => setPicker({ open: true, marks, uploading: false })}
            />
            {/* Over the screen, not instead of it: the terminal keeps its size underneath. */}
            {reading && !splitActive && info && (
              <ConversationReader
                info={info}
                font={phone ? font : font - 1}
                status={!phone}
                maximized={maximized && !phone}
                onTerminal={() => changeView("terminal")}
                footer={readerFooter}
              />
            )}
          </div>
        );
      })()}
      {phone ? (
        <PhoneDock
          id={id}
          enabled={running}
          live={live}
          send={(data) => sendInput.current(data)}
          keysShown={!reading}
          asks={Boolean(info?.agent?.asks)}
          message={agent && message}
          onType={() => setMessage(false)}
          dictation={dictation}
          voice={voice?.configured}
        />
      ) : (
        <TouchDock
          id={id}
          agent={agent}
          enabled={running}
          live={live}
          send={(data) => sendInput.current(data)}
          view={readable ? view : undefined}
          expand={expand ? `/terminal/${encodeURIComponent(id)}` : undefined}
          onView={changeView}
          font={font}
          onFont={changeFont}
        />
      )}
      {stopAsking && (
        <StopDialog
          name={info ? terminalLabel(info) : id}
          keep={false}
          asleep={hibernated}
          onChoose={stopClose}
          onClose={() => setStopAsking(false)}
        />
      )}
      {askAction === "code-mode" && (
        <ConfirmDialog
          title={tr("Restart in Code Mode")}
          body={
            working
              ? tr(
                  "Cut the turn and restart in Code Mode? A new Claude session starts here, without this conversation and with the mods in terminals.codeModeOff off (no workboard plan, dock or Log Pose).",
                )
              : tr(
                  "Restart in Code Mode? A new Claude session starts here, without this conversation and with the mods in terminals.codeModeOff off (no workboard plan, dock or Log Pose).",
                )
          }
          confirmLabel={tr("Restart in Code Mode")}
          danger
          onConfirm={() => restart("code-mode")}
          onClose={() => setAskAction(null)}
        />
      )}
      {askAction === "restart" && (
        <ConfirmDialog
          title={tr("Restart")}
          body={tr("Cut the turn and restart?")}
          confirmLabel={tr("Restart")}
          danger
          onConfirm={() => restart()}
          onClose={() => setAskAction(null)}
        />
      )}
      {askAction === "hibernate" && (
        <ConfirmDialog
          title={tr("Hibernate")}
          body={tr("Cut the turn and hibernate the agent?")}
          confirmLabel={tr("Hibernate")}
          danger
          onConfirm={runHibernate}
          onClose={() => setAskAction(null)}
        />
      )}
    </div>
  );
}
