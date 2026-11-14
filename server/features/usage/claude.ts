import { z } from "zod";
import { jsonOrNull } from "../../json.ts";
import { humanPrompt, judge, newTurn, Turn, turnAssistant, turnUser } from "./compliance.ts";
import { clip, n, type Parsed, type Usage } from "./parsed.ts";

const ClaudeTokens = z.looseObject({
  input_tokens: n,
  cache_creation_input_tokens: n.optional(),
  cache_read_input_tokens: n.optional(),
  output_tokens: n,
  cache_creation: z
    .looseObject({ ephemeral_1h_input_tokens: n.optional() })
    .optional()
    .catch(undefined),
});
// When the advisor runs, one message holds several API calls: the top-level counts are the sum
// of the `message` iterations, and the `advisor_message` ones are counted nowhere else.
const Iteration = ClaudeTokens.extend({ type: z.string(), model: z.string().optional() });
const ClaudeUsage = ClaudeTokens.extend({
  iterations: z.array(Iteration).nullish().catch(undefined),
});
const Block = z.looseObject({
  type: z.string(),
  id: z.string().optional(),
  name: z.string().optional(),
  input: z.unknown().optional(),
});
const ClaudeLine = z.looseObject({
  type: z.string(),
  uuid: z.string().optional(),
  timestamp: z.string(),
  cwd: z.string().optional(),
  gitBranch: z.string().optional(),
});
const AssistantLine = ClaudeLine.extend({
  type: z.literal("assistant"),
  attributionSkill: z.string().nullish(),
  advisorModel: z.string().nullish(),
  effort: z.string().nullish(),
  perTurnEffort: z.string().nullish(),
  message: z.looseObject({
    id: z.string(),
    model: z.string(),
    usage: ClaudeUsage.optional(),
    content: z.array(z.unknown()).catch([]),
  }),
});
const UserLine = ClaudeLine.extend({
  type: z.literal("user"),
  message: z.looseObject({ content: z.union([z.string(), z.array(z.unknown())]) }),
});
const ToolResult = z.looseObject({
  type: z.literal("tool_result"),
  tool_use_id: z.string(),
  is_error: z.boolean().optional(),
  content: z.unknown(),
});
const AttachmentLine = ClaudeLine.extend({
  type: z.literal("attachment"),
  uuid: z.string(),
  attachment: z.looseObject({
    type: z.string(),
    hookName: z.string().optional(),
    content: z.unknown().optional(),
    command: z.string().optional(),
    stderr: z.string().optional(),
    durationMs: z.number().optional(),
  }),
});

// Claude Code's own running cost of the session, written again as it grows; the last one holds.
// Not documented: read loosely, and a line that does not fit is skipped.
const CostState = z.looseObject({
  type: z.literal("cost-state"),
  // Epoch ms; the bound keeps toISOString from throwing.
  startTime: z.number().nonnegative().max(8.64e15),
  totalCostUSD: z.number().nonnegative(),
  modelUsage: z.record(z.string(), z.looseObject({ costUSD: z.number().catch(0) })).catch({}),
});

const HOOK_OUTCOME: Record<string, string> = {
  hook_success: "ok",
  hook_non_blocking_error: "error",
  hook_blocking_error: "block",
  hook_cancelled: "timeout",
};
// A skill's body, as Claude Code adds it to the prompt when the skill loads.
const SKILL_BODY = /^Base directory for this skill: \S*?([\w.-]+)\/?\s*$/m;
const COMMAND = /<command-name>(\/[^<\s]{1,80})<\/command-name>/;
// "PreToolUse:Bash hook error: [security-gate] …": the hook that blocked a tool call.
const HOOK_BLOCK = /^(\w+(?::[\w.-]+)?) hook error:\s*(?:\[([\w.-]{1,60})\])?/;
// Bounded: hook commands can be long shell scripts, and an open `[\w.-]+` backtracks over them.
export const SCRIPT = /(?<![\w.-])([\w-][\w.-]{0,80}\.(?:ts|mts|js|mjs|sh|py))(?![\w.-])/;

const SkillInput = z.looseObject({ skill: z.string().min(1) });
const AgentInput = z.looseObject({
  subagent_type: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
});

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const first = content.find(
    (c): c is { text: string } => typeof (c as { text?: unknown })?.text === "string",
  );
  return first?.text ?? "";
};

// The lines worth parsing: the rest (file snapshots, listings, big tool outputs) are skipped
// before JSON.parse, which is most of the time spent.
// A user line without a tool result is a prompt or text Claude Code added; one with a failed
// result counts for the turn's rules.
const claudeWanted = (line: string) =>
  line.includes('"type":"assistant"') ||
  line.includes('"type":"cost-state"') ||
  (line.includes('"type":"attachment"') && line.includes('"hook_')) ||
  (line.includes('"type":"user"') &&
    (!line.includes('"tool_result"') ||
      line.includes('"is_error":true') ||
      line.includes("<command-name>") ||
      line.includes("hook error")));

const bytes = (s: string) => Buffer.byteLength(s);
// Lines of another entrypoint (an SDK run) or a side chain are not an interactive turn.
const Interactive = z.looseObject({
  isSidechain: z.boolean().optional(),
  entrypoint: z.string().optional(),
});
const interactive = (json: unknown) => {
  const i = Interactive.safeParse(json);
  return i.success && !i.data.isSidechain && (!i.data.entrypoint || i.data.entrypoint === "cli");
};

export function claudeLines(
  lines: string[],
  file: { sessionId: string; agent: string },
  state: ClaudeState,
): Parsed {
  const out: Parsed = { usage: [], events: [], drop: [], checks: [] };
  // Where the line happened; a line without cwd or branch keeps the last ones seen.
  const at = (d: z.infer<typeof ClaudeLine>) => {
    if (d.cwd) state.cwd = d.cwd;
    if (d.gitBranch !== undefined) state.branch = d.gitBranch;
    return { ...file, cwd: state.cwd, branch: state.branch, at: d.timestamp };
  };
  // The turn's rules are read in the main file only: a subagent's turns are not the user's.
  const turns = !file.agent;
  const skills = state.skills ?? [];
  state.skills = skills;
  for (const line of lines) {
    if (!claudeWanted(line)) continue;
    const json = jsonOrNull(line);
    // One schema per line, picked by its type: zod is most of the cost of a backfill.
    const type = (json as { type?: unknown } | null)?.type;
    if (type === "assistant") {
      const a = AssistantLine.safeParse(json);
      if (!a.success) continue;
      claudeAssistant(a.data, at(a.data), out);
      const turn = state.turn;
      if (turns && turn && interactive(json)) {
        const m = a.data.message;
        const seen = new Set(turn.msg === m.id ? turn.seen : []);
        turnAssistant(turn, skills, m, seen);
        turn.msg = m.id;
        turn.seen = [...seen];
      }
    } else if (type === "user") {
      const u = UserLine.safeParse(json);
      if (!u.success) continue;
      const where = at(u.data);
      claudeUser(u.data, where, out);
      const body = skillBody(u.data);
      if (body) out.events.push({ ...where, ...body });
      if (!turns || !interactive(json)) continue;
      if (u.data.uuid && humanPrompt(json) !== null) {
        if (state.turn) out.events.push(turnEvent(file, state.turn));
        state.turn = {
          ...newTurn(skills),
          id: u.data.uuid,
          at: where.at,
          cwd: where.cwd,
          branch: where.branch,
          msg: "",
          seen: [],
        };
      } else if (state.turn) turnUser(state.turn, u.data.message.content);
    } else if (type === "cost-state") {
      // A subagent's file is part of its parent's session, whose own file holds the count.
      const c = file.agent ? null : CostState.safeParse(json);
      if (!c?.success) continue;
      out.checks.push({
        sessionId: file.sessionId,
        startTime: new Date(c.data.startTime).toISOString(),
        totalUsd: c.data.totalCostUSD,
        models: Object.fromEntries(
          Object.entries(c.data.modelUsage).map(([model, m]) => [clip(model), m.costUSD]),
        ),
      });
    } else if (type === "attachment") {
      const a = AttachmentLine.safeParse(json);
      if (!a.success) continue;
      const h = a.data.attachment;
      // The text a hook added to the prompt: its size, never the text.
      if (h.type === "hook_additional_context") {
        const text = Array.isArray(h.content) ? h.content.join("\n") : String(h.content ?? "");
        out.events.push({
          ...at(a.data),
          id: a.data.uuid,
          kind: "context",
          name: clip(h.hookName ?? "hook"),
          detail: "hook",
          ms: null,
          size: bytes(text),
        });
        continue;
      }
      const outcome = HOOK_OUTCOME[h.type];
      if (!outcome) continue;
      const script = SCRIPT.exec(h.command ?? "")?.[1] ?? SCRIPT.exec(h.stderr ?? "")?.[1];
      out.events.push({
        ...at(a.data),
        id: a.data.uuid,
        kind: "hook",
        name: clip(script ?? h.hookName ?? "hook"),
        detail: outcome,
        ms: h.durationMs === undefined ? null : Math.round(h.durationMs),
      });
    }
  }
  // The open turn is judged as it stands; the next read writes it again under the same id.
  if (state.turn) out.events.push(turnEvent(file, state.turn));
  return out;
}

// A turn as an event: its prompt's id and time, the rules it kept as its detail ('' when it was
// not judged: still running, cut short or on another model).
function turnEvent(file: { sessionId: string; agent: string }, t: OpenTurn) {
  const rules = judge(t);
  return {
    ...file,
    cwd: t.cwd,
    branch: t.branch,
    at: t.at,
    id: t.id,
    kind: "turn" as const,
    name: clip(t.model),
    detail: rules ? JSON.stringify(rules) : "",
    ms: null,
  };
}

// A skill's body as it joined the prompt: the skill's folder name and its size.
function skillBody(line: z.infer<typeof UserLine>) {
  if (!line.uuid || !(line as { isMeta?: unknown }).isMeta) return null;
  const c = line.message.content;
  const text = typeof c === "string" ? c : textOf(c);
  const name = SKILL_BODY.exec(text.slice(0, 600))?.[1];
  if (!name) return null;
  return {
    id: line.uuid,
    kind: "skill_text" as const,
    name: clip(name),
    detail: "",
    ms: null,
    size: bytes(typeof c === "string" ? c : allText(c)),
  };
}

const allText = (content: unknown[]) =>
  content
    .map((c) => (c as { text?: unknown })?.text)
    .filter((t): t is string => typeof t === "string")
    .join("\n");

type Where = Pick<Usage, "sessionId" | "agent" | "cwd" | "branch" | "at">;

function claudeTokens(u: z.infer<typeof ClaudeTokens>) {
  const write = u.cache_creation_input_tokens ?? 0;
  const write1h = Math.min(write, u.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  return {
    input: u.input_tokens,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite: write - write1h,
    cacheWrite1h: write1h,
    output: u.output_tokens,
  };
}

// A level is a short lowercase word; anything else is not one.
const EFFORT = /^[a-z]{1,12}$/;

function claudeAssistant(line: z.infer<typeof AssistantLine>, where: Where, out: Parsed): void {
  const m = line.message;
  const u = m.usage;
  // A message spans several lines with the same id and usage; the id keeps one row.
  if (u && m.model !== "<synthetic>") {
    const skill = clip(line.attributionSkill ?? "");
    // The turn's level; the advisor runs at its own, which the line does not say.
    const level = EFFORT.exec(line.effort ?? line.perTurnEffort ?? "")?.[0];
    const effort = level ? { effort: level } : {};
    const iterations = u.iterations ?? [];
    if (!iterations.some((i) => i.type === "advisor_message")) {
      out.usage.push({
        ...where,
        id: m.id,
        skill,
        model: clip(m.model),
        ...claudeTokens(u),
        ...effort,
      });
    } else {
      // One row per real call, so each keeps its own prompt size. The first call keeps the
      // message id, which replaces the summed row an older read wrote under it.
      let first = true;
      iterations.forEach((it, i) => {
        const advisor = it.type === "advisor_message";
        if (!advisor && it.type !== "message") return;
        const id = advisor ? `${m.id}:advisor:${i}` : first ? m.id : `${m.id}:${i}`;
        if (!advisor) first = false;
        const model = advisor ? (it.model ?? line.advisorModel ?? m.model) : m.model;
        out.usage.push({
          ...where,
          id,
          skill,
          model: clip(model),
          ...claudeTokens(it),
          ...(advisor ? { role: "advisor" as const } : effort),
        });
      });
    }
  }
  for (const raw of m.content) {
    const b = Block.safeParse(raw);
    if (!b.success || b.data.type !== "tool_use" || !b.data.id || !b.data.name) continue;
    const ev = { ...where, id: b.data.id, detail: "", ms: null };
    out.events.push({ ...ev, kind: "tool", name: clip(b.data.name) });
    const skill = b.data.name === "Skill" ? SkillInput.safeParse(b.data.input) : null;
    if (skill?.success) out.events.push({ ...ev, kind: "skill", name: clip(skill.data.skill) });
    if (b.data.name === "Agent" || b.data.name === "Task") {
      const a = AgentInput.safeParse(b.data.input);
      const input = a.success ? a.data : {};
      out.events.push({
        ...ev,
        kind: "subagent",
        name: clip(input.subagent_type ?? "general-purpose"),
        detail: clip(input.model ?? ""),
      });
    }
  }
}

function claudeUser(line: z.infer<typeof UserLine>, where: Where, out: Parsed): void {
  const content = line.message.content;
  const command = typeof content === "string" ? COMMAND.exec(content) : null;
  if (command?.[1] && line.uuid)
    out.events.push({
      ...where,
      id: line.uuid,
      kind: "command",
      name: command[1],
      detail: "",
      ms: null,
    });
  for (const raw of Array.isArray(content) ? content : []) {
    const r = ToolResult.safeParse(raw);
    if (!r.success || !r.data.is_error) continue;
    const block = HOOK_BLOCK.exec(textOf(r.data.content));
    if (!block?.[1]) continue;
    out.events.push({
      ...where,
      id: `${r.data.tool_use_id}:hook`,
      kind: "hook",
      name: block[2] ?? block[1],
      detail: "block",
      ms: null,
    });
  }
}

// The turn still open when a read ends: where and when its prompt was, and the blocks of the last
// message already counted.
const OpenTurn = Turn.extend({
  id: z.string(),
  at: z.string(),
  cwd: z.string(),
  branch: z.string(),
  msg: z.string(),
  seen: z.array(z.string()),
});
type OpenTurn = z.infer<typeof OpenTurn>;

// The state a reader keeps between reads of one file, saved with its offset. Older states lack
// the turn and the session's skills: they start empty.
export const ClaudeState = z.object({
  cwd: z.string(),
  branch: z.string(),
  turn: OpenTurn.optional().catch(undefined),
  skills: z.array(z.string()).optional().catch(undefined),
});
export type ClaudeState = z.infer<typeof ClaudeState>;
