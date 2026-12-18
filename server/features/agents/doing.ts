import { z } from "zod";
import { jsonOrNull } from "../../json.ts";
import { scanBackwards } from "./discovery.ts";
import { userText } from "./turns.ts";

// What an agent works on: the title its harness gave the session and the last prompt.
// `lastMessage`: the start of the last thing it said; `question`: what an AskUserQuestion it
// has not had answered asks (Claude), or Codex's open `request_user_input`. `decides`: its last message ends the turn waiting on
// the user's decision (see asksDecision). `tool`: the tool it runs right now, with what on
// ("Bash: bun test", "Edit canvas.tsx"), from a call with no result yet (Claude).
export type Doing = {
  title?: string;
  prompt?: string;
  lastMessage?: string;
  question?: string;
  decides?: true;
  tool?: string;
};
export const TOOL_CHARS = 120;
export const TITLE_CHARS = 80;
export const PROMPT_CHARS = 300;
export const MESSAGE_CHARS = 300;
// A transcript without either record is not read past this.
const DOING_BYTES = 4 << 20;

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
// A prompt as the reader shows it (userText): another session's message without its Agentic OS
// envelope, whose id and sender would otherwise name the terminal.
const promptLine = (raw: string) => oneLine(userText(raw)?.text ?? "", PROMPT_CHARS);
// An agent's message as one line of plain text: bold and code marks dropped.
const said = (text: string) => oneLine(text.replace(/\*\*|`/g, ""), MESSAGE_CHARS);

// A turn that waits on the user's decision ends with a line "**Waiting on your decision:** …"
// ("**Espera tu decisión:** …" in the Spanish house style); a turn that only finished has none.
// Neither harness records the difference, so the text is the signal.
const DECISION = /^[\s*_>-]*(?:waiting on your decision|espera tu decisión)\b/imu;
export const asksDecision = (text: string) => DECISION.test(text);

const ClaudeText = z.looseObject({
  type: z.literal("assistant"),
  message: z.looseObject({
    content: z.array(
      z.looseObject({
        type: z.string(),
        text: z.string().optional(),
        id: z.string().optional(),
        name: z.string().optional(),
        input: z.unknown().optional(),
      }),
    ),
  }),
});
const ClaudeResults = z.looseObject({
  message: z.looseObject({
    content: z.array(z.looseObject({ type: z.string(), tool_use_id: z.string().optional() })),
  }),
});

const AskInput = z.looseObject({
  questions: z.array(z.looseObject({ question: z.string().min(1) })).min(1),
});
// The first question, and how many more the same call asks.
const askText = ({ questions }: z.infer<typeof AskInput>) =>
  oneLine(
    `${questions[0]?.question ?? ""}${questions.length > 1 ? ` (+${questions.length - 1})` : ""}`,
    MESSAGE_CHARS,
  );

// What a tool call works on, in a word or a line: the command, the file, the pattern.
const ToolInput = z.looseObject({
  command: z.string().optional(),
  file_path: z.string().optional(),
  notebook_path: z.string().optional(),
  pattern: z.string().optional(),
  description: z.string().optional(),
  url: z.string().optional(),
  query: z.string().optional(),
});
export function toolText(name: string, input: unknown): string {
  const i = ToolInput.safeParse(input);
  const d = i.success ? i.data : {};
  const file = d.file_path ?? d.notebook_path;
  const on = d.command ?? file?.split("/").pop() ?? d.pattern ?? d.description ?? d.url ?? d.query;
  return oneLine(on ? `${name}: ${on}` : name, TOOL_CHARS);
}

const ClaudeTitle = z.looseObject({ type: z.literal("ai-title"), aiTitle: z.string().min(1) });
// The name given with /rename (by the person or a plugin): the session's title over Claude's guess.
const ClaudeName = z.looseObject({
  type: z.literal("custom-title"),
  customTitle: z.string().min(1),
});
const ClaudePrompt = z.looseObject({
  type: z.literal("last-prompt"),
  lastPrompt: z.string().min(1),
});

// Claude writes both records to the transcript on every turn; its last text says whether
// the turn waits on a decision. An AskUserQuestion after that text and with no tool result
// after it is the question still open.
export async function claudeDoing(path: string): Promise<Doing> {
  const doing: Doing = {};
  // Claude writes the name right after the prompt each turn: reading back, it comes first.
  let named: string | undefined;
  let spoke = false;
  let answered = false;
  // The calls that have their result; parallel calls each get their own.
  const done = new Set<string>();
  await scanBackwards(
    path,
    (line) => {
      if (!spoke && line.includes('"assistant"')) {
        const r = ClaudeText.safeParse(jsonOrNull(line));
        const content = r.success ? r.data.message.content : [];
        // The newest call of this turn with no result yet: the tool running now.
        if (!doing.tool) {
          const call = content.findLast(
            (c) => c.type === "tool_use" && c.name && !(c.id ? done.has(c.id) : answered),
          );
          if (call?.name) doing.tool = toolText(call.name, call.input);
        }
        if (!answered && !doing.question) {
          const ask = content.find((c) => c.type === "tool_use" && c.name === "AskUserQuestion");
          const input = AskInput.safeParse(ask?.input);
          if (input.success) doing.question = askText(input.data);
        }
        const text = content.map((c) => (c.type === "text" ? (c.text ?? "") : "")).join("");
        if (text.trim()) {
          spoke = true;
          doing.lastMessage = said(text);
          if (asksDecision(text)) doing.decides = true;
        }
      } else if (!spoke && line.includes('"type":"user"') && line.includes('"tool_result"')) {
        answered = true;
        const r = ClaudeResults.safeParse(jsonOrNull(line));
        for (const c of r.success ? r.data.message.content : [])
          if (c.tool_use_id) done.add(c.tool_use_id);
      } else if (!named && line.includes('"custom-title"')) {
        const r = ClaudeName.safeParse(jsonOrNull(line));
        if (r.success) named = oneLine(r.data.customTitle, TITLE_CHARS);
      } else if (!doing.title && line.includes('"ai-title"')) {
        const r = ClaudeTitle.safeParse(jsonOrNull(line));
        if (r.success) doing.title = oneLine(r.data.aiTitle, TITLE_CHARS);
      } else if (!doing.prompt && line.includes('"last-prompt"')) {
        const r = ClaudePrompt.safeParse(jsonOrNull(line));
        if (r.success) doing.prompt = promptLine(r.data.lastPrompt) || undefined;
      }
      return Boolean((named || doing.title) && doing.prompt && spoke);
    },
    DOING_BYTES,
  );
  if (named) doing.title = named;
  return doing;
}

const CodexUserMessage = z.looseObject({
  type: z.literal("event_msg"),
  payload: z.looseObject({
    type: z.literal("item_completed"),
    item: z.looseObject({
      type: z.literal("UserMessage"),
      content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
    }),
  }),
});

const CodexTurnEnd = z.looseObject({
  type: z.literal("event_msg"),
  payload: z.looseObject({
    type: z.literal("task_complete"),
    last_agent_message: z.string().nullish(),
  }),
});

const CodexCall = z.looseObject({
  type: z.literal("response_item"),
  payload: z.looseObject({
    type: z.literal("function_call"),
    name: z.literal("request_user_input"),
    call_id: z.string(),
    arguments: z.string(),
  }),
});
const CALL_ID = /"call_id":"([^"]+)"/;

// Codex keeps no session title; the last message the user typed says what it works on. The
// end of the turn it started carries the agent's last message. A `request_user_input` call in
// the turn still running, with no output after it, is the question it waits on.
export async function codexDoing(path: string): Promise<Doing> {
  const doing: Doing = {};
  let ended = false;
  const answered = new Set<string>();
  await scanBackwards(
    path,
    (line) => {
      if (!ended && line.includes('"task_complete"')) {
        const r = CodexTurnEnd.safeParse(jsonOrNull(line));
        ended = r.success;
        const text = r.success ? (r.data.payload.last_agent_message ?? "") : "";
        if (text.trim()) doing.lastMessage = said(text);
        if (asksDecision(text)) doing.decides = true;
        return false;
      }
      if (line.includes('"turn_aborted"')) ended = true;
      if (!ended && !doing.question && line.includes('"function_call')) {
        // Outputs can be large: only their call id is read.
        const output = line.includes('"function_call_output"') && CALL_ID.exec(line)?.[1];
        if (output) answered.add(output);
        else if (line.includes('"request_user_input"')) {
          const r = CodexCall.safeParse(jsonOrNull(line));
          const input = AskInput.safeParse(jsonOrNull(r.data?.payload.arguments ?? ""));
          if (r.success && input.success && !answered.has(r.data.payload.call_id))
            doing.question = askText(input.data);
        }
        return false;
      }
      if (!line.includes('"UserMessage"')) return false;
      const r = CodexUserMessage.safeParse(jsonOrNull(line));
      const text = r.success ? r.data.payload.item.content.map((c) => c.text ?? "").join(" ") : "";
      if (text.trim()) doing.prompt = promptLine(text) || undefined;
      return Boolean(doing.prompt);
    },
    DOING_BYTES,
  );
  return doing;
}

export { claudeTranscript } from "../terminals/transcript.ts";
