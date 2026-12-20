import { describe, expect, test } from "bun:test";
import {
  captureShortcut,
  isCaptureKey,
  isFindKey,
  isSwitchKey,
  shortcut,
  switchKeyLabel,
} from "./keys.ts";

describe("shortcut", () => {
  test("names the key this keyboard has: ⌘ on a Mac, Ctrl elsewhere", () => {
    expect(shortcut("K", { mac: true })).toBe("⌘K");
    expect(shortcut("K", { mac: false })).toBe("Ctrl+K");
    expect(shortcut("V", { mac: true, shift: true })).toBe("⌘⇧V");
    expect(shortcut("V", { mac: false, shift: true })).toBe("Ctrl+Shift+V");
  });
});

// A key press as the shortcut checks read it.
const key = (
  code: string,
  mods: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean },
) => ({
  code,
  ctrlKey: Boolean(mods.ctrl),
  metaKey: Boolean(mods.meta),
  shiftKey: Boolean(mods.shift),
  altKey: Boolean(mods.alt),
});

describe("isCaptureKey", () => {
  test("⌃⌘4 on a Mac, Ctrl+Shift+4 elsewhere, told by the key's place", () => {
    expect(isCaptureKey(key("Digit4", { ctrl: true, meta: true }), true)).toBe(true);
    expect(isCaptureKey(key("Digit4", { ctrl: true, shift: true }), false)).toBe(true);
    expect([captureShortcut(true), captureShortcut(false)]).toEqual(["⌃⌘4", "Ctrl+Shift+4"]);
  });

  test("the system's own captures, AltGr and the other digits are not it", () => {
    // ⌘⇧4 is macOS's own; Ctrl+Alt is AltGr on a Spanish keyboard (AltGr+4 types ~).
    expect(isCaptureKey(key("Digit4", { meta: true, shift: true }), true)).toBe(false);
    expect(isCaptureKey(key("Digit4", { ctrl: true, meta: true, shift: true }), true)).toBe(false);
    expect(isCaptureKey(key("Digit4", { ctrl: true, alt: true }), false)).toBe(false);
    expect(isCaptureKey(key("Digit4", { ctrl: true, shift: true }), true)).toBe(false);
    expect(isCaptureKey(key("Digit4", { ctrl: true, meta: true }), false)).toBe(false);
    expect(isCaptureKey(key("Digit3", { ctrl: true, meta: true }), true)).toBe(false);
    expect(isCaptureKey(key("Numpad4", { ctrl: true, shift: true }), false)).toBe(false);
  });
});

describe("isSwitchKey", () => {
  const key = (code: string, mods: { alt?: boolean; meta?: boolean; ctrl?: boolean } = {}) => ({
    code,
    altKey: mods.alt ?? true,
    metaKey: mods.meta ?? false,
    ctrlKey: mods.ctrl ?? false,
  });
  test("is ⌥Tab on a Mac, where ⌥Q types a letter", () => {
    expect(isSwitchKey(key("Tab"), true)).toBe(true);
    expect(isSwitchKey(key("KeyQ"), true)).toBe(false);
    expect(switchKeyLabel(true)).toBe("⌥⇥");
  });
  test("is Alt+Q elsewhere, since Windows keeps Alt+Tab", () => {
    expect(isSwitchKey(key("KeyQ"), false)).toBe(true);
    expect(isSwitchKey(key("Tab"), false)).toBe(false);
    expect(switchKeyLabel(false)).toBe("Alt+Q");
  });
  test("needs Alt alone among ⌘, Ctrl and Alt", () => {
    expect(isSwitchKey(key("Tab", { alt: false }), true)).toBe(false);
    expect(isSwitchKey(key("Tab", { meta: true }), true)).toBe(false);
    expect(isSwitchKey(key("KeyQ", { ctrl: true }), false)).toBe(false);
  });
});

describe("isFindKey", () => {
  test("⌘F on a Mac, Ctrl+Shift+F elsewhere; a bare Ctrl+F stays the shell's", () => {
    expect(isFindKey(key("KeyF", { meta: true }), true)).toBe(true);
    expect(isFindKey(key("KeyF", { ctrl: true, shift: true }), false)).toBe(true);
    expect(isFindKey(key("KeyF", { ctrl: true }), false)).toBe(false);
    expect(isFindKey(key("KeyF", { ctrl: true }), true)).toBe(false);
    expect(isFindKey(key("KeyF", { meta: true, shift: true }), true)).toBe(false);
    expect(isFindKey(key("KeyF", { meta: true, alt: true }), true)).toBe(false);
  });
});
