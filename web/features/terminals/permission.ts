// Claude's permission dialog read from the terminal's screen, so the reader can draw it as a
// card in the conversation and answer it with the keys the dialog takes. Claude records no
// structured permission request (its PermissionRequest hook carries only the asks in
// shared/agent-asks.ts), so the screen is the only source. As Claude draws it:
//
//   ────────────────────────────           a rule opens the dialog
//    Bash command                          title
//    Regenerate the diff                   what the agent says it does
//   ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
//    │ git diff -- docs/ > /tmp/w.diff     the command, in the rows the box wrapped it to
//   ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
//    Rule Bash(rm -rf *) says to ask.      why it asks
//    Do you want to proceed?
//    ❯ 1. Yes                              the marked option is the one Enter picks
//      2. No
//
// A panel drawn to the right of the conversation shares the rows; everything from its border
// on is cut. A screen that does not read as this shape gives null, and the reader shows the
// screen as it is.

export type PermissionOption = { n: number; label: string };
export type Permission = {
  title: string;
  lead: string;
  code: string | null;
  notes: string[];
  question: string;
  options: PermissionOption[];
  // The index into `options` that Enter picks now.
  selected: number;
};

const OPTION = /^\s*([❯›>])?\s*(\d)\.\s+(.+)$/;
// The keys Claude prints after an option; the card has its own buttons.
const HINT = /\s*\((?:esc|tab|shift\+tab)\)\s*$/i;
const RULE = /^\s*─{8,}\s*$/;
const DASHES = /^\s*╌{8,}\s*$/;
const BOXED = /^\s*│ ?/;
// How far up from the question the dialog may start.
const REACH = 80;

// Cuts a row at the right panel's border: the column of the `│` after the options' text, or
// one within a few columns of it (a wide character shifts the row).
function cutter(optionRow: string) {
  const at = optionRow.indexOf("│", optionRow.search(/\d\./));
  if (at < 0) return (row: string) => row.trimEnd();
  return (row: string) => {
    if (row.length <= at) return row.trimEnd();
    for (let d = 0; d <= 3; d++) {
      if (row[at - d] === "│") return row.slice(0, at - d).trimEnd();
      if (row[at + d] === "│") return row.slice(0, at + d).trimEnd();
    }
    return row.slice(0, at).trimEnd();
  };
}

// The boxed command, row by row as Claude draws it. Never rejoined: a row cut inside a word
// and a row cut between two words both reach the box's edge, so the screen cannot say whether a
// space was there, and a card that approves a command must not show another one.
const unbox = (rows: string[]) =>
  rows
    .map((r) => r.replace(BOXED, "").trimEnd())
    .join("\n")
    .trim();

export function parsePermission(screen: string): Permission | null {
  const raw = screen.replace(/ /g, " ").split("\n");
  let last = -1;
  for (let i = raw.length - 1; i >= 0 && last < 0; i--) if (OPTION.test(raw[i] ?? "")) last = i;
  if (last < 0) return null;
  // Up from the last option to the first: options, and the rows a long label wrapped onto.
  let first = last;
  for (let i = last - 1; i >= 0; i--) {
    const row = raw[i] ?? "";
    if (OPTION.test(row)) first = i;
    else if (!/^\s{4,}\S/.test(row) || row.trim().endsWith("?")) break;
  }
  const cut = cutter(raw[first] ?? "");
  const rows = raw.map(cut);

  const options: PermissionOption[] = [];
  let selected = 0;
  for (let i = first; i <= last; i++) {
    const m = OPTION.exec(rows[i] ?? "");
    if (m) {
      if (m[1]) selected = options.length;
      options.push({ n: Number(m[2]), label: (m[3] ?? "").trim() });
    } else {
      const prev = options.at(-1);
      if (prev) prev.label = `${prev.label} ${(rows[i] ?? "").trim()}`;
    }
  }
  for (const o of options) o.label = o.label.replace(HINT, "");
  if (options.length < 2) return null;

  let q = first - 1;
  while (q >= 0 && !(rows[q] ?? "").trim()) q--;
  const question = (rows[q] ?? "").trim();
  if (!question.endsWith("?")) return null;

  let start = -1;
  for (let i = q - 1; i >= Math.max(0, q - REACH) && start < 0; i--)
    if (RULE.test(rows[i] ?? "")) start = i;
  if (start < 0) return null;
  const body = rows.slice(start + 1, q);
  const t = body.findIndex((r) => r.trim());
  if (t < 0) return null;
  const title = (body[t] ?? "").trim();
  const rest = body.slice(t + 1);

  const dashes = rest.flatMap((r, i) => (DASHES.test(r) ? [i] : []));
  const text = (part: string[]) =>
    part.map((r) => r.trim()).filter((r) => r && !r.startsWith("/permissions"));
  let lead: string[];
  let code: string | null;
  let notes: string[];
  const [a, b] = dashes;
  if (a !== undefined && b !== undefined) {
    lead = text(rest.slice(0, a));
    code = unbox(rest.slice(a + 1, b)) || null;
    notes = text(rest.slice(b + 1));
  } else {
    // No box (an edit, a fetch): its first line says what, the rest is shown as drawn.
    const lines = rest.map((r) => r.trimEnd());
    const l = lines.findIndex((r) => r.trim());
    lead = l < 0 ? [] : [(lines[l] ?? "").trim()];
    const shown = l < 0 ? [] : lines.slice(l + 1);
    while (shown.length && !shown[0]?.trim()) shown.shift();
    while (shown.length && !shown.at(-1)?.trim()) shown.pop();
    code = shown.length ? shown.join("\n") : null;
    notes = [];
  }
  return { title, lead: lead.join(" "), code, notes, question, options, selected };
}

// The keys that pick option `index` from the one marked now: arrows to it, then Enter.
export function keysFor(p: Permission, index: number): ("up" | "down" | "enter")[] {
  const d = index - p.selected;
  return [...Array<"up" | "down">(Math.abs(d)).fill(d > 0 ? "down" : "up"), "enter"];
}

// Whether two reads show the same question: a click answers only the dialog it was drawn from.
export const sameAsk = (a: Permission, b: Permission) =>
  a.title === b.title &&
  a.question === b.question &&
  a.code === b.code &&
  a.options.map((o) => o.label).join("\n") === b.options.map((o) => o.label).join("\n");

// Whether the words half written in a hook's card (`w`: the permission they were written for)
// are permission `p`'s: that same wait, or the same hook run sent again after the server went
// away. Never a later ask of the same command, and never by a run id nobody gave (empty, or
// missing when the server still runs the code before it).
type Asked = { id: string; askId: string };
export const writtenFor = (w: { permit: string; askId: string } | undefined, p: Asked) =>
  w !== undefined && (w.permit === p.id || (Boolean(w.askId) && w.askId === p.askId));
