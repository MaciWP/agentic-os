import type { SourceInfo } from "../../../server/features/memory/store.ts";
import { relativeTime } from "../../format.ts";
import { t } from "../../i18n.ts";
import { SOURCE_LABEL } from "./panel.tsx";
import { type DocSummary, HARNESS_SOURCES, type SourceId } from "./queries.ts";

export type DocsSearch = { id?: string; q?: string; v?: "day" };

export const WRITABLE: SourceId[] = ["notes", "memory", "prompts"];
export const TICKETS_SHOWN = 8;
export const NOTES_EMPTY = t(
  "No notes yet. They are saved as Markdown in data/notes and data/memory.",
);
// Inline colours: Tailwind does not generate the color-mix() arbitrary classes.
export const LEVEL = [0, 30, 55, 80, 100].map((p) =>
  p === 0 ? "var(--hover)" : `color-mix(in oklab, var(--accent) ${p}%, var(--hover))`,
);

export const ago = (d: DocSummary, now: number) =>
  relativeTime(new Date(d.mtime).toISOString(), now);

// Every listed document, by where it lives.
export type DeskDocs = {
  notes: DocSummary[];
  prompts: DocSummary[];
  harness: DocSummary[];
  sources: SourceInfo[];
};

const sourceState = (s: SourceInfo) =>
  s.missing ? t("not found") : s.count === 0 ? t("empty") : "";

type Folder = { id: SourceId; label: string; count: number; note?: string };

// The user's notes, the app's memory and prompts, then each harness's memory, read-only.
export function foldersOf(d: DeskDocs): Folder[] {
  const count = (id: SourceId) =>
    [...d.notes, ...d.prompts, ...d.harness].filter((x) => x.source === id).length;
  return [
    { id: "notes", label: t("Notes"), count: count("notes") },
    { id: "memory", label: SOURCE_LABEL.memory, count: count("memory") },
    { id: "prompts", label: t("Prompts"), count: count("prompts") },
    ...d.sources
      .filter((s) => HARNESS_SOURCES.includes(s.id))
      .map((s) => ({ id: s.id, label: SOURCE_LABEL[s.id], count: s.count, note: sourceState(s) })),
  ];
}
