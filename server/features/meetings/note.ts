import { createHash } from "node:crypto";
import { type Language, LOCALES } from "../../../shared/language.ts";
import type { Meeting } from "../../../shared/meetings.ts";
import { fileName, MemoryError, type MemoryStore } from "../memory/store.ts";
import type { MeetingStore } from "./store.ts";

// One Markdown note per meeting, in the user's Notes. The name is the local day and a hash of
// the calendar's event, so the same meeting always names the same note and two meetings with
// one title never share it. The note is the user's text, so it is written in config.json's
// language; "Reunion" names the Spanish notes made before there was a choice.

export const NOTE_WORDS = {
  en: {
    name: "Meeting",
    title: "Meeting",
    call: "Call",
    callTitle: "Teams call",
    untitled: "(untitled)",
    attendees: "## Attendees",
    notes: "## Notes",
    decision: "## Decisions",
    memory: "## To remember",
    tasks: "## Tasks",
  },
  es: {
    name: "Reunion",
    title: "Reunión",
    call: "Llamada",
    callTitle: "Llamada de Teams",
    untitled: "(sin título)",
    attendees: "## Asistentes",
    notes: "## Notas",
    decision: "## Acuerdos",
    memory: "## Para recordar",
    tasks: "## Tareas",
  },
} as const satisfies Record<Language, Record<string, string>>;

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function noteName(m: Meeting, language: Language = "en"): string {
  const hash = createHash("sha256")
    .update(`${m.source}|${m.eventKey}|${m.occurrence ?? ""}`)
    .digest("hex")
    .slice(0, 8);
  return `${NOTE_WORDS[language].name} ${localDay(new Date(m.start))} ${hash}`;
}

export function noteTemplate(m: Meeting, attendees: string[], language: Language = "en"): string {
  const w = NOTE_WORDS[language];
  const at = new Date(m.start);
  const day = at.toLocaleDateString(LOCALES[language]);
  const when = m.allDay ? day : `${day} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const people = attendees.length > 0 ? attendees.map((a) => `- ${a}`).join("\n") : "- ";
  return [
    `# ${w.title} · ${m.title ?? w.untitled} · ${when}`,
    "",
    w.attendees,
    people,
    "",
    w.notes,
    "",
    "",
    w.decision,
    "",
    "",
    w.tasks,
    "- [ ] ",
    "",
  ].join("\n");
}

// The meeting's note: the linked one while it exists, else made now (or found, when a note of
// that name is already in Notes) and linked.
export async function meetingNote(
  meetings: MeetingStore,
  memory: MemoryStore,
  id: number,
  attendees: string[],
  language: Language = "en",
): Promise<{ meeting: Meeting; noteId: string }> {
  const m = meetings.get(id);
  if (m.noteId && (await memory.row(m.noteId))) return { meeting: m, noteId: m.noteId };
  const name = noteName(m, language);
  const noteId = await memory
    .create("notes", name, noteTemplate(m, attendees, language))
    .then((doc) => doc.id)
    .catch((err) => {
      if (err instanceof MemoryError && err.code === "exists") return `notes:${fileName(name)}`;
      throw err;
    });
  return { meeting: meetings.setNote(id, noteId), noteId };
}
