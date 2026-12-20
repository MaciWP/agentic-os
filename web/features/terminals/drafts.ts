import { z } from "zod";
import { storageFamily } from "../../storage.ts";
import { createStore, useStore } from "../../store.ts";
import { joinDictated } from "../voice/field-target.ts";
import { createPendingStore } from "../voice/pending.ts";
import { transcribe, voiceErrorText } from "../voice/use-dictation.ts";

// What the phone's composer holds per terminal, kept across reloads. Its own key: the agent's
// coordination draft (`aos.message.draft:`) is another text, sent another way. The store only
// tells the open composer that a draft changed (a dictation landing while it shows).
const saved = storageFamily("aos.terminal.draft:", { schema: z.string(), fallback: "" });
const changed = createStore(0);

export const draftOf = (id: string) => saved.get(id);
export function setDraft(id: string, text: string) {
  const kept = text ? saved.set(id, text) : saved.remove(id);
  changed.update((n) => n + 1);
  return kept;
}
export const appendDraft = (id: string, text: string) =>
  setDraft(id, joinDictated(draftOf(id), text));
export function useDraft(id: string) {
  useStore(changed);
  return draftOf(id);
}

// Phone dictations: the text lands in the draft, for the user to read and send, never straight
// in the terminal. Like the terminal's, it outlives the view that dictated.
export const draftTranscriptions = createPendingStore({
  transcribe,
  send: async (terminal, text) => {
    if (!appendDraft(terminal, text)) throw new Error("the browser cannot keep the text");
  },
  message: voiceErrorText,
});
