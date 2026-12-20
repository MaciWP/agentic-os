import { z } from "zod";
import { ContextUsage } from "./context-usage.ts";

// Terminal size bounds, shared so the window never asks for a size the server would change.
export const COLS = { min: 20, max: 500 };
export const ROWS = { min: 5, max: 200 };

const clamp = (n: number, { min, max }: { min: number; max: number }) =>
  Math.min(max, Math.max(min, Math.round(n)));

export const clampSize = (cols: number, rows: number) => ({
  cols: clamp(cols, COLS),
  rows: clamp(rows, ROWS),
});

// A terminal that ended without a failure: no exit code (a signal ended it), 0, or 129, which
// is 128 + SIGHUP: Claude's exit when Agentic OS closes it, the same close the other harnesses
// meet as a bare signal.
const SIGHUP_EXIT = 129;
export const failedCode = (exitCode: number | null) =>
  exitCode !== null && exitCode !== 0 && exitCode !== SIGHUP_EXIT;

// Terminals running at once, in two pools: the user's own (MAX_RUNNING) and the crews' members
// (MAX_CREW_RUNNING), so a crew never takes the user's room. The server refuses one more in a
// full pool (features/terminals/capacity.ts), the host refuses past both together (MAX_TOTAL),
// and the status bar shows each count against its cap.
export const MAX_RUNNING = 20;
export const MAX_CREW_RUNNING = 30;
export const MAX_TOTAL = MAX_RUNNING + MAX_CREW_RUNNING;

// A pasted image: the types a terminal takes and their cap, checked in the page and again on
// the server.
// ponytail: 10 MB covers Retina screenshots; raise it when a paste is refused for size.
export const PASTE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type PasteImageType = (typeof PASTE_IMAGE_TYPES)[number];
export const MAX_PASTE_IMAGE_BYTES = 10 << 20;
// How many images of the history one bring types, and an image id: its source, then a file
// name (`note`: a Canvas note's or a crew room's image). The server resolves it; this only
// checks its shape.
export const MAX_BRING_IMAGES = 5;
export const MAX_FILE_BYTES = 50 << 20;
export const FILE_CHUNK = 1536 << 10;
// A piece goes as raw bytes: a request holds one piece, or a small JSON op, and no more.
export const FILE_REQUEST_LIMIT = FILE_CHUNK + 1024;
export const FILE_ID = /^file:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const FileAck = z.strictObject({
  upload: z.uuidv4(),
  offset: z.int().min(0).max(MAX_FILE_BYTES),
  id: z.string().regex(FILE_ID).optional(),
});
export const IMAGE_ID = /^(pasted|captured|folder|note):[^/\\\0]+$/;

// A note on a diff line or range, sent to the agent working in that checkout. The quoted lines
// anchor it: line numbers move when the agent edits, the text says which lines were meant.
export const NOTE_KINDS = ["change", "question", "nit", "keep"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export const MAX_NOTE_LINES = 20;
export const MAX_BRING_NOTES = 50;
export const DiffNote = z
  .strictObject({
    // Relative to the checkout, as git prints it: never absolute, never climbing out.
    path: z
      .string()
      .min(1)
      .max(1024)
      .refine(
        (p) => !p.startsWith("/") && !p.split("/").includes("..") && !p.includes("\0"),
        "bad path",
      ),
    // "old" for a removed line, whose number is the old file's.
    side: z.enum(["old", "new"]),
    start: z.number().int().positive(),
    end: z.number().int().positive(),
    quote: z.array(z.string().max(500)).min(1).max(MAX_NOTE_LINES),
    kind: z.enum(NOTE_KINDS),
    text: z.string().trim().min(1).max(2000),
  })
  .refine((n) => n.end >= n.start, "end before start");
export type DiffNote = z.infer<typeof DiffNote>;

// The keys a phone keyboard lacks, by name: a client sends names and the server writes their
// bytes, never free bytes. The phone's dock shows them in this order.
export const TERMINAL_KEYS = {
  esc: "\x1b",
  tab: "\t",
  "shift-tab": "\x1b[Z",
  up: "\x1b[A",
  down: "\x1b[B",
  left: "\x1b[D",
  right: "\x1b[C",
  enter: "\r",
  "ctrl-c": "\x03",
} as const;
export type TerminalKey = keyof typeof TERMINAL_KEYS;
export const TERMINAL_KEY_NAMES = Object.keys(TERMINAL_KEYS) as [TerminalKey, ...TerminalKey[]];
// The keys that move through what an agent asks (the ask card's): never free text.
export const ASK_KEY_NAMES = [
  "up",
  "down",
  "enter",
  "esc",
] as const satisfies readonly TerminalKey[];

// What a tool call that shows something holds, drawn by the reader as its own card: a plan's
// tasks (workboard), a comparison, cards or a draft (vista), an effort change (log-pose),
// links (dock), a message to another session or to a crew's room, the plan it proposed. Taken from the call's input,
// cut and with secrets covered; never from its output.
export const DETAIL = { chars: 4000, cell: 300, rows: 30, bytes: 64_000, plan: 8000 };
export const TASK_STATES = ["pending", "running", "blocked", "completed", "failed"] as const;
export const StepDetail = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("tasks"),
    tasks: z.array(
      z.object({
        id: z.string(),
        // Empty when the call names the task by id only and nothing read gives its title.
        title: z.string(),
        state: z.enum(TASK_STATES).optional(),
        parent: z.string().optional(),
      }),
    ),
    // Tasks left out past DETAIL.rows.
    more: z.number().int().optional(),
  }),
  z.object({
    kind: z.literal("compare"),
    title: z.string(),
    options: z.array(z.string()),
    topics: z.array(
      z.object({
        name: z.string(),
        rows: z.array(
          z.object({
            label: z.string(),
            values: z.array(z.string()),
            // The index of the best value, when the call marks one.
            best: z.number().int().optional(),
          }),
        ),
      }),
    ),
    verdict: z.string().optional(),
  }),
  z.object({
    kind: z.literal("cards"),
    title: z.string(),
    items: z.array(
      z.object({
        name: z.string(),
        metric: z.string().optional(),
        badge: z.string().optional(),
        detail: z.string().optional(),
      }),
    ),
  }),
  z.object({
    kind: z.literal("draft"),
    title: z.string(),
    label: z.string().optional(),
    subject: z.string().optional(),
    body: z.string(),
  }),
  z.object({ kind: z.literal("effort"), effort: z.string(), reason: z.string() }),
  z.object({
    kind: z.literal("links"),
    title: z.string(),
    items: z.array(
      z.object({ label: z.string(), kind: z.string(), target: z.string().optional() }),
    ),
  }),
  // The plan an agent proposed on leaving plan mode (ExitPlanMode), as its Markdown.
  z.object({ kind: z.literal("plan"), text: z.string() }),
  // `text` empty: the words were in a file the transcript read does not hold.
  z.object({
    kind: z.literal("message"),
    via: z.enum(["session", "room"]),
    to: z.string(),
    text: z.string(),
  }),
]);
export type StepDetail = z.infer<typeof StepDetail>;

// An image the harness keeps in its transcript (Claude: a base64 block): the record's uuid and
// the image's place among that record's image blocks. The reader asks for its bytes at
// /api/agents/:id/images/:line/:n; they never travel inside the conversation.
export const IMAGE_LINE = /^[0-9a-f-]{8,64}$/i;
export const ConversationImage = z.object({
  line: z.string().regex(IMAGE_LINE),
  n: z.number().int().nonnegative(),
  mime: z.enum(PASTE_IMAGE_TYPES),
});
export type ConversationImage = z.infer<typeof ConversationImage>;
// The most images one message or one tool step carries: a screenshot-heavy turn stays readable.
const IMAGES_MAX = 8;

// One step of an agent's turn, in order: what it wrote, a tool it ran (its input as one summary
// line, or as a `detail` the reader draws; never the output), its thinking. `other` keeps a
// record kind the reader cannot draw.
export const ConversationStep = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("tool"),
    name: z.string(),
    summary: z.string(),
    state: z.enum(["ok", "error", "running", "interrupted"]),
    error: z.string().optional(),
    // From the call to its result, when both carry a time.
    ms: z.number().int().nonnegative().optional(),
    detail: StepDetail.optional(),
    // What the tool gave back as images (a Read of a PNG, a screenshot).
    images: z.array(ConversationImage).max(IMAGES_MAX).optional(),
  }),
  z.object({ type: z.literal("thinking"), text: z.string().optional() }),
  z.object({ type: z.literal("other"), kind: z.string() }),
]);
export type ConversationStep = z.infer<typeof ConversationStep>;

export const FROM_KINDS = ["session", "room", "plugin", "task", "interrupt"] as const;
export type FromKind = (typeof FROM_KINDS)[number];

// What a reader shows instead of the terminal: an agent's conversation as its harness records
// it, oldest first. `text` is the words only; `steps` (asked for by the reader) adds the tool
// calls and thinking of an answer, the last CONVERSATION.steps of them after `earlier` ones.
export const ConversationMessage = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  at: z.string().nullable(),
  steps: z.array(ConversationStep).optional(),
  earlier: z.number().int().optional(),
  // A user-side message the user did not type: who sent it (a plugin, a background task).
  from: z.string().optional(),
  // And what kind of sender that is: another session and a crew's room read as posts, a plugin
  // and a task as one line. Absent from a server that does not say it.
  fromKind: z.enum(FROM_KINDS).optional(),
  // The images the user attached to this message.
  images: z.array(ConversationImage).max(IMAGES_MAX).optional(),
});
export type ConversationMessage = z.infer<typeof ConversationMessage>;
// `model` and `effort`: those of the agent's last answer, where its harness records them.
export const Conversation = z.object({
  messages: z.array(ConversationMessage),
  model: z.string().max(200).optional(),
  effort: z.string().max(40).optional(),
});
export type Conversation = z.infer<typeof Conversation>;
// What the reader reads (`steps=1`): also the last `/context` the session ran, and for a Codex
// terminal, from its rollout, the share of its context window in use (its screen gives no bar)
// and Codex's own words for when it asks and what it may touch.
export const ReaderConversation = Conversation.extend({
  context: ContextUsage.optional(),
  contextPercent: z.number().min(0).max(100).optional(),
  approval: z.string().max(40).optional(),
  sandbox: z.string().max(40).optional(),
});
export type ReaderConversation = z.infer<typeof ReaderConversation>;
// `from` of the mark Claude leaves where the user stopped a turn: no message, a line.
export const FROM_INTERRUPT = "interrupt";
export const CONVERSATION = { limit: 40, max: 200, steps: 30, images: IMAGES_MAX };

// The format the bytes themselves say, whatever the clipboard or the file name claimed.
export function sniffImage(b: Uint8Array): PasteImageType | null {
  const at = (i: number, ...xs: number[]) => xs.every((x, j) => b[i + j] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61)
    return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}
