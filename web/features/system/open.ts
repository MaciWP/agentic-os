import { createStore, useStore } from "../../store.ts";

// Which system dialog is open, shared by every door to it: the status bar's groups, ⌘K and
// ⌥⌘S (keys.ts isSystemKey). `focus` names what the door pointed at: a subscription's card
// (a harness id, or agy's group), the Computer view's "processes" section or a worker's id in
// the machines view. ⌥⌘S opens the last one seen.

export type SystemView = "subs" | "pc" | "machines";
export type SystemDialog = {
  open: SystemView | "restart" | null;
  last: SystemView;
  focus: string | null;
};

export const systemDialog = createStore<SystemDialog>({ open: null, last: "subs", focus: null });

export const openSystem = (view: SystemView | "restart", focus: string | null = null) =>
  systemDialog.update((s) => ({ open: view, last: view === "restart" ? s.last : view, focus }));

export const closeSystem = () => systemDialog.update((s) => ({ ...s, open: null, focus: null }));

// ⌥⌘S: the last dialog seen, or closed when one is open.
export const toggleSystem = () =>
  systemDialog.get().open ? closeSystem() : openSystem(systemDialog.get().last);

export const useSystemDialog = () => useStore(systemDialog);
