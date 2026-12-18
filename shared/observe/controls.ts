import { z } from "zod";

// Pain C5, source (b): every control of the app whose use is counted, by a stable id. This list
// is the denominator: a control here with no use in the window is a candidate to remove, while a
// control missing from it is "not instrumented", never "unused". The web counter sends these ids
// (POST /api/observe/ui); the server stores each use as the op `ui <id>` in the telemetry
// histogram, so the ids are control names only: never a label the user typed, a ticket key, a
// path or a project name (ADR 0008).
//
// Id shape: `<surface>.<control>` or `<surface>.<kind>.<control>`, lower case, e.g.
// `page.deck`, `palette.open`, `tile.terminal.close` (ui-counts.test.ts checks it).

export const UI_CONTROLS = [
  // Navigation to each page (web/features/palette/items.ts PAGES, plus /observe).
  "page.home",
  "page.deck",
  "page.agents",
  "page.usage",
  "page.health",
  "page.tickets",
  "page.notes",
  "page.observe",
  // The command palette itself.
  "palette.open",
] as const;

export const ControlId = z.enum(UI_CONTROLS);
export type ControlId = z.infer<typeof ControlId>;

// One batch of uses: one entry per use, repeats allowed, so a burst costs one request.
export const MAX_UI_BATCH = 50;
export const UiUses = z.object({ ids: z.array(ControlId).min(1).max(MAX_UI_BATCH) });
export type UiUses = z.infer<typeof UiUses>;

// The histogram key of one control's uses.
export const uiOp = (id: ControlId) => `ui ${id}`;

// `GET /api/observe/unused` (plan W3): every route and control in its inventory at the cut,
// least used first, the ones too young to judge last. Same age rule and cut as pain C5.
export const UnusedRow = z.object({
  kind: z.enum(["route", "control"]),
  id: z.string(),
  // The feature after /api for a route, the surface for a control.
  group: z.string(),
  // Uses in the window; null when the window starts before the first stored use.
  uses: z.number().int().nonnegative().nullable(),
  enteredAt: z.string(),
  // Younger than the window or than 14 days: no verdict yet, due at `dueAt`.
  tooEarly: z.boolean(),
  dueAt: z.string().nullable(),
});
export type UnusedRow = z.infer<typeof UnusedRow>;
export const UnusedList = z.object({ at: z.string(), rows: z.array(UnusedRow) });
export type UnusedList = z.infer<typeof UnusedList>;
