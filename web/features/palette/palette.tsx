import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { t as tx } from "../../i18n.ts";
import { Icon, type IconName } from "../../icons.tsx";
import {
  captureShortcut,
  isMacClient,
  shortcut,
  switchKeyLabel,
  systemKeyLabel,
} from "../../keys.ts";
import { useActiveOption } from "../../listbox.ts";
import { isOff, Modal } from "../../ui.tsx";
import { countUse } from "../observe/ui-count.ts";
import { useProjects } from "../projects/queries.ts";
import { usePullRequests } from "../prs/panel.tsx";
import {
  type BringItem,
  bringLabel,
  type Target,
  useBringMode,
  withMode,
} from "../terminals/bring.ts";
import type { LaunchSeed } from "../terminals/canvas-launch.ts";
import { ContextDialog, type ContextItem } from "../terminals/context-dialog.tsx";
import { deckSearch } from "../terminals/decks.ts";
import { HarnessDot } from "../terminals/harness.tsx";
import { LaunchDialog } from "../terminals/launch-dialog.tsx";
import { type TerminalInfo, useTerminals } from "../terminals/queries.ts";
import { useTickets } from "../tickets/queries.ts";
import {
  buildItems,
  GROUP_LABEL,
  matchItems,
  PAGES,
  type PaletteGroup,
  type PaletteItem,
} from "./items.ts";

// What the Deck lends the palette while it is open: its numbered tiles, the bring that types
// into one (and says how it went in the Deck's own notice), and the open that adds a tile.
export type DeckBridge = {
  targets: Target[];
  bring: (id: string, item: BringItem) => void;
  open: (t: TerminalInfo) => void;
};

// What the open Deck can do from the palette: rename it, close it, move it to a block.
export type DeckCommand = {
  key: string;
  label: string;
  hint?: string;
  icon: IconName;
  run: () => void;
  // Listed but refused, as a disabled menu item is: a full Deck to move into.
  disabled?: boolean;
  // Where it is listed: the open Deck's by default.
  group?: PaletteGroup;
};

// `copy` opens “Copy context” for a ticket or a PR, from the palette or a projects row.
type Palette = {
  deck: { current: DeckBridge | null };
  // Each owner's commands (the open Deck, the Canvas), by owner, so one leaving never takes
  // another's with it.
  commands: { current: Map<string, DeckCommand[]> };
  // The Canvas, while open, takes a launch to place it there; elsewhere the palette's dialog.
  launcher: { current: ((seed: LaunchSeed) => void) | null };
  show: () => void;
  shortcuts: () => void;
  copy: (item: ContextItem) => void;
};
const PaletteContext = createContext<Palette | null>(null);
export const usePalette = () => useContext(PaletteContext);

// A slot the palette reads only when it opens or picks, lent on every render and emptied on
// unmount. A ref, not state: the lender never re-renders the shell.
function useLent<T>(slot: (p: Palette) => { current: T | null }, value: T) {
  const palette = usePalette();
  useEffect(() => {
    if (palette) slot(palette).current = value;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the slot is fixed per caller.
  useEffect(
    () => () => {
      if (palette) slot(palette).current = null;
    },
    [palette],
  );
}

// The open Deck.
export const useDeckBridge = (bridge: DeckBridge) => useLent((p) => p.deck, bridge);
// The Deck list and the Canvas lend their commands the same way: on every render, gone on
// unmount, each under its own name.
export function useDeckCommands(owner: string, commands: DeckCommand[]) {
  const palette = usePalette();
  useEffect(() => {
    palette?.commands.current.set(owner, commands);
  });
  useEffect(
    () => () => {
      palette?.commands.current.delete(owner);
    },
    [palette, owner],
  );
}

// The Canvas lends its launch the same way.
export const useLaunchHere = (launch: (seed: LaunchSeed) => void) =>
  useLent((p) => p.launcher, launch);

// ⌘K anywhere. Ctrl+K too, except inside a terminal, where it is the shell's kill-line.
const isShortcut = (e: globalThis.KeyboardEvent) => {
  if (e.key.toLowerCase() !== "k" || e.altKey || e.shiftKey) return false;
  const inside = (where: string) => e.target instanceof Element && e.target.closest(where) !== null;
  // A note's editor takes ⌘K and Ctrl+K for a link (note-format.ts).
  if (inside("[data-note-editor]")) return false;
  return e.metaKey || (e.ctrlKey && !inside("[data-terminal-screen]"));
};

export function PaletteProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [copying, setCopying] = useState<ContextItem | null>(null);
  const [launching, setLaunching] = useState<LaunchSeed | null>(null);
  const [palette] = useState<Palette>(() => ({
    deck: { current: null },
    launcher: { current: null },
    commands: {
      current: new Map([
        [
          "palette",
          [
            {
              key: "launch",
              label: tx("Launch an agent…"),
              icon: "agents",
              run: () => setLaunching({}),
            },
            {
              key: "shortcuts",
              label: tx("Keyboard shortcuts"),
              icon: "question",
              run: () => setShortcutsOpen(true),
            },
          ],
        ],
      ]),
    },
    show: () => setOpen(true),
    shortcuts: () => setShortcutsOpen(true),
    copy: setCopying,
  }));
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!isShortcut(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen((v) => !v);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <PaletteContext.Provider value={palette}>
      {children}
      {open && (
        <PaletteDialog
          deckRef={palette.deck}
          commands={[...palette.commands.current.values()].flat()}
          onCopy={setCopying}
          onLaunch={(seed) =>
            palette.launcher.current ? palette.launcher.current(seed) : setLaunching(seed)
          }
          onClose={() => setOpen(false)}
        />
      )}
      {copying && <ContextDialog item={copying} onClose={() => setCopying(null)} />}
      {launching && <LaunchDialog seed={launching} onClose={() => setLaunching(null)} />}
      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}
    </PaletteContext.Provider>
  );
}

function ShortcutsModal({ onClose }: { onClose: () => void }) {
  const findKey = isMacClient() ? shortcut("F") : "Ctrl+Shift+F";
  const sections: readonly { title: string; rows: readonly [string, string][] }[] = [
    {
      title: tx("Global"),
      rows: [
        [shortcut("K"), tx("Command palette (search pages, decks, tickets, PRs)")],
        [switchKeyLabel(), tx("Switch Deck (3D stack)")],
        [shortcut(".", { shift: true }), tx("Jump to next waiting agent")],
        [systemKeyLabel(), tx("System: subscriptions, CPU, memory and restart")],
      ],
    },
    {
      title: tx("Deck & terminals"),
      rows: [
        [captureShortcut(), tx("Capture screen into active terminal")],
        [shortcut("V", { shift: true }), tx("Image history picker")],
        ["⌃⌘", tx("Hold to dictate into active agent")],
        [findKey, tx("Find in terminal")],
        ["1–9", tx("Focus tile by number in the active deck")],
      ],
    },
    {
      title: tx("Notes, Git & Code"),
      rows: [
        ["/ · j / k · e", tx("Notes: search, next/previous note, edit")],
        [`${shortcut("P")} · ⌃-`, tx("Code: quick open file, go back")],
        ["j / k · n / p · s", tx("Git: next/previous file, hunk, stage")],
      ],
    },
  ];
  return (
    <Modal title={tx("Keyboard shortcuts")} onClose={onClose}>
      <div className="flex flex-col gap-4 p-3">
        {sections.map((section) => (
          <section key={section.title} aria-label={section.title}>
            <h3 className="mb-1 px-2 text-caps font-semibold uppercase tracking-[0.07em] text-ink-2">
              {section.title}
            </h3>
            <ul className="divide-y divide-white/[0.06] rounded-lg border border-[var(--border-subtle)] bg-[var(--glass-surface-subtle)]">
              {section.rows.map(([keys, desc]) => (
                <li
                  key={keys}
                  className="flex items-center justify-between gap-4 px-3 py-2 text-xs"
                >
                  <span className="text-ink-2">{desc}</span>
                  <kbd className="shrink-0 rounded-md border border-[var(--border-hairline)] bg-white/[0.06] px-2 py-0.5 font-mono text-2xs text-ink">
                    {keys}
                  </kbd>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  );
}

type Read<T> = { isPending: boolean; isError: boolean; data?: T };

// Why the list may be short, so a missing terminal, project, ticket or PR never reads as
// "nothing matches".
export function sourceNotes(
  tickets: Read<object>,
  prs: Read<{ errors: string[] } | { disabled: true }>,
  own: { terminals: Read<object>; projects: Read<object> },
): string[] {
  const prErrors = prs.data && !isOff(prs.data) ? prs.data.errors : [];
  return [
    own.terminals.isPending && tx("Loading terminals…"),
    own.terminals.isError && tx("Could not read the terminals: none listed."),
    own.projects.isPending && tx("Loading projects…"),
    own.projects.isError && tx("Could not read the projects: none listed."),
    tickets.isPending && tx("Loading tickets…"),
    tickets.isError && tx("Jira is not responding: no tickets."),
    tickets.data && isOff(tickets.data) && tx("Jira not connected: no tickets."),
    prs.isPending && tx("Loading PRs…"),
    prs.isError && tx("GitHub is not responding: no PRs."),
    prs.data && isOff(prs.data) && tx("GitHub not connected: no PRs."),
    prErrors.length > 0 && tx("GitHub incomplete: {errors}", { errors: prErrors.join(" · ") }),
  ].filter((n): n is string => typeof n === "string");
}

export function PaletteButton() {
  const palette = usePalette();
  return (
    <button
      type="button"
      className="bar-item bar-icon"
      aria-label={tx("Search")}
      aria-keyshortcuts="Meta+K Control+K"
      title={tx("Search ({keys})", { keys: shortcut("K") })}
      onClick={() => palette?.show()}
    >
      <Icon name="search" />
    </button>
  );
}

// One row of the list. `run` is absent on a disabled row, whose `hint` says why.
type Row = {
  key: string;
  group: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  disabled?: boolean;
  run?: () => void;
};

const bringItem = (it: PaletteItem): ContextItem | null =>
  it.action.go === "ticket"
    ? { ticket: it.action.key }
    : it.action.go === "pr"
      ? { pr: { repo: it.action.repo, number: it.action.number } }
      : null;

// Read only while open: the terminals come with the shell's own stream, the rest from the
// server's caches, so a closed palette costs no request. A ticket or a PR opens a second step:
// a Deck tile to bring it to, an agent launched for it, “Copy context”, or open it.
function PaletteDialog({
  deckRef,
  commands,
  onCopy,
  onLaunch,
  onClose,
}: {
  deckRef: Palette["deck"];
  commands: DeckCommand[];
  onCopy: (item: ContextItem) => void;
  onLaunch: (seed: LaunchSeed) => void;
  onClose: () => void;
}) {
  // Pain C5b: one use per opening, however it opened (⌘K, the header, a page). StrictMode runs
  // this twice in dev only, so a dev session counts two; the served build counts one.
  useEffect(() => countUse("palette.open"), []);
  const navigate = useNavigate();
  const deck = deckRef.current;
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [bringing, setBringing] = useState<PaletteItem | null>(null);
  const terminalsRead = useTerminals();
  const terminals = terminalsRead.data?.terminals ?? [];
  const projects = useProjects();
  const tickets = useTickets();
  const prs = usePullRequests();
  // The same choice as the Deck's rail: content alone, or with the task.
  const [bringMode] = useBringMode();

  useEffect(() => {
    const back = document.activeElement;
    dialog.current?.showModal();
    return () => {
      if (back instanceof HTMLElement) back.focus();
    };
  }, []);

  const go = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const toRow = (it: PaletteItem): Row => {
    const a = it.action;
    const base = { key: it.key, group: GROUP_LABEL[it.group], label: it.label, hint: it.hint };
    switch (a.go) {
      case "page":
        return {
          ...base,
          icon: <Icon name={PAGES.find((p) => p.to === a.to)?.icon ?? "home"} />,
          run: go(() => void navigate({ to: a.to })),
        };
      case "terminal": {
        const t = terminals.find((x) => x.id === a.id);
        return {
          ...base,
          icon: t ? <HarnessDot kind={t.harness} /> : null,
          ...(!t
            ? { disabled: true, hint: it.hint }
            : {
                run: go(() =>
                  deck
                    ? deck.open(t)
                    : void navigate({ to: "/terminals", search: deckSearch({ t: t.id }) }),
                ),
              }),
        };
      }
      case "command": {
        const c = commands.find((x) => x.key === a.key);
        return {
          ...base,
          icon: <Icon name={c?.icon ?? "deck"} />,
          ...(c && !c.disabled ? { run: go(c.run) } : { disabled: true }),
        };
      }
      case "node":
        return {
          ...base,
          icon: <Icon name="folder" />,
          run: go(() => void navigate({ to: "/terminals", search: deckSearch({ node: a.node }) })),
        };
      default: {
        const item = bringItem(it);
        return {
          ...base,
          icon: <Icon name={a.go === "pr" ? "pr" : "ticket"} />,
          run: item
            ? () => {
                setBringing(it);
                setActive(0);
              }
            : go(() => openItem(it)),
        };
      }
    }
  };
  const openItem = (it: PaletteItem) => {
    const a = it.action;
    if (a.go === "ticket") void navigate({ to: "/tickets/$key", params: { key: a.key } });
    if (a.go === "pr") window.open(a.url, "_blank", "noopener");
  };

  const what = bringing && bringItem(bringing);
  const whatLabel = what ? bringLabel(what) : "";
  const rows: Row[] =
    bringing && what
      ? [
          ...(deck?.targets ?? []).map(
            (t): Row => ({
              key: t.id,
              group: tx("Move {what} to…", { what: whatLabel }),
              label: t.name,
              icon: <span className="tile-num">{t.n}</span>,
              ...(t.blocked
                ? { disabled: true, hint: t.blocked }
                : { run: go(() => deck?.bring(t.id, withMode(what, bringMode))) }),
            }),
          ),
          {
            key: "launch",
            group: tx("Or"),
            label: tx("Launch an agent for it"),
            icon: <Icon name="agents" />,
            run: go(() => onLaunch("ticket" in what ? { ticket: what.ticket } : { pr: what.pr })),
          },
          {
            key: "copy",
            group: tx("Or"),
            label: tx("Copy context"),
            hint: tx("To paste it anywhere"),
            icon: <Icon name="copy" />,
            run: go(() => onCopy(what)),
          },
          {
            key: "open",
            group: tx("Or"),
            label:
              bringing.action.go === "pr" ? tx("Open the PR on GitHub") : tx("Open the ticket"),
            icon: <Icon name={bringing.action.go === "pr" ? "external" : "ticket"} />,
            run: go(() => openItem(bringing)),
          },
        ]
      : matchItems(
          buildItems({
            terminals,
            projects: projects.data,
            tickets: tickets.data && !isOff(tickets.data) ? tickets.data.tickets : undefined,
            prs: prs.data && !isOff(prs.data) ? prs.data.prs : undefined,
            commands,
          }),
          query,
        ).map(toRow);
  const {
    at,
    activeId,
    optionId,
    setActive,
    onKeyDown: moveOrChoose,
  } = useActiveOption(rows.length, "palette-opt");

  const notes = bringing ? [] : sourceNotes(tickets, prs, { terminals: terminalsRead, projects });

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) =>
    moveOrChoose(e, (i) => rows[i]?.run?.());

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop closes; Esc is the dialog's own.
    <dialog
      ref={dialog}
      aria-label={
        bringing
          ? deck
            ? tx("Move {what} to a terminal", { what: whatLabel })
            : tx("What to do with {what}", { what: whatLabel })
          : tx("Search")
      }
      className="palette"
      onClose={onClose}
      // The open state drops in the same event as the dialog: its `close` event comes a task
      // later, and a ⌘K in between would toggle the stale `open` shut instead of reopening.
      onCancel={(e) => {
        // Esc in the second step goes back to the search, not out of the palette.
        if (!bringing) return onClose();
        e.preventDefault();
        setBringing(null);
        setActive(0);
        input.current?.focus();
      }}
      onClick={(e) => e.target === dialog.current && onClose()}
    >
      <div className="flex items-center gap-2 border-b border-glass-line px-3">
        <Icon name="search" />
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          aria-label={
            bringing
              ? deck
                ? tx("Choose the terminal")
                : tx("Choose what to do")
              : tx("Search pages, terminals, projects, tickets or PRs")
          }
          placeholder={
            bringing
              ? tx("{what} (Esc goes back)", {
                  what: deck ? tx("Move {what} to…", { what: whatLabel }) : whatLabel,
                })
              : tx("Go to a page, terminal, project, ticket or PR…")
          }
          className="h-11 min-w-0 flex-1 bg-transparent text-sm outline-none"
          value={bringing ? "" : query}
          readOnly={Boolean(bringing)}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      <div id="palette-list" role="listbox" aria-label={tx("Results")} className="option-list">
        {rows.map((r, i) => (
          <PaletteRow
            key={r.key}
            row={r}
            id={optionId(i)}
            head={i === 0 || rows[i - 1]?.group !== r.group}
            selected={i === at}
            onHover={() => setActive(i)}
          />
        ))}
        {rows.length === 0 && (
          <div role="presentation" className="px-3 py-3 text-xs text-ink-2">
            {tx("Nothing matches “{query}”.", { query })}
          </div>
        )}
      </div>
      <p className="flex flex-wrap gap-x-3 border-t border-glass-line px-3 py-1.5 text-2xs text-ink-2">
        {notes.map((n) => (
          <span key={n}>{n}</span>
        ))}
        <span className="ml-auto">
          {bringing
            ? tx("↑↓ move · Enter choose · Esc back")
            : tx("↑↓ move · Enter choose · Esc close")}
        </span>
      </p>
    </dialog>
  );
}

function PaletteRow({
  row,
  id,
  head,
  selected,
  onHover,
}: {
  row: Row;
  id: string;
  head: boolean;
  selected: boolean;
  onHover: () => void;
}) {
  return (
    <>
      {head && (
        <div role="presentation" aria-hidden className="option-head">
          {row.group}
        </div>
      )}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: keys reach the row through the combobox. */}
      <div
        id={id}
        role="option"
        tabIndex={-1}
        aria-selected={selected}
        aria-disabled={row.disabled || undefined}
        className="option"
        onMouseMove={onHover}
        onClick={() => row.run?.()}
      >
        <span className="sr-only">{row.group}: </span>
        {/* Icons hide themselves; a tile's number stays readable. */}
        <span className="grid w-4 shrink-0 place-items-center">{row.icon}</span>
        <span className="truncate">{row.label}</span>
        {row.hint && (
          <span className="ml-auto min-w-0 max-w-[50%] truncate text-ink-2">{row.hint}</span>
        )}
      </div>
    </>
  );
}
