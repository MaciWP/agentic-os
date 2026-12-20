import { stat } from "node:fs/promises";
import { z } from "zod";
import {
  CONVERSATION,
  type ConversationImage,
  type ConversationMessage,
  type ConversationStep,
  DETAIL,
  FROM_INTERRUPT,
  type FromKind,
  IMAGE_LINE,
  PASTE_IMAGE_TYPES,
  type PasteImageType,
} from "../../../shared/terminals.ts";
import { jsonOrNull } from "../../json.ts";
import { detailOf, writtenBy } from "./details.ts";
import { scanBackwards } from "./discovery.ts";

// An agent's conversation with the steps of each answer (tool calls, thinking), for the reader
// that replaces the terminal. Apart from claudeLine/codexLine on purpose: the effort judge and
// the summary read those and must not see steps. The route is remote, so a tool shows its input
// only, as one line or as a cut `detail` (details.ts), never its output, and secrets are covered
// in what is sent.

const CONVERSATION_BYTES = 16 << 20;
const SUMMARY_CHARS = 120;
const ERROR_LINES = 3;
const ERROR_CHARS = 240;
const THINKING_CHARS = 2000;
// A message that was pasted whole: a log or a config file may be one.
const PASTE_CHARS = 4000;

// What one transcript line holds, in order.
// `needs`: the file a message's words are in; `wrote`: what a Write call put in a file. Both
// stay here: `assemble` joins them and neither goes out. `images`: where the bytes of the
// images a user attached, or a tool gave back, are (imageBlocks).
export type Part =
  | {
      kind: "msg";
      role: "user" | "assistant";
      text: string;
      at: string | null;
      from?: string;
      fromKind?: FromKind;
      images?: ConversationImage[];
    }
  | {
      kind: "step";
      step: ConversationStep;
      at: string | null;
      id?: string;
      needs?: string;
      wrote?: { path: string; text: string };
    }
  | {
      kind: "result";
      id: string;
      error: string | null;
      at: string | null;
      images?: ConversationImage[];
    };

const SECRETS: [RegExp, string][] = [
  [/\b(Bearer|Basic)\s+[^\s"']+/gi, "$1 •••"],
  [/\b(Authorization|Cookie|X-Api-Key)(\s*[:=]\s*)[^\n"']+/gi, "$1$2•••"],
  [/\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|PWD|AUTH)[A-Z0-9_]*)=[^\s"']+/g, "$1=•••"],
  [/\b(sk|pk|rk|ghp|gho|ghs|ghu|glpat|xox[abprs])[-_][A-Za-z0-9_-]{10,}/g, "•••"],
];
export function redact(text: string): string {
  return SECRETS.reduce((out, [re, to]) => out.replace(re, to), text);
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
const home = (text: string) => text.replace(/\/(?:Users|home)\/[^/\s"']+/g, "~");
// What any agent's text goes out as, to every route: home shortened, secrets covered.
export const covered = (text: string) => redact(home(text));
// One line: the first non-empty one, home shortened, secrets covered.
const oneLine = (text: string) =>
  clip(covered(text.split("\n").find((l) => l.trim()) ?? "").trim(), SUMMARY_CHARS);
export const errorLines = (text: string) =>
  clip(
    covered(
      text
        .split("\n")
        .filter((l) => l.trim())
        .slice(0, ERROR_LINES)
        .join("\n"),
    ),
    ERROR_CHARS,
  );

// Thinking goes out as the summaries do: home shortened, secrets covered, cut.
// ponytail: no "Thinking · N s": a thinking record is stamped when it is written and carries no
// start, so a time taken from its neighbours would be made up; add it when a transcript has one.
export const thought = (text: string) => clip(covered(text), THINKING_CHARS);

// What a tool did, as a person would say it: a file by its name (the path is noise in a
// reader), a command by the description the agent gave it, else the field that says the most.
const PATH_KEYS = ["file_path", "notebook_path", "path"];
const INPUT_KEYS = [
  "description",
  "pattern",
  "url",
  "query",
  "skill",
  "subject",
  "command",
  "prompt",
];
const fileName = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) ?? path;
function inputSummary(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const record = input as Record<string, unknown>;
  for (const key of PATH_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return oneLine(fileName(value.trim()));
  }
  for (const key of INPUT_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return oneLine(value);
  }
  return "";
}

// What a user record says, as the user wrote it: the harness's own tags are taken out, a
// block pasted into a message folds to one line, a slash command reads as typed. `from` names
// who sent a message the user did not type (a plugin, a background task, a crew's room, an
// interrupt).
const TAG_BLOCK =
  /<(system-reminder|local-command-stdout|local-command-stderr|local-command-caveat)>[\s\S]*?<\/\1>/g;
// Claude writes the paste's id on the closing tag too: </pasted_content id="a418">.
const PASTED = /<pasted_content[^>]*>([\s\S]*?)<\/pasted_content[^>]*>/g;
// A message another Claude session sent through its inbox socket, named after that session.
// Claude records it as "Another Claude session sent a message: <cross-session-message …>".
const CROSS = /^[^<]{0,80}<cross-session-message([^>]*)>([\s\S]*?)<\/cross-session-message>/;
// A message that is nothing but a paste is the message: the composer and Agentic OS paste what
// they send, and a long one would otherwise read as "[Pasted text]".
const ONLY_PASTE =
  /^\s*<pasted_content[^>]*>((?:(?!<pasted_content)[\s\S])*?)<\/pasted_content[^>]*>\s*$/;
// What Agentic OS hands a session (deliveryText in coordination/messages.ts): a post of a
// crew's room, or another session's message, under a header line and over how to answer it.
const DELIVERED =
  /^\[Agentic OS (?:room "([^"]*)" ·(?: post \S+)? from (@[^\]\s]+)|message \S+ from )[^\]\n]*\]\n/;
const PLUGIN_SAYS = /^The \S+ plugin sent a message:\s*/;
const HOW_TO_ANSWER =
  /\n\n+(?:Post in the room|Reply only if the message asks for one|Answer in the room only if this asks something of you): [\s\S]*$/;
// What a crew writes above a post (roomPrefix in crews/service.ts): the posts its reader got
// without a turn, and whom the post is for.
const ROOM_NOTES =
  /^(?:Also in the room since your last turn[^\n]*\n(?:- [^\n]*\n)*\n)?(?:To you: answer it\.\n|To everyone: answer only if [^\n]*\n|To @[^:\n]+: for your information; do not answer it\.\n)?/;
export function userText(
  raw: string,
  origin?: string,
): { text: string; from?: string; fromKind?: FromKind } | null {
  const ended = { from: "Background task", fromKind: "task" as const };
  const task = /^<task-notification>[\s\S]*?<summary>([\s\S]*?)<\/summary>/.exec(raw);
  if (task) return { text: oneLine(task[1] ?? "") || "A background task ended.", ...ended };
  if (raw.startsWith("<task-notification>")) return { text: "A background task ended.", ...ended };
  const cross = CROSS.exec(raw);
  if (cross) {
    const name = /from-name="([^"]*)"/.exec(cross[1] ?? "")?.[1];
    const said = userText(cross[2] ?? "");
    if (!said) return null;
    return {
      text: said.text,
      from: said.from ?? (name || "another session"),
      fromKind: said.fromKind ?? "session",
    };
  }
  const only = ONLY_PASTE.exec(raw.replace(TAG_BLOCK, ""));
  if (only) {
    // Pasted, so it may be a log or a file: secrets covered, and a long one cut.
    const said = userText((only[1] ?? "").trim(), origin);
    return said && { ...said, text: clip(redact(said.text), PASTE_CHARS) };
  }
  // Claude opens a plugin's message with a line that only repeats who sent it.
  const body = raw.replace(PLUGIN_SAYS, "");
  const delivered = DELIVERED.exec(body);
  if (delivered) {
    const [, room, role] = delivered;
    const rest = body.slice(delivered[0].length).replace(HOW_TO_ANSWER, "");
    const text = (role ? rest.replace(ROOM_NOTES, "") : rest).trim();
    if (!text) return null;
    // What the user posted in the room is the user's own message.
    if (role === "@user") return { text };
    return role
      ? { text, from: `${role} in ${room}`, fromKind: "room" }
      : { text, from: "another session", fromKind: "session" };
  }
  const command =
    /<command-name>([^<]*)<\/command-name>[\s\S]*?(?:<command-args>([^<]*)<\/command-args>)?/.exec(
      raw,
    );
  const text = (
    command
      ? `${command[1] ?? ""} ${command[2] ?? ""}`
      : body.replace(TAG_BLOCK, "").replace(PASTED, (_, body: string) => {
          const n = body.trim().split("\n").length;
          return `[Pasted text · ${n} ${n === 1 ? "line" : "lines"}]`;
        })
  ).trim();
  if (!text) return null;
  if (/^\[Request interrupted by user/.test(text))
    return { text: "Interrupted", from: FROM_INTERRUPT, fromKind: "interrupt" };
  if (!origin || origin === "human") return { text };
  return { text: text.replace(PLUGIN_SAYS, "").trim() || text, from: origin, fromKind: "plugin" };
}
// A detail's text goes out as the summaries do, cut to its own size.
const detailText = (text: string, max: number) => clip(redact(home(text)), max);
// mcp__server__tool reads as its tool's name.
const toolName = (name: string) =>
  name.startsWith("mcp__") ? (name.split("__").at(-1) ?? name) : name;

const Block = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  name: z.string().optional(),
  id: z.string().optional(),
  input: z.unknown().optional(),
  tool_use_id: z.string().optional(),
  is_error: z.boolean().optional(),
  content: z.unknown().optional(),
});
type Block = z.infer<typeof Block>;
const ClaudeRecord = z.looseObject({
  type: z.enum(["user", "assistant"]),
  // Who wrote a user record: "human", or a plugin (with its name) that submitted the prompt.
  origin: z.looseObject({ kind: z.string(), name: z.string().optional() }).optional(),
  isMeta: z.boolean().optional(),
  isSidechain: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  uuid: z.string().optional(),
  timestamp: z.string().optional(),
  message: z.looseObject({ content: z.union([z.string(), z.array(Block)]) }),
});
const ClaudeQueued = z.looseObject({
  type: z.literal("attachment"),
  timestamp: z.string().optional(),
  attachment: z.looseObject({ type: z.literal("queued_command"), prompt: z.unknown() }),
});

// A tool result's text: a string, or text blocks.
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => (c && typeof c === "object" && typeof c.text === "string" ? c.text : ""))
    .filter(Boolean)
    .join("\n");
}

// The image blocks of a record, in document order, those inside a tool's result included: their
// index is the `n` of a ConversationImage, and claudeImage counts the same way. Claude copies a
// result into the record's `toolUseResult` too; that copy is outside `content`, never counted.
// A block in another form (a URL, an unknown type) keeps its place and has no bytes to show.
const ImageBlock = z.looseObject({
  type: z.literal("image"),
  source: z.looseObject({
    type: z.literal("base64"),
    media_type: z.enum(PASTE_IMAGE_TYPES),
    data: z.string(),
  }),
});
type Placed = { top: number; mime: PasteImageType | null; data: string };
const isResult = (type: unknown) =>
  typeof type === "string" && (type === "tool_result" || type.endsWith("_tool_result"));
function imageBlocks(content: readonly unknown[]): Placed[] {
  const out: Placed[] = [];
  const add = (block: unknown, top: number) => {
    if ((block as { type?: unknown } | null)?.type !== "image") return;
    const r = ImageBlock.safeParse(block);
    out.push(
      r.success
        ? { top, mime: r.data.source.media_type, data: r.data.source.data }
        : { top, mime: null, data: "" },
    );
  };
  content.forEach((block, top) => {
    add(block, top);
    const b = block as { type?: unknown; content?: unknown } | null;
    if (isResult(b?.type) && Array.isArray(b?.content)) for (const c of b.content) add(c, top);
  });
  return out;
}

// The bytes of image `n` of record `uuid`, if this line is that record and has that image.
export function claudeImage(
  line: string,
  uuid: string,
  n: number,
): { mime: PasteImageType; bytes: Buffer } | null {
  // Cheap first: most lines are other records. A record's parentUuid names it too, so the
  // parsed uuid decides.
  if (!line.includes(`"uuid":"${uuid}"`)) return null;
  const r = ClaudeRecord.safeParse(jsonOrNull(line));
  const content = r.success && r.data.uuid === uuid ? r.data.message.content : null;
  if (!Array.isArray(content)) return null;
  const image = imageBlocks(content)[n];
  return image?.mime ? { mime: image.mime, bytes: Buffer.from(image.data, "base64") } : null;
}

function userPart(raw: string, at: string | null, origin?: string): Part | null {
  const said = userText(raw, origin);
  return said ? { kind: "msg", role: "user", at, ...said } : null;
}

function claudeBlock(
  block: Block,
  role: "user" | "assistant",
  at: string | null,
  origin?: string,
): Part | null {
  const type = block.type;
  if (type === "text") {
    if (role === "user") return userPart(block.text ?? "", at, origin);
    const text = block.text?.trim() ?? "";
    return text ? { kind: "msg", role, text, at } : null;
  }
  if (type === "tool_result" || type.endsWith("_tool_result")) {
    if (!block.tool_use_id) return null;
    const error = block.is_error ? errorLines(resultText(block.content)) : null;
    return { kind: "result", id: block.tool_use_id, error, at };
  }
  if (role === "user") return null;
  if (type === "thinking" || type === "redacted_thinking") {
    const text = block.thinking?.trim();
    return {
      kind: "step",
      at,
      step: { type: "thinking", ...(text ? { text: thought(text) } : {}) },
    };
  }
  if (type === "tool_use" || type === "server_tool_use") {
    const full = block.name ?? "tool";
    const shown = detailOf(full, block.input, detailText);
    const wrote = writtenBy(full, block.input, detailText);
    const step: ConversationStep = {
      type: "tool",
      name: toolName(full),
      summary: inputSummary(block.input),
      state: "running",
      ...(shown ? { detail: shown.detail } : {}),
    };
    return {
      kind: "step",
      step,
      at,
      ...(block.id ? { id: block.id } : {}),
      ...(shown?.needs ? { needs: shown.needs } : {}),
      ...(wrote ? { wrote } : {}),
    };
  }
  return { kind: "step", step: { type: "other", kind: type }, at };
}

export function claudeTurnLine(line: string): Part[] {
  if (line.includes('"queued_command"')) {
    const r = ClaudeQueued.safeParse(jsonOrNull(line));
    if (!r.success) return [];
    const prompt = r.data.attachment.prompt;
    const part = userPart(
      typeof prompt === "string" ? prompt : resultText(prompt),
      r.data.timestamp ?? null,
    );
    return part ? [part] : [];
  }
  if (!line.includes('"user"') && !line.includes('"assistant"')) return [];
  const r = ClaudeRecord.safeParse(jsonOrNull(line));
  if (!r.success || r.data.isMeta || r.data.isSidechain || r.data.isCompactSummary) return [];
  const at = r.data.timestamp ?? null;
  const role = r.data.type;
  const content = r.data.message.content;
  const origin = r.data.origin && (r.data.origin.name ?? r.data.origin.kind);
  const uuid = r.data.uuid;
  if (typeof content === "string") {
    if (role === "user") {
      const part = userPart(content, at, origin);
      return part ? [part] : [];
    }
    const text = content.trim();
    return text ? [{ kind: "msg", role, text, at }] : [];
  }
  const placed = uuid && IMAGE_LINE.test(uuid) ? imageBlocks(content) : [];
  const refs = (top: number): ConversationImage[] =>
    placed.flatMap((p, n) =>
      uuid && p.top === top && p.mime ? [{ line: uuid, n, mime: p.mime }] : [],
    );
  const parts: Part[] = [];
  // The images the user attached go with the words of the record, or alone.
  const attached: ConversationImage[] = [];
  content.forEach((b, top) => {
    const part = claudeBlock(b, role, at, origin);
    const own = refs(top);
    if (part?.kind === "result" && own.length) parts.push({ ...part, images: own });
    else if (part) parts.push(part);
    else if (role === "user" && b.type === "image") attached.push(...own);
  });
  if (attached.length) {
    const said = parts.find((p) => p.kind === "msg" && p.role === "user");
    if (said?.kind === "msg") said.images = attached;
    else parts.push({ kind: "msg", role: "user", text: "", at, images: attached });
  }
  return parts;
}

const CodexText = z.looseObject({ type: z.string(), text: z.string().optional() });
const CodexItem = z.looseObject({
  type: z.literal("event_msg"),
  timestamp: z.string().optional(),
  payload: z.looseObject({
    type: z.literal("item_completed"),
    item: z.looseObject({ type: z.string() }),
  }),
});
const str = (v: unknown) => (typeof v === "string" ? v : "");
const failed = (item: Record<string, unknown>) =>
  item.status === "failed" || (typeof item.exit_code === "number" && item.exit_code !== 0);
// How long Codex says an item took: { secs, nanos }.
const CodexDuration = z.object({ secs: z.number().nonnegative(), nanos: z.number().nonnegative() });
function codexMs(item: Record<string, unknown>): { ms?: number } {
  const d = CodexDuration.safeParse(item.duration);
  return d.success ? { ms: Math.round(d.data.secs * 1000 + d.data.nanos / 1e6) } : {};
}

function codexTool(item: Record<string, unknown>): ConversationStep | null {
  const state = failed(item) ? "error" : "ok";
  const tool = (name: string, summary: string): ConversationStep => ({
    type: "tool",
    name,
    summary: oneLine(summary),
    state,
    ...(state === "error" ? { error: errorLines(str(item.stderr) || str(item.stdout)) } : {}),
    ...codexMs(item),
  });
  switch (item.type) {
    case "CommandExecution": {
      // Codex parses what a command does: a read or a search reads as one, by file name.
      const parsed = Array.isArray(item.parsed_cmd) ? item.parsed_cmd : [];
      const first =
        parsed.length === 1 && parsed[0] && typeof parsed[0] === "object" ? parsed[0] : null;
      const kind = first ? str((first as Record<string, unknown>).type) : "";
      const about = first
        ? str((first as Record<string, unknown>).name) ||
          str((first as Record<string, unknown>).query)
        : "";
      if (kind === "read" && about) return tool("Read", fileName(about));
      if (kind === "search" && about) return tool("Grep", about);
      if (kind === "list_files")
        return tool("Glob", fileName(str((first as Record<string, unknown>).path)) || ".");
      const command = Array.isArray(item.command) ? item.command : [];
      return tool("Bash", str(command.at(-1)));
    }
    case "FileChange": {
      const changes = Array.isArray(item.changes) ? item.changes.map((c) => fileName(str(c))) : [];
      const more = changes.length > 1 ? ` +${changes.length - 1}` : "";
      return tool("Edit", `${changes[0] ?? ""}${more}`);
    }
    case "McpToolCall":
      return tool(str(item.tool) || "MCP", str(item.server));
    case "Extension":
      return tool(str(item.kind) || "Extension", str(item.query));
    case "ImageView":
      return tool("View image", str(item.path).replace(/^file:\/\//, ""));
    case "SubAgentActivity":
      return tool("Subagent", `${str(item.kind)} ${str(item.agent_path)}`);
    default:
      return null;
  }
}

export function codexTurnLine(line: string): Part[] {
  if (!line.includes('"item_completed"')) return [];
  const r = CodexItem.safeParse(jsonOrNull(line));
  if (!r.success) return [];
  const item = r.data.payload.item as Record<string, unknown> & { type: string };
  const at = r.data.timestamp ?? null;
  if (item.type === "UserMessage" || item.type === "AgentMessage") {
    const blocks = z.array(CodexText).safeParse(item.content);
    const text = (blocks.success ? blocks.data : [])
      .filter((c) => c.type.toLowerCase() === "text")
      .map((c) => c.text ?? "")
      .join("\n\n")
      .trim();
    if (item.type === "UserMessage") {
      const part = userPart(text, at);
      return part ? [part] : [];
    }
    return text ? [{ kind: "msg", role: "assistant", text, at }] : [];
  }
  if (item.type === "Reasoning") {
    const summary = Array.isArray(item.summary_text)
      ? item.summary_text.map(str).join("\n").trim()
      : "";
    return [
      {
        kind: "step",
        at,
        step: { type: "thinking", ...(summary ? { text: thought(summary) } : {}) },
      },
    ];
  }
  const step = codexTool(item);
  return [{ kind: "step", at, step: step ?? { type: "other", kind: item.type } }];
}

// Parts in file order become messages: a user's words open a message, everything the agent
// does until the next one is one answer. A tool without a result is still running when its
// answer is the last message, and was interrupted otherwise.
export function assemble(parts: Part[], limit: number): ConversationMessage[] {
  const results = new Map<
    string,
    { error: string | null; at: string | null; images?: ConversationImage[] }
  >();
  for (const p of parts)
    if (p.kind === "result")
      results.set(p.id, { error: p.error, at: p.at, ...(p.images && { images: p.images }) });
  const capped = (images: ConversationImage[] | undefined) =>
    images?.length ? { images: images.slice(0, CONVERSATION.images) } : {};
  // How long a call took: from its record to its result's, when both carry a time.
  const took = (from: string | null, to: string | null) => {
    const ms = from && to ? Date.parse(to) - Date.parse(from) : Number.NaN;
    return Number.isFinite(ms) && ms >= 0 ? { ms: Math.round(ms) } : {};
  };
  type Building = ConversationMessage & { steps: ConversationStep[] };
  // A user message carries no steps: `steps` is dropped from it at the end.
  const out: Building[] = [];
  const answer = (at: string | null): Building => {
    const last = out.at(-1);
    if (last?.role === "assistant") return last;
    const next: Building = { role: "assistant", text: "", at, steps: [] };
    out.push(next);
    return next;
  };
  // A plan's titles as the calls read gave them (a later call names a task by its id only), and
  // what each Write put in its file (a message sent with --text-file names the file).
  const titles = new Map<string, string>();
  const written = new Map<string, string>();
  const whole = (p: Extract<Part, { kind: "step" }>): ConversationStep => {
    if (p.wrote) written.set(p.wrote.path, p.wrote.text);
    const detail = p.step.type === "tool" ? p.step.detail : undefined;
    if (p.step.type !== "tool" || !detail) return p.step;
    if (detail.kind === "tasks") {
      for (const t of detail.tasks) if (t.title) titles.set(t.id, t.title);
      const tasks = detail.tasks.map((t) =>
        t.title ? t : { ...t, title: titles.get(t.id) ?? "" },
      );
      return { ...p.step, detail: { ...detail, tasks } };
    }
    const text = detail.kind === "message" && !detail.text && p.needs && written.get(p.needs);
    return text ? { ...p.step, detail: { ...detail, text } } : p.step;
  };
  for (const part of parts) {
    if (part.kind === "result") continue;
    const p = part.kind === "step" ? { ...part, step: whole(part) } : part;
    if (p.kind === "msg" && p.role === "user") {
      // The user's own words join; a message someone else sent stays apart, with its sender.
      const last = out.at(-1);
      if (last?.role === "user" && !last.from && !p.from) {
        last.text = [last.text, p.text].filter(Boolean).join("\n\n");
        Object.assign(last, capped([...(last.images ?? []), ...(p.images ?? [])]));
      } else
        out.push({
          role: "user",
          text: p.text,
          at: p.at,
          steps: [],
          ...(p.from ? { from: p.from } : {}),
          ...(p.fromKind ? { fromKind: p.fromKind } : {}),
          ...capped(p.images),
        });
      continue;
    }
    if (p.kind === "msg") {
      const m = answer(p.at);
      m.text = m.text ? `${m.text}\n\n${p.text}` : p.text;
      m.steps.push({ type: "text", text: p.text });
      continue;
    }
    const m = answer(p.at);
    if (p.step.type === "tool" && p.id) {
      const result = results.get(p.id);
      if (result) {
        const done = { ...p.step, ...took(p.at, result.at), ...capped(result.images) };
        m.steps.push(
          result.error === null
            ? { ...done, state: "ok" }
            : { ...done, state: "error", error: result.error },
        );
      } else {
        m.steps.push(p.step);
      }
    } else
      m.steps.push(
        p.step.type === "tool" && p.step.state === "running" ? { ...p.step, state: "ok" } : p.step,
      );
  }
  const last = out.at(-1);
  const kept: ConversationMessage[] = out.slice(-limit).map((built) => {
    const { steps, ...m } = built;
    if (m.role === "user") return m;
    const settled =
      built === last
        ? steps
        : steps.map((s) =>
            s.type === "tool" && s.state === "running"
              ? { ...s, state: "interrupted" as const }
              : s,
          );
    const earlier = Math.max(0, settled.length - CONVERSATION.steps);
    return { ...m, steps: settled.slice(earlier), ...(earlier ? { earlier } : {}) };
  });
  return fit(kept);
}

// The details of one read fit DETAIL.bytes, the newest first: an older call past that is the
// plain row again. Changes the steps it is given.
function fit(messages: ConversationMessage[]): ConversationMessage[] {
  let room = DETAIL.bytes;
  for (const m of messages.toReversed()) {
    const steps = m.steps ?? [];
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i];
      if (step?.type !== "tool" || !step.detail) continue;
      room -= JSON.stringify(step.detail).length;
      if (room >= 0) continue;
      const { detail: _, ...plain } = step;
      steps[i] = plain;
    }
  }
  return messages;
}

// A plan's tasks with the titles the calls read did not give: the call that named them is older
// than what was read, and the workboard keeps the plan. The messages given are left as they
// are (a cache holds them).
export function titled(
  messages: ConversationMessage[],
  titles: ReadonlyMap<string, string>,
): ConversationMessage[] {
  const untitled = (s: ConversationStep) =>
    s.type === "tool" &&
    s.detail?.kind === "tasks" &&
    s.detail.tasks.some((t) => !t.title && titles.has(t.id));
  if (!messages.some((m) => m.steps?.some(untitled))) return messages;
  return fit(
    messages.map((m) =>
      m.steps
        ? {
            ...m,
            steps: m.steps.map((s) =>
              s.type === "tool" && s.detail?.kind === "tasks"
                ? {
                    ...s,
                    detail: {
                      ...s.detail,
                      tasks: s.detail.tasks.map((t) =>
                        t.title
                          ? t
                          : { ...t, title: detailText(titles.get(t.id) ?? "", DETAIL.cell) },
                      ),
                    },
                  }
                : s,
            ),
          }
        : m,
    ),
  );
}

// The model and effort of a Claude session's last answer, as its transcript records them on
// each assistant record: what the reader shows beside the mode.
const Answered = z.looseObject({
  type: z.literal("assistant"),
  isSidechain: z.boolean().optional(),
  effort: z.string().max(40).optional(),
  message: z.looseObject({ model: z.string().max(200).optional() }),
});
export type Running = { model?: string; effort?: string };
const running = new Map<string, { stamp: string; said: Running }>();
export async function claudeRunning(path: string): Promise<Running> {
  const s = await stat(path).catch(() => null);
  if (!s) return {};
  const stamp = `${s.size}:${s.mtimeMs}`;
  const hit = running.get(path);
  if (hit?.stamp === stamp) return hit.said;
  let said: Running = {};
  await scanBackwards(
    path,
    (text) => {
      if (!text.includes('"assistant"')) return false;
      const r = Answered.safeParse(jsonOrNull(text));
      const model = r.success && !r.data.isSidechain ? r.data.message.model : undefined;
      // "<synthetic>" is Claude Code's own notice, not an answer.
      if (!r.success || !model || model.startsWith("<")) return false;
      said = { model, ...(r.data.effort ? { effort: r.data.effort } : {}) };
      return true;
    },
    CONVERSATION_BYTES,
  );
  running.delete(path);
  running.set(path, { stamp, said });
  if (running.size > CACHE_SIZE) running.delete(running.keys().next().value as string);
  return said;
}

// The last `limit` messages with their steps, read from the end of the file.
export async function readTurns(
  path: string,
  line: (text: string) => Part[],
  limit = CONVERSATION.limit,
): Promise<ConversationMessage[] | null> {
  const found: Part[][] = [];
  let runs = 0;
  let role: string | null = null;
  const read = await scanBackwards(
    path,
    (text) => {
      const parts = line(text);
      if (parts.length === 0) return false;
      found.push(parts);
      for (const p of parts.toReversed()) {
        if (p.kind === "result") continue;
        const r = p.kind === "msg" ? p.role : "assistant";
        if (r !== role) {
          role = r;
          runs++;
        }
      }
      // One run past the limit, so the oldest message kept is whole.
      return runs > limit;
    },
    CONVERSATION_BYTES,
  );
  if (!read) return null;
  return assemble(found.reverse().flat(), limit);
}

// A reader polls every few seconds: an unchanged transcript is not read again.
const CACHE_SIZE = 32;
const cache = new Map<string, { stamp: string; messages: ConversationMessage[] }>();
export async function cachedTurns(
  path: string,
  line: (text: string) => Part[],
  limit: number,
): Promise<ConversationMessage[] | null> {
  const s = await stat(path).catch(() => null);
  if (!s) return null;
  const key = `${path}\0${limit}`;
  const stamp = `${s.size}:${s.mtimeMs}`;
  const hit = cache.get(key);
  if (hit?.stamp === stamp) return hit.messages;
  const messages = await readTurns(path, line, limit);
  if (!messages) return null;
  cache.delete(key);
  cache.set(key, { stamp, messages });
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string);
  return messages;
}
