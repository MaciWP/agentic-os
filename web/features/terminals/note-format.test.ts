import { describe, expect, test } from "bun:test";
import { continueList, format, formatKey } from "./note-format.ts";

// "a|b|c" marks the selection with two bars, "a|b" the caret with one.
const at = (marked: string) => {
  const start = marked.indexOf("|");
  const rest = marked.slice(start + 1);
  const second = rest.indexOf("|");
  const end = second < 0 ? start : start + second;
  return { text: marked.replaceAll("|", ""), start, end };
};
const show = ({ text, start, end }: { text: string; start: number; end: number }) =>
  start === end
    ? `${text.slice(0, start)}|${text.slice(start)}`
    : `${text.slice(0, start)}|${text.slice(start, end)}|${text.slice(end)}`;

describe("format", () => {
  test("bold, italic and code wrap the selection and keep it selected", () => {
    expect(show(format("bold", at("a |word| b")))).toBe("a **|word|** b");
    expect(show(format("italic", at("|x|")))).toBe("_|x|_");
    expect(show(format("code", at("run |ls| now")))).toBe("run `|ls|` now");
  });
  test("italic inside a word is marked with a star, which CommonMark reads there", () => {
    expect(show(format("italic", at("foo|bar|baz")))).toBe("foo*|bar|*baz");
    expect(show(format("italic", at("a |word| b")))).toBe("a _|word|_ b");
  });
  test("with nothing selected they leave the caret inside an empty pair", () => {
    expect(show(format("bold", at("a |")))).toBe("a **|**");
  });
  test("a selection already wrapped is unwrapped", () => {
    expect(show(format("bold", at("a **|word|** b")))).toBe("a |word| b");
  });
  test("a link keeps the text and selects the url to type over", () => {
    expect(show(format("link", at("see |docs| here")))).toBe("see [docs](|url|) here");
    expect(show(format("link", at("|")))).toBe("[text](|url|)");
  });
  test("a list marks every selected line, and unmarks them when all are marked", () => {
    expect(format("list", at("one\n|two\nthree|\nfour")).text).toBe("one\n- two\n- three\nfour");
    expect(format("list", at("|- two\n- three|")).text).toBe("two\nthree");
    expect(show(format("list", at("wo|rd")))).toBe("- wo|rd");
  });
});

describe("continueList", () => {
  test("Enter on an item goes on with the same marker, a number one higher", () => {
    expect(show(continueList(at("- one|")) ?? at("?"))).toBe("- one\n- |");
    expect(show(continueList(at("  1. one|")) ?? at("?"))).toBe("  1. one\n  2. |");
    expect(show(continueList(at("- [x] done|")) ?? at("?"))).toBe("- [x] done\n- [ ] |");
  });
  test("Enter on an empty item ends the list", () => {
    expect(show(continueList(at("- one\n- |")) ?? at("?"))).toBe("- one\n|");
  });
  test("no list line, or a selection: Enter does what it always does", () => {
    expect(continueList(at("plain|"))).toBeNull();
    expect(continueList(at("- |one|"))).toBeNull();
  });
});

describe("formatKey", () => {
  const key = (k: string, extra = {}) => ({
    key: k,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...extra,
  });
  test("⌘ on a Mac, Ctrl elsewhere, with B, I or K", () => {
    expect(formatKey(key("b"), true)).toBe("bold");
    expect(formatKey(key("I"), true)).toBe("italic");
    expect(formatKey(key("k", { metaKey: false, ctrlKey: true }), false)).toBe("link");
  });
  test("a Mac's Ctrl+K and Ctrl+B stay the field's; ⌘ is nothing elsewhere", () => {
    expect(formatKey(key("k", { metaKey: false, ctrlKey: true }), true)).toBeNull();
    expect(formatKey(key("b", { metaKey: false, ctrlKey: true }), true)).toBeNull();
    expect(formatKey(key("b"), false)).toBeNull();
  });
  test("anything else is no shortcut", () => {
    expect(formatKey(key("b", { shiftKey: true }), true)).toBeNull();
    expect(formatKey(key("b", { metaKey: false }), true)).toBeNull();
    expect(formatKey(key("x"), true)).toBeNull();
  });
});
