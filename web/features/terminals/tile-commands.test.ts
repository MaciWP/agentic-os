import { describe, expect, test } from "bun:test";
import {
  codeModeCommand,
  hibernateCommand,
  layoutCommands,
  tileCommands,
} from "./tile-commands.ts";

const tile = { id: "t1", label: "2 · Shell in /" };
const deck = (id: string, n: number, title = id) => ({
  id,
  title,
  ids: Array.from({ length: n }, (_, i) => `${id}-${i}`),
});

function setup(over: Partial<Parameters<typeof tileCommands>[0]> = {}) {
  const calls: string[] = [];
  const commands = tileCommands({
    tile,
    terminal: true,
    decks: [deck("main", 2), deck("review", 1, "Review"), deck("full", 6, "Full")],
    current: "main",
    max: undefined,
    move: (id, to) => calls.push(`move ${id} ${to}`),
    maximise: (id) => calls.push(`max ${id}`),
    openWindow: (id) => calls.push(`window ${id}`),
    ...over,
  });
  return { commands, calls };
}

describe("tileCommands", () => {
  test("no last tile, no commands", () => {
    expect(setup({ tile: undefined }).commands).toEqual([]);
  });

  test("a terminal gets one Move per other deck, Maximize and Separate window, each named", () => {
    const { commands } = setup();
    expect(commands.map((c) => c.label)).toEqual([
      "Move 2 · Shell in / to “Review”",
      "Move 2 · Shell in / to “Full” · full",
      "Maximize 2 · Shell in /",
      "Open 2 · Shell in / in a separate window",
    ]);
  });

  test("a full deck is disabled and its run moves nothing", () => {
    const { commands, calls } = setup();
    const full = commands.find((c) => c.key === "tile:move:full");
    const review = commands.find((c) => c.key === "tile:move:review");
    expect(full?.disabled).toBe(true);
    expect(review?.disabled).toBe(false);
    full?.run();
    review?.run();
    expect(calls).toEqual(["move t1 review"]);
  });

  test("a panel gets only Maximize", () => {
    expect(setup({ terminal: false, remove: () => {} }).commands.map((c) => c.key)).toEqual([
      "tile:max",
    ]);
  });

  test("a removable terminal is taken off the grid last, kept running", () => {
    const { commands, calls } = setup({ remove: (id) => calls.push(`remove ${id}`) });
    const keep = commands.at(-1);
    expect(keep?.label).toBe("Remove 2 · Shell in / from the grid (keeps running)");
    keep?.run();
    expect(calls).toEqual(["remove t1"]);
    // A tile its Deck must keep offers none.
    expect(setup().commands.some((c) => c.key === "tile:remove")).toBe(false);
  });

  test("the maximized tile offers Back to the grid", () => {
    const { commands, calls } = setup({ max: "t1" });
    const back = commands.find((c) => c.key === "tile:max");
    expect(back?.label).toBe("Back to the grid from 2 · Shell in /");
    back?.run();
    expect(calls).toEqual(["max undefined"]);
  });
});

describe("codeModeCommand", () => {
  const base = {
    id: "t1",
    tile,
    running: true,
    harness: "claude",
    restarting: false,
    run: () => {},
  };

  test("only for the last tile while it is a running Claude", () => {
    expect(codeModeCommand(base).map((c) => c.label)).toEqual([
      "Restart 2 · Shell in / in Code Mode",
    ]);
    expect(codeModeCommand({ ...base, tile: { id: "t2", label: "3 · x" } })).toEqual([]);
    expect(codeModeCommand({ ...base, tile: undefined })).toEqual([]);
    expect(codeModeCommand({ ...base, running: false })).toEqual([]);
    expect(codeModeCommand({ ...base, harness: "codex" })).toEqual([]);
    expect(codeModeCommand({ ...base, restarting: true })).toEqual([]);
  });

  test("runs the tile's own confirmation", () => {
    let ran = 0;
    codeModeCommand({ ...base, run: () => ran++ })[0]?.run();
    expect(ran).toBe(1);
  });
});

describe("hibernateCommand", () => {
  const base = { id: "t1", tile, running: true, harness: "claude", run: () => {} };

  test("only for the last tile while it is a running agent that can come back", () => {
    expect(hibernateCommand(base).map((c) => c.label)).toEqual([
      "Hibernate 2 · Shell in / to free memory",
    ]);
    expect(hibernateCommand({ ...base, harness: "codex" })).toHaveLength(1);
    expect(hibernateCommand({ ...base, harness: "shell" })).toEqual([]);
    expect(hibernateCommand({ ...base, harness: "grok" })).toEqual([]);
    expect(hibernateCommand({ ...base, running: false })).toEqual([]);
    expect(hibernateCommand({ ...base, tile: { id: "t2", label: "3 · x" } })).toEqual([]);
  });
});

describe("layoutCommands", () => {
  test("the three layouts, named, under the old buttons' condition: two or more tiles, none maximized", () => {
    const applied: string[] = [];
    const apply = (p: string) => applied.push(p);
    const commands = layoutCommands({ tiles: 3, max: undefined, apply });
    expect(commands.map((c) => [c.key, c.label, c.icon])).toEqual([
      ["layout:columns", "Layout: Columns", "columns"],
      ["layout:grid", "Layout: Grid", "grid"],
      ["layout:main", "Layout: Main", "main"],
    ]);
    for (const c of commands) c.run();
    expect(applied).toEqual(["columns", "grid", "main"]);
    expect(layoutCommands({ tiles: 2, max: undefined, apply })).toHaveLength(3);
    expect(layoutCommands({ tiles: 1, max: undefined, apply })).toEqual([]);
    expect(layoutCommands({ tiles: 0, max: undefined, apply })).toEqual([]);
    expect(layoutCommands({ tiles: 3, max: "t1", apply })).toEqual([]);
  });
});
