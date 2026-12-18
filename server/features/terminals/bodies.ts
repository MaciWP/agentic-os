import { z } from "zod";
import { ModelSchema } from "../../../shared/harness-capabilities.ts";
import { MAX_INPUT } from "../../../shared/host-contract.ts";
import {
  DiffNote,
  FILE_ID,
  IMAGE_ID,
  MAX_BRING_IMAGES,
  MAX_BRING_NOTES,
  TERMINAL_KEY_NAMES,
} from "../../../shared/terminals.ts";
import { Id } from "../../../shared/workspace.ts";
import { ISSUE_KEY } from "../jira/client.ts";
import { Message } from "./contract.ts";
import { EffortSchema, HarnessSchema, MAX_PROMPT_BYTES } from "./harness.ts";

// Typed text is pasted, not passed as argv: the route checks its 60 KiB (BRING.check) once
// its image URLs are paths. This only bounds what a request may carry.
const PASTE_CHARS = 4 * MAX_INPUT;

// A PR: the repo id from config and its number, never a URL or a path.
export const PrRef = z.object({
  repo: z.string().min(1).max(100),
  number: z.number().int().positive(),
});
export const CreateBody = z.object({
  requestId: z.string().uuid().optional(),
  harness: HarnessSchema,
  location: z.string().min(1).max(200),
  ticket: z.string().regex(ISSUE_KEY).optional(),
  review: PrRef.optional(),
  // The id of a document in the saved prompts folder.
  savedPrompt: z.string().min(1).max(1024).optional(),
  // From `aos` only: a prompt of the caller's own. The page never sends one.
  prompt: z.string().min(1).max(MAX_PROMPT_BYTES).optional(),
  model: ModelSchema.optional(),
  effort: EffortSchema.optional(),
  // A new Claude session in Code Mode.
  codeMode: z.boolean().optional(),
  // Claude on the local model, outside the sandbox: the user's pick from the tree's menu.
  unsandboxed: z.literal(true).optional(),
  // The Deck it joins; none puts an agent's terminal in the asking agent's Deck.
  deck: Id.optional(),
  cols: z.number().int().optional(),
  rows: z.number().int().optional(),
});
export const SendBody = z
  .object({
    text: z
      .string()
      .min(1)
      .max(PASTE_CHARS)
      .refine((t) => !t.includes("\0"), "text must not contain NUL")
      .optional(),
    // Named keys, written bare after the text: a phone answers a menu without attaching.
    keys: z.array(z.enum(TERMINAL_KEY_NAMES)).min(1).max(16).optional(),
    enter: z.boolean().optional(),
    interrupt: z.boolean().optional(),
    expectedStartedAt: z.iso.datetime().optional(),
  })
  .refine((b) => b.text !== undefined || b.keys || b.enter || b.interrupt, "nothing to send");
// "Copy context", from the query string: a ticket key, or a PR as its repo and number.
// `GET /:id/text`: `format=ansi` asks for the visible screen in colour (the Canvas's peek).
export const TextQuery = z.looseObject({ format: z.literal("ansi").optional() });

export const ContextQuery = z.union([
  z.strictObject({ ticket: z.string().regex(ISSUE_KEY) }),
  z.strictObject({ repo: PrRef.shape.repo, number: z.coerce.number().int().positive() }),
]);
// Several Canvas cards at once, a Canvas's worth at most; an id repeated is sent once.
const GroupIds = z.array(z.string().min(1).max(200)).min(1).max(100);
export const GroupBody = z.strictObject({ ids: GroupIds });
// What "Move to terminal" types: a ticket or a PR, built here like a launch prompt, the
// paths of images in the history (a pasted one goes there first, through /api/images), or
// notes on a diff.
export const BringBody = z.union([
  z.strictObject({
    attachments: z
      .array(z.union([z.string().max(1024).regex(IMAGE_ID), z.string().regex(FILE_ID)]))
      .min(1)
      .max(MAX_BRING_IMAGES)
      .refine((ids) => new Set(ids).size === ids.length),
    startedAt: z.iso.datetime(),
    lastInputAt: z.iso.datetime().nullable(),
  }),
  // Without a task, an agent gets the item's content and no instruction.
  z.strictObject({
    ticket: z.string().regex(ISSUE_KEY),
    task: z.enum(["work", "review"]).optional(),
  }),
  z.strictObject({ pr: PrRef, task: z.literal("review").optional() }),
  z.strictObject({
    images: z.array(z.string().max(1024).regex(IMAGE_ID)).min(1).max(MAX_BRING_IMAGES),
  }),
  // Review notes from a diff, for an agent only.
  z.strictObject({ notes: z.array(DiffNote).min(1).max(MAX_BRING_NOTES) }),
  // A saved prompt of the work bar, filled with the terminal's context and sent with Enter.
  z.strictObject({ prompt: z.string().min(1).max(1024) }),
  // A prompt typed on the Canvas, sent with Enter: only to an agent waiting for its next
  // message, like a bar prompt. Free text never goes to a shell or to an agent asking.
  z.strictObject({
    text: z.string().trim().min(1).max(PASTE_CHARS),
  }),
]);
export const Auth = z.object({
  type: z.literal("auth"),
  token: z.string().min(1).max(128),
  // Displace the window holding the terminal: only an explicit open (a popout, "Bring here").
  take: z.boolean().default(false),
});
// A browser cannot see protocol pings, so a window asks with its own and takes any frame back
// as proof the path is alive (window.tsx: on waking and as a heartbeat). Kept here, not in
// contract.ts: the PTY host imports that one, and this needs no host restart.
export const Inbound = z.union([Message, z.object({ type: z.literal("ping") })]);
