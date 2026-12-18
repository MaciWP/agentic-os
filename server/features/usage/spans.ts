import { z } from "zod";
import { jsonOrNull } from "../../json.ts";
import { humanPrompt } from "./compliance.ts";

// Spans of agent work for agent_spans (migrations/020_agent_spans.sql): turns, waits on the user
// and compactions, read from the transcripts the usage ingest already walks. Names, times,
// outcomes and token counters only, never the text of a prompt, question or answer (ADR 0008).

export type SpanKind = "turn" | "wait_question" | "wait_plan" | "wait_permit" | "compaction";
// Who started a turn: the user typing, another agent (courier, peer messages) or the harness
// itself (task notifications, auto-continuations). "" when the transcript does not say.
export type Starter = "user" | "agent" | "system" | "";

export type Span = {
  harness: "claude" | "codex";
  // The harness's own id: the tool_use id of a wait, the line uuid of a turn or compaction, the
  // turn id of a Codex turn.
  id: string;
  sessionId: string;
  // Where it ran, for the project (agent_places, as agent_usage keeps it).
  cwd: string;
  branch: string;
  // The subagent's id; "" for the main conversation (subagents share the parent's session id).
  agentId: string;
  // The Agentic OS terminal, when the writer knows it (asks.ts); "" from transcripts.
  terminalId: string;
  kind: SpanKind;
  startedAt: string;
  // null: still open (a question nobody has answered yet).
  endedAt: string | null;
  // turn: done | error. wait: open | answered | declined | denied | interrupted | error, and
  // for permissions (asks.ts) terminal | gone | replaced | done.
  // compaction: auto | manual | idle.
  outcome: string;
  starter: Starter;
  // compaction: tokens before and after. turn: n1 = prompts left without a turn just before it
  // (an interrupted turn), so the gap to it is not a wait. Otherwise null.
  n1: number | null;
  n2: number | null;
};

// A compaction notice that follows its boundary by more than this is not about it. Measured
// 05-12 over 9 days: 43 of 43 notices came within 4.2 s.
const IDLE_NOTICE_MS = 10_000;
// Questions still open in one file; the oldest leaves first.
const MAX_OPEN = 20;
const ASK_KINDS: Record<string, SpanKind> = {
  AskUserQuestion: "wait_question",
  ExitPlanMode: "wait_plan",
};

const OpenAsk = z.object({
  id: z.string(),
  kind: z.enum(["wait_question", "wait_plan"]),
  at: z.string(),
});
type OpenAsk = z.infer<typeof OpenAsk>;
const Prompt = z.object({ at: z.string(), starter: z.enum(["user", "agent", "system"]) });
// A turn's start (its end less its duration) falls this close to its prompt's timestamp.
const START_SLACK_MS = 5_000;
const LastCompaction = z.object({
  id: z.string(),
  startedAt: z.string(),
  endedAt: z.string(),
  n1: z.number().nullable(),
  n2: z.number().nullable(),
});
// What the reader keeps between reads of one file, inside its ClaudeState.
export const SpanState = z.object({
  // The prompts since the last turn ended, with who sent them: the one nearest a turn's start
  // started it; those before it were left without a turn (interrupted).
  prompts: z.array(Prompt).max(MAX_OPEN).optional(),
  open: z.array(OpenAsk).max(MAX_OPEN).optional(),
  // The last automatic compaction, until a notice says it ran while idle.
  compaction: LastCompaction.optional(),
});
export type SpanState = z.infer<typeof SpanState>;

type File = { sessionId: string; agent: string };
type Place = { cwd: string; branch: string };

const Line = z.looseObject({
  type: z.string(),
  timestamp: z.string(),
  uuid: z.string().optional(),
  cwd: z.string().optional(),
  gitBranch: z.string().optional(),
});
const ToolUse = z.looseObject({ type: z.literal("tool_use"), id: z.string(), name: z.string() });
const ToolResult = z.looseObject({
  type: z.literal("tool_result"),
  tool_use_id: z.string(),
  is_error: z.boolean().optional(),
  content: z.unknown(),
});
const Content = z.looseObject({
  message: z.looseObject({ content: z.union([z.string(), z.array(z.unknown())]) }),
});
const TurnDuration = z.looseObject({
  subtype: z.literal("turn_duration"),
  durationMs: z.number().nonnegative(),
});
const Boundary = z.looseObject({
  subtype: z.literal("compact_boundary"),
  compactMetadata: z.looseObject({
    trigger: z.string().catch("auto"),
    preTokens: z.number().nonnegative().optional(),
    postTokens: z.number().nonnegative().optional(),
    durationMs: z.number().nonnegative().optional(),
  }),
});
const Origin = z.looseObject({ origin: z.looseObject({ kind: z.string() }).optional() });

const IDLE = /compacted_while_away|Compacted while idle/;

// Lines the usage reader would skip but spans need: turn ends, compactions and their idle notice,
// and the answer to a question still open in this file.
export function spanWanted(line: string, state: SpanState): boolean {
  if (line.includes('"type":"system"'))
    return (
      line.includes('"subtype":"turn_duration"') ||
      line.includes('"subtype":"compact_boundary"') ||
      IDLE.test(line)
    );
  return line.includes('"tool_result"') && (state.open ?? []).some((a) => line.includes(a.id));
}

const iso = (ms: number) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const before = (at: string, ms: number) => iso(Date.parse(at) - ms) ?? at;

// Who sent a prompt line, or null when the line is not a prompt.
export function starterOf(json: unknown): Exclude<Starter, ""> | null {
  const kind = Origin.safeParse(json).data?.origin?.kind;
  if (kind === "plugin" || kind === "peer") return "agent";
  if (kind === "task-notification" || kind === "auto-continuation") return "system";
  const text = humanPrompt(json);
  if (text === null) return null;
  // Agentic OS messages pasted before the courier mod marked them.
  return text.startsWith("[Agentic OS message") ? "agent" : "user";
}

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => (c as { text?: unknown })?.text)
    .filter((t): t is string => typeof t === "string")
    .join("\n");
};

// How a question ended, from its result: only the class is kept, never the text.
export function askOutcome(isError: boolean, content: unknown): string {
  if (!isError) return "answered";
  const text = textOf(content).trimStart();
  if (text.startsWith("The user doesn't want to proceed")) return "declined";
  if (text.startsWith("[Tool call interrupted") || text.startsWith("[Request interrupted"))
    return "interrupted";
  if (/^\S+ hook error:/.test(text) || text.startsWith("You are in a crew")) return "denied";
  return "error";
}

// Reads one parsed Claude line into spans. `raw` is the line's text, for cheap checks; `place`
// is where the file last said it was, for a line that does not say.
export function claudeSpans(
  raw: string,
  json: unknown,
  file: File,
  place: Place,
  state: SpanState,
  out: Span[],
): void {
  const l = Line.safeParse(json);
  if (!l.success) return;
  const { type, uuid } = l.data;
  // One ISO form for every stamp, so the measures can compare them as text.
  const at = iso(Date.parse(l.data.timestamp));
  if (!at) return;
  const base = {
    harness: "claude" as const,
    sessionId: file.sessionId,
    cwd: l.data.cwd ?? place.cwd,
    branch: l.data.gitBranch ?? place.branch,
    agentId: file.agent,
    terminalId: "",
    starter: "" as Starter,
    n1: null,
    n2: null,
  };
  if (type === "assistant") {
    if (!raw.includes('"AskUserQuestion"') && !raw.includes('"ExitPlanMode"')) return;
    const content = Content.safeParse(json).data?.message.content;
    for (const block of Array.isArray(content) ? content : []) {
      const t = ToolUse.safeParse(block);
      const kind = t.success ? ASK_KINDS[t.data.name] : undefined;
      if (!t.success || !kind) continue;
      const open = (state.open ?? []).filter((a) => a.id !== t.data.id);
      open.push({ id: t.data.id, kind: kind as "wait_question" | "wait_plan", at });
      state.open = open.slice(-MAX_OPEN);
      out.push({ ...base, id: t.data.id, kind, startedAt: at, endedAt: null, outcome: "open" });
    }
  } else if (type === "user") {
    const content = Content.safeParse(json).data?.message.content;
    if (state.open?.length && Array.isArray(content)) {
      for (const block of content) {
        const r = ToolResult.safeParse(block);
        if (!r.success) continue;
        const id = r.data.tool_use_id;
        const ask: OpenAsk | undefined = state.open?.find((a) => a.id === id);
        if (!ask) continue;
        state.open = state.open?.filter((a) => a.id !== id);
        out.push({
          ...base,
          id: ask.id,
          kind: ask.kind,
          startedAt: ask.at,
          endedAt: at,
          outcome: askOutcome(r.data.is_error === true, r.data.content),
        });
      }
    }
    const starter = starterOf(json);
    if (starter) state.prompts = [...(state.prompts ?? []), { at, starter }].slice(-MAX_OPEN);
  } else if (type === "system" && uuid) {
    const turn = TurnDuration.safeParse(json);
    if (turn.success) {
      const startedAt = before(at, turn.data.durationMs);
      // Prompts sent while the turn ran (queued messages) do not start it.
      const prompts = (state.prompts ?? []).filter(
        (p) => Date.parse(p.at) <= Date.parse(startedAt) + START_SLACK_MS,
      );
      const opener = prompts[prompts.length - 1];
      out.push({
        ...base,
        id: uuid,
        kind: "turn",
        startedAt,
        endedAt: at,
        outcome: "done",
        starter: opener?.starter ?? "",
        // Prompts left without a turn of their own since the last one ended: interrupted.
        n1: Math.max(0, prompts.length - 1),
      });
      state.prompts = undefined;
      return;
    }
    const b = Boundary.safeParse(json);
    if (b.success) {
      const m = b.data.compactMetadata;
      const span = {
        id: uuid,
        startedAt: before(at, m.durationMs ?? 0),
        endedAt: at,
        n1: m.preTokens ?? null,
        n2: m.postTokens ?? null,
      };
      out.push({
        ...base,
        ...span,
        kind: "compaction",
        outcome: m.trigger === "manual" ? "manual" : "auto",
      });
      state.compaction = m.trigger === "manual" ? undefined : span;
      return;
    }
    const last = state.compaction;
    if (last && IDLE.test(raw) && Date.parse(at) - Date.parse(last.endedAt) <= IDLE_NOTICE_MS) {
      out.push({ ...base, ...last, kind: "compaction", outcome: "idle" });
      state.compaction = undefined;
    }
  }
}

// The backfill's reader of a Claude file already counted for usage: spans alone, so it parses
// only prompts, asks, their answers and the system lines. `ctx` carries across slices.
export const SpanCtx = z.object({ cwd: z.string(), branch: z.string(), state: SpanState });
export type SpanCtx = z.infer<typeof SpanCtx>;

export function claudeSpanLines(lines: string[], file: File, ctx: SpanCtx): Span[] {
  const out: Span[] = [];
  for (const line of lines) {
    const prompt = line.includes('"type":"user"') && !line.includes('"tool_result"');
    const ask =
      line.includes('"type":"assistant"') &&
      (line.includes('"AskUserQuestion"') || line.includes('"ExitPlanMode"'));
    if (!prompt && !ask && !spanWanted(line, ctx.state)) continue;
    const json = jsonOrNull(line);
    const where = Line.safeParse(json);
    if (where.success) {
      ctx.cwd = where.data.cwd ?? ctx.cwd;
      ctx.branch = where.data.gitBranch ?? ctx.branch;
    }
    claudeSpans(line, json, file, ctx, ctx.state, out);
  }
  return out;
}

const TaskComplete = z.looseObject({
  type: z.literal("task_complete"),
  turn_id: z.string().min(1),
  started_at: z.number().optional(),
  completed_at: z.number().optional(),
  duration_ms: z.number().nonnegative().optional(),
  error: z.unknown().optional(),
});

// A Codex turn from its task_complete event, which carries both ends (epoch seconds). Codex
// marks no origin on a prompt, so the starter stays "".
export function codexTurn(
  payload: unknown,
  at: string,
  where: { sessionId: string } & Place,
): Span | null {
  const t = TaskComplete.safeParse(payload);
  if (!t.success) return null;
  const endedAt =
    (t.data.completed_at !== undefined && iso(t.data.completed_at * 1000)) || iso(Date.parse(at));
  if (!endedAt) return null;
  const startedAt =
    (t.data.started_at !== undefined && iso(t.data.started_at * 1000)) ||
    before(endedAt, t.data.duration_ms ?? 0);
  return {
    harness: "codex",
    id: t.data.turn_id,
    ...where,
    agentId: "",
    terminalId: "",
    kind: "turn",
    startedAt,
    endedAt,
    outcome: t.data.error ? "error" : "done",
    starter: "",
    n1: null,
    n2: null,
  };
}
