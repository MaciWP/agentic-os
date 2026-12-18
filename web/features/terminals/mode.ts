// Claude Code's permission mode, read where Claude itself says it: the footer of its screen
// ("⏸ plan mode on (shift+tab to cycle)"). Nothing else tells it: Shift+Tab writes nothing to
// the transcript, and the mode only reaches it with the next message. Measured on 2.1.328; the
// words stay whole at the start of the line down to 38 columns.

import { t } from "../../i18n.ts";

export const MODES = [
  { key: "manual", label: t("Manual"), footer: "manual mode", hint: t("asks before each tool") },
  {
    key: "accept",
    label: t("Accept edits"),
    footer: "accept edits",
    hint: t("edits without asking"),
  },
  { key: "plan", label: t("Plan"), footer: "plan mode", hint: t("plans, changes nothing") },
  {
    key: "bypass",
    label: t("Bypass"),
    footer: "bypass permissions",
    hint: t("edits and runs without confirming"),
  },
  { key: "auto", label: t("Auto"), footer: "auto mode", hint: t("a classifier decides") },
  // Not measured: outside the Shift+Tab cycle (set at launch), its footer is taken from Claude's
  // docs. It is only shown when the screen says it, never offered.
  {
    key: "dontAsk",
    label: t("Don't ask"),
    footer: "don't ask",
    hint: t("refuses what is not allowed"),
  },
] as const;
export type Mode = (typeof MODES)[number]["key"];
export const modeLabel = (mode: Mode) => MODES.find((m) => m.key === mode)?.label ?? mode;

// Anchored on the footer's own glyph at the start of a line: the same words in the
// conversation above (a message that quotes them) are not the mode.
const FOOTER = new RegExp(`^\\s*(?:⏵⏵|⏸)\\s+(${MODES.map((m) => m.footer).join("|")}) on\\b`);
// The footer is the last line, or sits above a status line or two.
const FOOTER_LINES = 8;

// The mode a screen's text names, or null when it names none (a dialog covers the footer, the
// terminal shows something else): never a guess.
export function modeOf(text: string | undefined): Mode | null {
  if (!text) return null;
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  for (const line of lines.slice(-FOOTER_LINES).reverse()) {
    const found = FOOTER.exec(line)?.[1];
    if (found) return MODES.find((m) => m.footer === found)?.key ?? null;
  }
  return null;
}

// What Claude's own prompt box holds, as its screen draws it: the lines between the last two
// rules, the first after its "❯". "" for an empty box, null when the screen shows no box (a
// dialog, another program). Wrapped lines come joined by a space: good to compare, not to copy.
const RULE = /^\s*─{10,}\s*$/;
export function boxText(text: string | undefined): string | null {
  if (!text) return null;
  const lines = text.split("\n");
  const end = lines.findLastIndex((line) => RULE.test(line));
  const start = end > 0 ? lines.slice(0, end).findLastIndex((line) => RULE.test(line)) : -1;
  const first = lines[start + 1];
  if (start < 0 || end - start < 2 || !first?.startsWith("❯")) return null;
  return [first.slice(1), ...lines.slice(start + 2, end)]
    .map((line) => line.trim())
    .join(" ")
    .trim();
}

// How a walk ended. "absent": the whole cycle went by and the mode asked for is not in it (a
// session launched without bypass has none), so it is back where it started.
export type WalkEnd = "there" | "unread" | "absent" | "stuck" | "blocked";

export type WalkIo = {
  // The mode on the screen now.
  read: () => Promise<Mode | null>;
  // One Shift+Tab.
  press: () => Promise<unknown>;
  // Whether a key may go now: the agent asks nothing. With a permission dialog open, Shift+Tab
  // changes its first option instead of the mode.
  allowed: () => Promise<boolean>;
  wait: (ms: number) => Promise<unknown>;
};

// The cycle has five modes today; one more press than that and it has gone round.
const MAX_PRESSES = 6;
// The footer changes some 200 ms after the key.
const READ_MS = 250;
const READS = 4;

// Shift+Tab towards `target`, one press at a time, reading the screen after each: the cycle is
// Claude's and depends on how the session was launched, so it is never assumed. `null` is one
// step, to whatever comes next. Stops at the first thing it cannot read.
export async function walk(target: Mode | null, io: WalkIo): Promise<WalkEnd> {
  const start = await io.read();
  if (!start) return "unread";
  if (start === target) return "there";
  let now = start;
  for (let i = 0; i < MAX_PRESSES; i++) {
    if (!(await io.allowed())) return "blocked";
    await io.press();
    let next: Mode | null = now;
    for (let r = 0; r < READS && (!next || next === now); r++) {
      await io.wait(READ_MS);
      next = await io.read();
    }
    if (!next) return "unread";
    if (next === now) return "stuck";
    if (!target || next === target) return "there";
    if (next === start) return "absent";
    now = next;
  }
  return "stuck";
}
