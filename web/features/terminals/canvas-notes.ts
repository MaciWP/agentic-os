import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import type { z } from "zod";
import type { CanvasNote, NotesList, SummaryRequest } from "../../../shared/notes.ts";
import type { CanvasPoint } from "../../../shared/workspace.ts";
import { api, mutate, unwrap } from "../../api.ts";
import { t as tr } from "../../i18n.ts";
import { createStore } from "../../store.ts";
import { bringBlocked } from "./bring.ts";
import { clamp, frameAt } from "./canvas-drag.ts";
import type { Frame } from "./canvas-launch.ts";
import { type CanvasLayout, NOTE } from "./canvas-layout.ts";
import { sendPrompt } from "./group-send.ts";
import type { TerminalInfo } from "./queries.ts";

// The Canvas notes (server/features/workspace/notes.ts), read again on the "notes" topic.
export function useNotes() {
  return useQuery({
    queryKey: ["notes"],
    queryFn: async () => unwrap(await api.api.notes.$get()),
  });
}

export function useNoteActions() {
  const client = useQueryClient();
  const after = async (p: Promise<NotesList>) => {
    const list = await p;
    client.setQueryData(["notes"], list);
    return list;
  };
  // The moves of each note in flight: an answer to one that a later move overtook is not shown,
  // or the note would jump back until the next push.
  const moves = useRef(new Map<string, number>());
  const at = (id: string) => `/api/notes/${encodeURIComponent(id)}`;
  return {
    create: (note: CanvasNote) => after(mutate<NotesList>("/api/notes", "POST", note)),
    move: async (id: string, to: Pick<CanvasNote, "deck" | "x" | "y">) => {
      const n = (moves.current.get(id) ?? 0) + 1;
      moves.current.set(id, n);
      const list = await mutate<NotesList>(at(id), "PATCH", to);
      if (moves.current.get(id) === n) client.setQueryData(["notes"], list);
      return list;
    },
    edit: (id: string, text: string) => after(mutate<NotesList>(at(id), "PATCH", { text })),
    remove: (id: string) => after(mutate<NotesList>(at(id), "DELETE")),
    // «Summarize»: an agent's conversation, read by a cheap model, as a new note at `place`.
    summarize: (terminal: string, place: z.infer<typeof SummaryRequest>) =>
      after(
        mutate<NotesList>(`/api/agents/${encodeURIComponent(terminal)}/summary`, "POST", place),
      ),
  };
}

// Where a note whose corner lands at `p` (canvas units) stays: in the Deck whose frame is under
// `over` (the pointer let go; the corner by keys), from that frame's corner; elsewhere on the
// background. A note does not count as a Deck's panel.
export function noteLanding(
  frames: readonly Frame[],
  p: CanvasPoint,
  over: CanvasPoint = p,
): Pick<CanvasNote, "deck" | "x" | "y"> {
  const frame = frameAt(frames, over);
  return frame
    ? { deck: frame.id, x: clamp(p.x - frame.x), y: clamp(p.y - frame.y) }
    : { deck: null, x: clamp(p.x), y: clamp(p.y) };
}

// Where an agent's summary lands: beside its Deck's frame, level with the card, on the first
// side (right, below, left, above) clear of every frame and every note; failing that, right of
// everything on the Canvas. Clear of the frames, it stays on the background and joins no Deck.
// Its place is fixed when asked: the server makes the note there, even if the Deck moved during
// the run.
export function summaryLanding(
  layout: Pick<CanvasLayout, "frames" | "cards">,
  card: string,
  notes: readonly CanvasNote[],
): Pick<CanvasNote, "deck" | "x" | "y"> | null {
  const c = layout.cards.find((x) => x.id === card);
  if (!c) return null;
  const f = layout.frames.find((x) => x.id === c.deck) ?? c;
  const taken = [
    ...layout.frames,
    ...notes.flatMap((n) => {
      const p = notePoint(n, layout.frames);
      return p ? [{ ...p, ...NOTE }] : [];
    }),
  ];
  const sides = [
    { x: f.x + f.w + 16, y: c.y },
    { x: c.x, y: f.y + f.h + 16 },
    { x: f.x - NOTE.w - 16, y: c.y },
    { x: c.x, y: f.y - NOTE.h - 16 },
  ];
  const covers = (p: CanvasPoint) =>
    taken.some(
      (k) => p.x < k.x + k.w && p.x + NOTE.w > k.x && p.y < k.y + k.h && p.y + NOTE.h > k.y,
    );
  const p = sides.find((s) => s.x >= 0 && s.y >= 0 && !covers(s)) ?? {
    x: Math.max(0, ...taken.map((k) => k.x + k.w)) + 16,
    y: c.y,
  };
  return noteLanding(layout.frames, p);
}

// Where a note is on the Canvas now; null when its Deck has no frame (it is about to go).
export function notePoint(note: CanvasNote, frames: readonly Frame[]): CanvasPoint | null {
  if (note.deck === null) return { x: note.x, y: note.y };
  const frame = frames.find((f) => f.id === note.deck);
  return frame ? { x: frame.x + note.x, y: frame.y + note.y } : null;
}

// The agents a note's text can start: the ones that take a prompt (shared/work-bar.ts).
export const NOTE_HARNESSES = ["claude", "codex"] as const;

// A note launched as an agent's first message: it goes once that agent takes a prompt, and the
// note goes once it is sent. This tab only: a reload leaves the note, to send or launch again.
// `seen`: the agent was in the terminal list once. A launch reports the terminal before the
// list holds it, so until then its absence is not taken as gone.
export type FirstMessage =
  | { terminal: string; state: "waiting"; seen?: true }
  | { terminal: string; state: "sending" }
  | { terminal: string; state: "failed"; reason: string };
export const firstMessages = createStore<Readonly<Record<string, FirstMessage>>>({});

export const awaitFirst = (note: string, terminal: string) =>
  firstMessages.update((m) => ({ ...m, [note]: { terminal, state: "waiting" } }));
export const forgetFirst = (note: string) => firstMessages.update(({ [note]: _, ...rest }) => rest);

// The first messages that can go now: each waiting note whose agent takes a prompt. An agent
// gone (after it was listed) or ended fails the note, which stays; one not listed yet waits.
export function firstMessagesDue(
  pending: Readonly<Record<string, FirstMessage>>,
  terminals: readonly TerminalInfo[],
): {
  go: { note: string; terminal: string }[];
  failed: { note: string; reason: string }[];
  seen: string[];
} {
  const go: { note: string; terminal: string }[] = [];
  const failed: { note: string; reason: string }[] = [];
  const seen: string[] = [];
  for (const [note, m] of Object.entries(pending)) {
    if (m.state !== "waiting") continue;
    const t = terminals.find((x) => x.id === m.terminal);
    if (!t) {
      if (m.seen) failed.push({ note, reason: tr("the terminal no longer exists") });
      continue;
    }
    if (!m.seen) seen.push(note);
    // Ended, or one that never takes a prompt (a shell; Grok, whose state is not known).
    if (t.state !== "running" || !(NOTE_HARNESSES as readonly string[]).includes(t.harness)) {
      failed.push({ note, reason: bringBlocked(t, true) ?? tr("the terminal is not running") });
      continue;
    }
    if (bringBlocked(t, true) === null) go.push({ note, terminal: m.terminal });
  }
  return { go, failed, seen };
}

// Sends each due first message once (the "sending" mark keeps a second pass out); the note
// goes only after its send worked, so a failure leaves the text where it was.
export async function sendFirstMessages(
  terminals: readonly TerminalInfo[],
  notes: readonly CanvasNote[],
  remove: (id: string) => Promise<unknown>,
) {
  const { go, failed, seen } = firstMessagesDue(firstMessages.get(), terminals);
  for (const note of seen)
    firstMessages.update((m) => {
      const was = m[note];
      return was?.state === "waiting" ? { ...m, [note]: { ...was, seen: true } } : m;
    });
  for (const f of failed)
    firstMessages.update((m) => {
      const was = m[f.note];
      return was ? { ...m, [f.note]: { ...was, state: "failed", reason: f.reason } } : m;
    });
  await Promise.all(
    go.map(async ({ note, terminal }) => {
      const text = notes.find((n) => n.id === note)?.text;
      if (!text) return forgetFirst(note);
      firstMessages.update((m) => ({ ...m, [note]: { terminal, state: "sending" } }));
      const t = terminals.filter((x) => x.id === terminal);
      const { sent, skipped } = await sendPrompt(t, text);
      if (sent.length) {
        forgetFirst(note);
        await remove(note);
        return;
      }
      const reason = skipped[0]?.reason ?? tr("the terminal no longer exists");
      firstMessages.update((m) => ({ ...m, [note]: { terminal, state: "failed", reason } }));
    }),
  );
}
