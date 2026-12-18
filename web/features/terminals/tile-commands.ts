import { t as tr } from "../../i18n.ts";
import type { IconName } from "../../icons.tsx";
import type { DeckCommand } from "../palette/palette.tsx";
import { MAX_TILES, type Preset } from "./grid-state.ts";

// The ⌘K commands for the Deck's last touched tile, named "N · name" in each label (grid.tsx).
// Move and Separate window only for a terminal; a full Deck is listed, disabled, with "· full".
export function tileCommands(o: {
  tile: { id: string; label: string } | undefined;
  terminal: boolean;
  decks: { id: string; ids: string[]; title: string }[];
  current: string;
  max: string | undefined;
  move: (id: string, deck: string) => void;
  maximise: (id: string | undefined) => void;
  openWindow: (id: string) => void;
  // Absent for a tile its Deck must keep (a crew's room).
  remove?: (id: string) => void;
}): DeckCommand[] {
  const { tile } = o;
  if (!tile) return [];
  const moves: DeckCommand[] = o.terminal
    ? o.decks
        .filter((m) => m.id !== o.current)
        .map((m) => {
          const full = m.ids.length >= MAX_TILES;
          return {
            key: `tile:move:${m.id}`,
            label: full
              ? tr("Move {tile} to “{deck}” · full", { tile: tile.label, deck: m.title })
              : tr("Move {tile} to “{deck}”", { tile: tile.label, deck: m.title }),
            icon: "deck",
            disabled: full,
            run: () => {
              if (!full) o.move(tile.id, m.id);
            },
          };
        })
    : [];
  const maxCommand: DeckCommand =
    o.max === tile.id
      ? {
          key: "tile:max",
          label: tr("Back to the grid from {tile}", { tile: tile.label }),
          icon: "restore",
          run: () => o.maximise(undefined),
        }
      : {
          key: "tile:max",
          label: tr("Maximize {tile}", { tile: tile.label }),
          icon: "maximize",
          run: () => o.maximise(tile.id),
        };
  const separate: DeckCommand[] = o.terminal
    ? [
        {
          key: "tile:window",
          label: tr("Open {tile} in a separate window", { tile: tile.label }),
          icon: "external",
          run: () => o.openWindow(tile.id),
        },
      ]
    : [];
  // The header's × closes a terminal for good; taking it off the grid and leaving it running
  // is this command's (it then waits in the rail's "Outside the decks").
  const { remove } = o;
  const keep: DeckCommand[] =
    o.terminal && remove
      ? [
          {
            key: "tile:remove",
            label: tr("Remove {tile} from the grid (keeps running)", { tile: tile.label }),
            icon: "close",
            run: () => remove(tile.id),
          },
        ]
      : [];
  return [...moves, maxCommand, ...separate, ...keep];
}

// "Restart N · name in Code Mode", lent by the terminal itself (window.tsx) only while it is the
// last touched tile and a running Claude that is not restarting already.
export function codeModeCommand(o: {
  id: string;
  tile: { id: string; label: string } | undefined;
  running: boolean;
  harness: string | undefined;
  restarting: boolean;
  run: () => void;
}): DeckCommand[] {
  if (o.tile?.id !== o.id || !o.running || o.harness !== "claude" || o.restarting) return [];
  return [
    {
      key: `tile:code-mode:${o.id}`,
      label: tr("Restart {tile} in Code Mode", { tile: o.tile.label }),
      icon: "code",
      run: o.run,
    },
  ];
}

// What can be put to sleep: a running agent that comes back with its conversation.
export const canHibernate = (running: boolean, harness: string | undefined) =>
  running && (harness === "claude" || harness === "codex");

// "Hibernate N · name", lent by the terminal itself only while it is the last touched tile and a
// running agent that can come back with its conversation (Claude or Codex).
export function hibernateCommand(o: {
  id: string;
  tile: { id: string; label: string } | undefined;
  running: boolean;
  harness: string | undefined;
  run: () => void;
}): DeckCommand[] {
  if (o.tile?.id !== o.id || !canHibernate(o.running, o.harness)) return [];
  return [
    {
      key: `tile:hibernate:${o.id}`,
      label: tr("Hibernate {tile} to free memory", { tile: o.tile.label }),
      icon: "minus",
      run: o.run,
    },
  ];
}

export const PRESETS: { id: Preset; label: string; icon: IconName }[] = [
  { id: "columns", label: tr("Columns"), icon: "columns" },
  { id: "grid", label: tr("Grid"), icon: "grid" },
  { id: "main", label: tr("Main"), icon: "main" },
];

// "Layout: Columns", "Layout: Grid" and "Layout: Main", lent by the Deck (grid.tsx) while it holds
// two or more tiles and none is maximized, as the rail's layout buttons were before.
export function layoutCommands(o: {
  tiles: number;
  max: string | undefined;
  apply: (preset: Preset) => void;
}): DeckCommand[] {
  if (o.tiles < 2 || o.max) return [];
  return PRESETS.map((p) => ({
    key: `layout:${p.id}`,
    label: tr("Layout: {preset}", { preset: p.label }),
    icon: p.icon,
    run: () => o.apply(p.id),
  }));
}
