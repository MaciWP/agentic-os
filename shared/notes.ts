import { z } from "zod";
import { CanvasPoint, Id } from "./workspace.ts";

// A note on the Canvas: inside a Deck's frame (x, y from the frame, so it moves with it and
// goes when the Deck closes) or on the background (x, y on the Canvas). Its id comes from the
// page, so a retried create is the same note, never a second one.
export const MAX_NOTES = 200;
export const NOTE_MAX_CHARS = 4000;
// Prose: any printable text (emoji joiners and soft hyphens included), line breaks as \n;
// no other control character, which a terminal would take as a key.
export const noteTextClean = (raw: string) =>
  raw.replace(/\r\n?/g, "\n").replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : ""));
const NoteText = z
  .string()
  .transform((s) => s.replace(/\r\n?/g, "\n"))
  .pipe(
    z
      .string()
      .trim()
      .min(1, "A note needs some text")
      .max(NOTE_MAX_CHARS)
      .refine((s) => noteTextClean(s) === s, "A note cannot hold control characters"),
  );
export const CanvasNote = z.object({
  id: z.uuid(),
  deck: Id.nullable(),
  ...CanvasPoint.shape,
  text: NoteText,
});
export type CanvasNote = z.infer<typeof CanvasNote>;
export const NotesList = z.object({ notes: z.array(CanvasNote.extend({ createdAt: z.string() })) });
export type NotesList = z.infer<typeof NotesList>;

export const NoteMove = z.object({ deck: Id.nullable(), ...CanvasPoint.shape });
export const NoteEdit = z.object({ text: NoteText });

// «Summarize»: where the summary's note goes, by the id the page made for it.
export const SummaryRequest = CanvasNote.omit({ text: true });
