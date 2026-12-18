import type { IBufferCell, IDisposable, ILink, Terminal } from "@xterm/xterm";

// Paths written as plain text in a terminal (agy's `data/x/index.html`, `~/.gemini/plan.md`, a
// `web/` folder) become links; a click asks the server to open them (terminals/open-path.ts).
// What counts as a path is strict, so prose with a slash ("Mac/PC") stays text.

// A run of path characters, with an optional `:line` or `:line:col`.
const RUN = /[\p{L}\p{N}_.@+~%/-]+(?::\d+(?::\d+)?)?/gu;
const EXT = /\.[\p{L}\p{N}]*\p{L}[\p{L}\p{N}]*(?::\d+(?::\d+)?)?$/u;

function isPath(text: string): boolean {
  if (!text.includes("/")) return false;
  if (text.startsWith("~/") || text.startsWith("./") || text.startsWith("../")) return true;
  // Absolute: at least two segments, so a slash command (`/plan`) stays text.
  if (text.startsWith("/")) return /^\/[^/]+\/[^/]/.test(text);
  if (text.startsWith("~")) return false;
  const last = text.split("/").at(-1) ?? "";
  // A folder named with its slash (`web/`), or a file with an extension that has a letter.
  return last === "" ? /^[^/]{2,}\/$/.test(text) : EXT.test(last);
}

export type FoundPath = { index: number; target: string };

export function findPaths(text: string): FoundPath[] {
  const found: FoundPath[] = [];
  for (const m of text.matchAll(RUN)) {
    // A sentence's full stop or a trailing `..` is not part of the name.
    const run = m[0].replace(/\.+$/, "");
    // A `file:///…` written as text goes to the server whole, as an OSC 8 one does.
    if (/file:$/i.test(text.slice(Math.max(0, m.index - 5), m.index))) {
      if (/^\/\/\/[^/]/.test(run)) found.push({ index: m.index - 5, target: `file:${run}` });
      continue;
    }
    const before = text[m.index - 1];
    // Part of another URL (`https://…`) or of a longer word: not a path of its own.
    if (before === ":" || (before && /[\p{L}\p{N}]/u.test(before))) continue;
    if (isPath(run)) found.push({ index: m.index, target: run });
  }
  return found;
}

type Cell = { row: number; col: number; width: number };

// The text of the row `y` (0-based) and the rows it wraps into, each code unit with its cell.
function wrappedText(term: Terminal, y: number) {
  const buf = term.buffer.active;
  let top = y;
  while (top > 0 && y - top < 20 && buf.getLine(top)?.isWrapped) top--;
  let bottom = y;
  while (bottom - y < 20 && buf.getLine(bottom + 1)?.isWrapped) bottom++;
  let text = "";
  const cells: Cell[] = [];
  let cell: IBufferCell | undefined;
  for (let row = top; row <= bottom; row++) {
    const line = buf.getLine(row);
    if (!line) break;
    for (let col = 0; col < line.length; col++) {
      cell = line.getCell(col, cell);
      const width = cell?.getWidth() ?? 1;
      // The second half of a wide character has no text of its own.
      if (!cell || width === 0) continue;
      const chars = cell.getChars() || " ";
      for (let i = 0; i < chars.length; i++) cells.push({ row, col, width });
      text += chars;
    }
  }
  return { text, cells };
}

// Registers the provider; `open` gets the path as written, the server resolves it. OSC 8 links
// come first (xterm asks its own provider before this one), so a cell never opens twice.
export function registerPathLinks(
  term: Terminal,
  open: (target: string) => void,
  hover: (target: string | null) => void,
): IDisposable {
  return term.registerLinkProvider({
    provideLinks(y, callback) {
      const { text, cells } = wrappedText(term, y - 1);
      const links: ILink[] = [];
      for (const { index, target } of findPaths(text)) {
        const first = cells[index];
        const last = cells[index + target.length - 1];
        if (!first || !last || last.row < y - 1 || first.row > y - 1) continue;
        links.push({
          range: {
            start: { x: first.col + 1, y: first.row + 1 },
            end: { x: last.col + last.width, y: last.row + 1 },
          },
          text: target,
          activate: () => open(target),
          hover: () => hover(target),
          leave: () => hover(null),
        });
      }
      callback(links.length ? links : undefined);
    },
  });
}
