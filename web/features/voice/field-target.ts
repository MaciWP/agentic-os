import { useCallback, useRef } from "react";

// A card's own text field that takes a dictation: "Other…" of a question, what to change in a
// plan, what to do instead of a permission. A dictation released with the focus in one goes
// there, not to the message box. Each field is registered for its terminal, so a field of one
// Canvas card never takes the dictation pinned to another.
// `insert` adds the text where the field keeps it and says whether it could: false once the
// field is gone (its ask answered, its card closed), and the text then goes the usual way.
type Insert = (text: string) => boolean;
const fields = new WeakMap<Element, { terminal: string; insert: { current: Insert } }>();

// Until the returned cleanup runs, `el` takes `terminal`'s dictations through `insert.current`.
export function registerField(el: Element, terminal: string, insert: { current: Insert }) {
  fields.set(el, { terminal, insert });
  return () => {
    fields.delete(el);
  };
}

// The ref of such a field. No terminal (a panel that answers several agents): not registered.
export function useDictationField(terminal: string | undefined, insert: Insert) {
  const latest = useRef(insert);
  latest.current = insert;
  return useCallback(
    (el: HTMLElement | null) => (el && terminal ? registerField(el, terminal, latest) : undefined),
    [terminal],
  );
}

// The field that has the focus now, if it takes this terminal's dictation. Read when the
// dictation is released: the text comes back later, when the focus may be elsewhere. A field
// no longer on the page by then (its ask answered in the terminal, its card closed, another
// Mesa) takes nothing: a draft kept for it would hold the text where nobody sees it.
export function fieldAtFocus(terminal: string, focused = globalThis.document?.activeElement) {
  const field = focused ? fields.get(focused) : undefined;
  if (!focused || field?.terminal !== terminal) return null;
  const { insert } = field;
  return (text: string) => focused.isConnected && insert.current(text);
}

// A dictation goes after what is already written, one space between them.
export const joinDictated = (before: string, text: string) =>
  before && !/\s$/.test(before) ? `${before} ${text}` : `${before}${text}`;
