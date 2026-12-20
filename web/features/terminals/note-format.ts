import { isMacClient } from "../../keys.ts";

// Markdown help for a note's text: pure steps on (text, selection), so the tests drive them
// without a browser. Each returns the new text and what stays selected.
export type Edit = { text: string; start: number; end: number };
export type Format = "bold" | "italic" | "code" | "link" | "list";

const MARKS = { bold: "**", italic: "_", code: "`" } as const;

// Bold, italic and code wrap the selection (or an empty pair, the caret inside it), and unwrap
// a selection already wrapped. A link wraps it as `[text](url)` with `url` selected to type over.
// A list marks every selected line with "- ", or unmarks them when all already are.
export function format(kind: Format, { text, start, end }: Edit): Edit {
  if (kind === "list") return list({ text, start, end });
  const picked = text.slice(start, end);
  if (kind === "link") {
    const label = picked || "text";
    const out = `${text.slice(0, start)}[${label}](url)${text.slice(end)}`;
    const url = start + label.length + 3;
    return { text: out, start: url, end: url + 3 };
  }
  // CommonMark ignores `_` inside a word: italic within one is marked with `*`.
  const inWord = /\w/.test(text[start - 1] ?? "") || /\w/.test(text[end] ?? "");
  const mark = kind === "italic" && inWord ? "*" : MARKS[kind];
  const n = mark.length;
  if (text.slice(start - n, start) === mark && text.slice(end, end + n) === mark && end - start > 0)
    return {
      text: text.slice(0, start - n) + picked + text.slice(end + n),
      start: start - n,
      end: end - n,
    };
  return {
    text: text.slice(0, start) + mark + picked + mark + text.slice(end),
    start: start + n,
    end: end + n,
  };
}

const ITEM = /^(\s*)([-*+]|\d+[.)])\s/;

function list({ text, start, end }: Edit): Edit {
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const to = text.indexOf("\n", end);
  const stop = to < 0 ? text.length : to;
  const lines = text.slice(from, stop).split("\n");
  const all = lines.every((l) => ITEM.test(l));
  const next = lines.map((l) => (all ? l.replace(ITEM, "$1") : `- ${l}`));
  const block = next.join("\n");
  const shift = (next[0] ?? "").length - (lines[0] ?? "").length;
  return {
    text: text.slice(0, from) + block + text.slice(stop),
    start: Math.max(from, start + shift),
    end: end + block.length - (stop - from),
  };
}

// Enter on a list line goes on with the list: the same marker, a number one higher. On an
// empty item it ends the list instead, the marker dropped. Null when the caret's line is no
// list item, or there is a selection: Enter then does what it always does.
export function continueList({ text, start, end }: Edit): Edit | null {
  if (start !== end) return null;
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const line = text.slice(from, start);
  const m = line.match(/^(\s*)([-*+]|(\d+)([.)]))\s(\[[ xX]\]\s)?/);
  if (!m) return null;
  const eol = text.indexOf("\n", start);
  const after = text.slice(start, eol < 0 ? undefined : eol);
  if (line.length === m[0].length && !after.trim()) {
    const out = text.slice(0, from) + text.slice(start);
    return { text: out, start: from, end: from };
  }
  const [, indent = "", bullet = "", num, dot, task] = m;
  const marker = num ? `${Number(num) + 1}${dot}` : bullet;
  const add = `\n${indent}${marker} ${task ? "[ ] " : ""}`;
  const at = start + add.length;
  return { text: text.slice(0, start) + add + text.slice(end), start: at, end: at };
}

// ⌘ on a Mac, Ctrl elsewhere, with B, I, K: the format they stand for, or null. A Mac's Ctrl+B
// and Ctrl+K stay the text field's (back a character, cut to the line's end).
export function formatKey(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean },
  mac = isMacClient(),
): Format | null {
  if (!(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey || e.shiftKey)
    return null;
  const k = e.key.toLowerCase();
  return k === "b" ? "bold" : k === "i" ? "italic" : k === "k" ? "link" : null;
}
