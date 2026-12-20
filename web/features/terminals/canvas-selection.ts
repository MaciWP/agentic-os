import { z } from "zod";
import { storageKey } from "../../storage.ts";
import { createStore } from "../../store.ts";
import type { Rect } from "./canvas-layout.ts";
import type { TerminalInfo } from "./queries.ts";

// The cards picked on the Canvas (a lasso, S on a focused card, a numbered group) for the group
// bar. This tab only, gone on reload.
export const selection = createStore<ReadonlySet<string>>(new Set());

export const toggleSelected = (id: string) =>
  selection.update((s) => {
    const next = new Set(s);
    if (!next.delete(id)) next.add(id);
    return next;
  });
export const selectOnly = (ids: Iterable<string>) => selection.set(new Set(ids));
export const clearSelection = () => selection.set(new Set());

// The cards a lasso from `a` to `b` (canvas units) touches.
export function lassoed(cards: readonly (Rect & { id: string })[], a: Point, b: Point): string[] {
  const box = {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    r: Math.max(a.x, b.x),
    b: Math.max(a.y, b.y),
  };
  return cards
    .filter((c) => c.x < box.r && c.x + c.w > box.x && c.y < box.b && c.y + c.h > box.y)
    .map((c) => c.id);
}
type Point = { x: number; y: number };

// Numbered groups 1-9 (Alt+N keeps the selection, N picks it again): this browser's, kept
// across reloads, like a Deck's layout.
const GROUP_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
const Groups = z.partialRecord(z.enum(GROUP_KEYS), z.array(z.string().max(200)).max(100));
type Groups = z.infer<typeof Groups>;
const kept = storageKey<Groups>("aos.canvas.groups", {
  schema: Groups,
  fallback: {},
  codec: "json",
});
export const canvasGroups = createStore<Groups>(kept.get());
// Another tab of this browser kept a group: this one sees it too.
kept.watch((g) => canvasGroups.set(g));

export type GroupKey = (typeof GROUP_KEYS)[number];
export const isGroupKey = (k: string): k is GroupKey =>
  (GROUP_KEYS as readonly string[]).includes(k);
// False when the browser did not keep it (it still holds until the page reloads).
// Merged into what is on disk, so a group another tab kept meanwhile stays.
export function keepGroup(n: GroupKey, ids: readonly string[]): boolean {
  const next = { ...kept.get(), ...canvasGroups.get(), [n]: [...ids] };
  canvasGroups.set(next);
  return kept.set(next);
}

// Agents asking the very same thing through their hook (every question with its options, or
// the same plan: `ask.key`), two or more: one answer reaches them together, each to its own
// wait (`members`, its terminal and its ask's id).
type HookAsk = Exclude<
  NonNullable<NonNullable<TerminalInfo["agent"]>["ask"]>,
  { kind: "decision" }
>;
export type SameAsk = { key: string; ask: HookAsk; members: { id: string; ask: string }[] };
export function sameQuestions(ts: readonly TerminalInfo[]): SameAsk[] {
  const by = new Map<string, SameAsk>();
  for (const t of ts) {
    const ask = t.agent?.ask;
    if (!ask || ask.kind === "decision") continue;
    const group = by.get(ask.key) ?? { key: ask.key, ask, members: [] };
    group.members.push({ id: t.id, ask: ask.id });
    by.set(ask.key, group);
  }
  return [...by.values()].filter((g) => g.members.length > 1);
}
