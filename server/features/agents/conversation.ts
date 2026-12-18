import { stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  CONVERSATION,
  type ConversationMessage,
  type PasteImageType,
} from "../../../shared/terminals.ts";
import { jsonOrNull } from "../../json.ts";
import type { TerminalInfo } from "../terminals/contract.ts";
import { agyConversation, agyConversationPath } from "./agy-steps.ts";
import { scanBackwards } from "./discovery.ts";
import { claudeTranscript } from "./doing.ts";
import {
  cachedTurns,
  claudeImage,
  claudeRunning,
  claudeTurnLine,
  codexTurnLine,
  type Running,
} from "./turns.ts";

// An agent's conversation read from its transcript (Claude), rollout (Codex) or SQLite file
// (agy, agy-steps.ts), for a reader that shows it as text instead of the terminal. Read from the
// end: a long session's transcript is mostly tool output, so the scan stops at `limit` messages
// or after CONVERSATION_BYTES.

const CONVERSATION_BYTES = 16 << 20;
// Session ids become file names; anything else is refused before a path is built.
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const Text = z.looseObject({ type: z.string(), text: z.string().optional() });
const Content = z.union([z.string(), z.array(Text)]);
const textOf = (content: z.infer<typeof Content>) =>
  typeof content === "string"
    ? content
    : content
        // Codex writes the agent's blocks as "Text", the user's as "text".
        .filter((c) => c.type.toLowerCase() === "text")
        .map((c) => c.text ?? "")
        .join("\n\n");

const ClaudeMessage = z.looseObject({
  type: z.enum(["user", "assistant"]),
  // Claude's own notes to itself (caveats, command output), not the user's words.
  isMeta: z.boolean().optional(),
  // A subagent's turn.
  isSidechain: z.boolean().optional(),
  // The summary that replaces the conversation after a compaction.
  isCompactSummary: z.boolean().optional(),
  timestamp: z.string().optional(),
  message: z.looseObject({ content: Content }),
});
// A message the user sent while Claude worked: it is queued, not written as a user record.
const ClaudeQueued = z.looseObject({
  type: z.literal("attachment"),
  timestamp: z.string().optional(),
  attachment: z.looseObject({ type: z.literal("queued_command"), prompt: Content }),
});

export function claudeLine(line: string): ConversationMessage | null {
  if (line.includes('"queued_command"')) {
    const r = ClaudeQueued.safeParse(jsonOrNull(line));
    if (!r.success) return null;
    const text = textOf(r.data.attachment.prompt).trim();
    return text ? { role: "user", text, at: r.data.timestamp ?? null } : null;
  }
  if (!line.includes('"user"') && !line.includes('"assistant"')) return null;
  const r = ClaudeMessage.safeParse(jsonOrNull(line));
  if (!r.success || r.data.isMeta || r.data.isSidechain || r.data.isCompactSummary) return null;
  // A user record that only carries tool results has no text block, so it is skipped here.
  const text = textOf(r.data.message.content).trim();
  return text ? { role: r.data.type, text, at: r.data.timestamp ?? null } : null;
}

const CodexItem = z.looseObject({
  type: z.literal("event_msg"),
  timestamp: z.string().optional(),
  payload: z.looseObject({
    type: z.literal("item_completed"),
    item: z.looseObject({
      type: z.enum(["UserMessage", "AgentMessage"]),
      content: z.array(Text),
    }),
  }),
});

export function codexLine(line: string): ConversationMessage | null {
  if (!line.includes('"UserMessage"') && !line.includes('"AgentMessage"')) return null;
  const r = CodexItem.safeParse(jsonOrNull(line));
  if (!r.success) return null;
  const text = textOf(r.data.payload.item.content).trim();
  const role = r.data.payload.item.type === "UserMessage" ? "user" : "assistant";
  return text ? { role, text, at: r.data.timestamp ?? null } : null;
}

// The last `limit` messages, oldest first, with one speaker's consecutive messages joined:
// an answer split by tool calls reads as one.
export async function readConversation(
  path: string,
  line: (text: string) => ConversationMessage | null,
  limit = CONVERSATION.limit,
): Promise<ConversationMessage[] | null> {
  const found: ConversationMessage[] = [];
  const read = await scanBackwards(
    path,
    (text) => {
      const message = line(text);
      if (message) found.push(message);
      return found.length >= limit;
    },
    CONVERSATION_BYTES,
  );
  if (!read) return null;
  const out: ConversationMessage[] = [];
  for (const message of found.reverse()) {
    const prev = out.at(-1);
    if (prev?.role === message.role)
      out[out.length - 1] = { ...prev, text: `${prev.text}\n\n${message.text}` };
    else out.push(message);
  }
  return out;
}

// The rollout of a Codex session, named after the day it started and its id.
async function codexRollout(home: string, id: string): Promise<string | null> {
  const root = join(home, ".codex", "sessions");
  const glob = new Bun.Glob(`*/*/*/rollout-*-${id}.jsonl`);
  for await (const path of glob.scan({ cwd: root, onlyFiles: true })) return join(root, path);
  return null;
}

// What a Codex rollout says of the turn in use: its last `turn_context` (model, effort, the
// approval and sandbox policies) and its last `token_count` (the tokens the last request sent,
// of the model's window). A field of an unexpected shape is dropped alone.
const word = z.string().max(40).optional().catch(undefined);
const CodexTurnContext = z.object({
  type: z.literal("turn_context"),
  payload: z.object({
    model: z.string().max(200).optional().catch(undefined),
    effort: word,
    // "never", "on-request", "on-failure", "untrusted": as Codex writes it.
    approval_policy: word,
    // "danger-full-access", "workspace-write", "read-only".
    sandbox_policy: z.object({ type: word }).optional().catch(undefined),
  }),
});
const CodexTokenCount = z.object({
  type: z.literal("event_msg"),
  payload: z.object({
    type: z.literal("token_count"),
    info: z
      .object({
        last_token_usage: z.object({ total_tokens: z.number().nonnegative() }),
        model_context_window: z.number().positive(),
      })
      .nullish()
      .catch(null),
  }),
});
// The turn's lines sit near the end: a rollout without them stops at 4 MB, not the whole file.
const CODEX_RUNNING_BYTES = 4 << 20;
// `contextPercent`: of the context window, for a harness whose screen gives no bar to read;
// `approval` and `sandbox`: Codex's own words for when it asks and what it may touch.
export type CodexRunning = Running & {
  contextPercent?: number;
  approval?: string;
  sandbox?: string;
};
const codexSaid = new Map<string, { stamp: string; said: CodexRunning }>();
// Read from the end, the newest of each; kept while the file's size and time stay.
export async function codexRunning(path: string): Promise<CodexRunning> {
  const s = await stat(path).catch(() => null);
  if (!s) return {};
  const stamp = `${s.size}:${s.mtimeMs}`;
  const hit = codexSaid.get(path);
  if (hit?.stamp === stamp) return hit.said;
  let said: CodexRunning = {};
  let turn = false;
  let tokens = false;
  await scanBackwards(
    path,
    (text) => {
      if (!turn && text.includes('"turn_context"')) {
        const r = CodexTurnContext.safeParse(jsonOrNull(text));
        if (r.success) {
          turn = true;
          const { model, effort, approval_policy: approval, sandbox_policy } = r.data.payload;
          const sandbox = sandbox_policy?.type;
          said = {
            ...said,
            ...(model && { model }),
            ...(effort && { effort }),
            ...(approval && { approval }),
            ...(sandbox && { sandbox }),
          };
        }
      }
      if (!tokens && text.includes('"token_count"')) {
        const info = CodexTokenCount.safeParse(jsonOrNull(text)).data?.payload.info;
        if (info) {
          tokens = true;
          const used = info.last_token_usage.total_tokens / info.model_context_window;
          said = { ...said, contextPercent: Math.min(100, Math.round(used * 100)) };
        }
      }
      return turn && tokens;
    },
    CODEX_RUNNING_BYTES,
  );
  codexSaid.delete(path);
  codexSaid.set(path, { stamp, said });
  if (codexSaid.size > 32) codexSaid.delete(codexSaid.keys().next().value as string);
  return said;
}

// The model and effort of an agent's last answer (Claude) or turn in use (Codex, with its
// context); nothing for another harness or a session without a transcript.
export async function terminalRunning(home: string, t: TerminalInfo): Promise<CodexRunning> {
  const id = t.agent?.sessionId;
  if (!id || !SESSION_ID.test(id)) return {};
  if (t.harness === "claude") {
    const path = await claudeTranscript(home, id);
    return path ? claudeRunning(path) : {};
  }
  if (t.harness === "codex") {
    const path = await codexRollout(home, id);
    return path ? codexRunning(path) : {};
  }
  return {};
}

// One image the reader shows (a ConversationImage), read back from the transcript: nothing is
// copied, and the browser keeps what it got. The reader reads the last CONVERSATION_BYTES; the
// scan goes twice as far, so an image still on screen after the transcript grew is found.
// Codex keeps no image the reader draws.
export async function terminalImage(
  home: string,
  t: TerminalInfo,
  line: string,
  n: number,
): Promise<{ mime: PasteImageType; bytes: Buffer } | null> {
  const id = t.agent?.sessionId;
  if (t.harness !== "claude" || !id || !SESSION_ID.test(id)) return null;
  const path = await claudeTranscript(home, id);
  if (!path) return null;
  let found: { mime: PasteImageType; bytes: Buffer } | null = null;
  await scanBackwards(
    path,
    (text) => {
      found = claudeImage(text, line, n);
      return found !== null;
    },
    2 * CONVERSATION_BYTES,
  );
  return found;
}

// The conversation of an agent terminal; null when it has none to read (a shell, Grok, a
// session not known yet, or a transcript that cannot be read). `steps` adds each answer's tool
// calls and thinking, for the reader; the summary and the judge read words only.
export async function terminalConversation(
  home: string,
  t: TerminalInfo,
  limit = CONVERSATION.limit,
  steps = false,
): Promise<ConversationMessage[] | null> {
  const id = t.agent?.sessionId;
  if (!id || !SESSION_ID.test(id)) return null;
  if (t.harness === "claude") {
    const path = await claudeTranscript(home, id);
    if (!path) return null;
    return steps
      ? cachedTurns(path, claudeTurnLine, limit)
      : readConversation(path, claudeLine, limit);
  }
  if (t.harness === "codex") {
    const path = await codexRollout(home, id);
    if (!path) return null;
    return steps
      ? cachedTurns(path, codexTurnLine, limit)
      : readConversation(path, codexLine, limit);
  }
  if (t.harness === "agy") {
    const messages = await agyConversation(agyConversationPath(home, id), limit);
    // The words only, as the other harnesses give them without `steps`.
    return steps || !messages ? messages : messages.map(({ steps: _, earlier: __, ...m }) => m);
  }
  return null;
}
