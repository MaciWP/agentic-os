// Every shortcut takes ⌘ or Ctrl; its label names the one this keyboard has, because on a
// Windows browser ⌘ is no key at all.
export const isMacClient = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

export function shortcut(key: string, { shift = false, mac = isMacClient() } = {}): string {
  return mac ? `⌘${shift ? "⇧" : ""}${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;
}

// Whether a key went to a field the user types in: a page's own shortcuts leave it alone.
export const typingIn = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || el.closest("input,textarea,select") !== null);

// "Next" (features/alerts/signals.tsx): ⌘⇧. or Ctrl+Shift+., told by the key's place, since
// Shift turns "." into ">" or ":" depending on the layout. A terminal lets it through.
export function isNextKey(
  e: Pick<KeyboardEvent, "code" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey">,
  mac = isMacClient(),
): boolean {
  return (
    e.code === "Period" &&
    e.shiftKey &&
    !e.altKey &&
    (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)
  );
}

// Capture into a terminal: ⌃⌘4 on a Mac, the one AgenticCapture holds anywhere on the Mac
// (it reaches the page only when that helper is not running); Ctrl+Shift+4 elsewhere, since
// Ctrl+Win+number is the taskbar's and Ctrl+Alt is AltGr. Told by the key's place: Shift+4 is
// "$" on a Spanish keyboard.
export function isCaptureKey(
  e: Pick<KeyboardEvent, "code" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey">,
  mac = isMacClient(),
): boolean {
  return (
    e.code === "Digit4" &&
    e.ctrlKey &&
    !e.altKey &&
    (mac ? e.metaKey && !e.shiftKey : e.shiftKey && !e.metaKey)
  );
}

export const captureShortcut = (mac = isMacClient()) => (mac ? "⌃⌘4" : "Ctrl+Shift+4");

// Find in a terminal's scrollback: ⌘F on a Mac; Ctrl+Shift+F elsewhere, as Windows Terminal
// has it, since a bare Ctrl+F is the shell's "one character forward". Told by the key's place.
export function isFindKey(
  e: Pick<KeyboardEvent, "code" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey">,
  mac = isMacClient(),
): boolean {
  return (
    e.code === "KeyF" &&
    !e.altKey &&
    (mac ? e.metaKey && !e.ctrlKey && !e.shiftKey : e.ctrlKey && e.shiftKey && !e.metaKey)
  );
}

// Deck switch, Alt+Tab's gesture: Alt held, each press one Deck on (Shift: one back). On a Mac
// ⌥Tab (⌥ is the Alt key; ⌥Q would type "œ"); elsewhere Alt+Q, since Windows keeps Alt+Tab and
// Win+Tab for itself. Told by the key's place, the same on every layout.
export function isSwitchKey(
  e: Pick<KeyboardEvent, "code" | "altKey" | "metaKey" | "ctrlKey">,
  mac = isMacClient(),
): boolean {
  return e.code === (mac ? "Tab" : "KeyQ") && e.altKey && !e.metaKey && !e.ctrlKey;
}

export const switchKeyLabel = (mac = isMacClient()) => (mac ? "⌥⇥" : "Alt+Q");

// The system dialogs (features/system/open.ts): ⌥⌘S on a Mac, Alt+Shift+S elsewhere (Ctrl+Alt is
// AltGr). Told by the key's place: ⌥S types "ß". A terminal lets it through.
export function isSystemKey(
  e: Pick<KeyboardEvent, "code" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey">,
  mac = isMacClient(),
): boolean {
  return (
    e.code === "KeyS" &&
    e.altKey &&
    !e.ctrlKey &&
    (mac ? e.metaKey && !e.shiftKey : e.shiftKey && !e.metaKey)
  );
}

export const systemKeyLabel = (mac = isMacClient()) => (mac ? "⌥⌘S" : "Alt+Shift+S");
