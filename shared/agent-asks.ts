import { z } from "zod";

// What a Claude agent asks the user through its PermissionRequest hook (`aos ask-hook`,
// server/features/agents/asks.ts), and how the page answers it. Claude's own dialog shows at
// the same time and stays the fallback: whichever answers first wins, and Claude ignores the
// later one.

// The tools that ask the user something of their own, a question or a plan; any other tool's
// PermissionRequest is a permission to run it.
export const ASK_TOOLS = ["AskUserQuestion", "ExitPlanMode"] as const;
export const AskTool = z.enum(ASK_TOOLS);

const SessionId = z.string().min(1).max(200);
// A subagent's ask names it; the main session's has none.
const AgentKey = z.string().max(200).default("");

export const AskOption = z.object({
  label: z.string().min(1).max(500),
  description: z.string().max(2000).default(""),
});
export const AskQuestion = z.object({
  question: z.string().min(1).max(4000),
  header: z.string().max(200).default(""),
  multiSelect: z.boolean().default(false),
  options: z.array(AskOption).min(1).max(12),
});
export type AskQuestion = z.infer<typeof AskQuestion>;
// AskUserQuestion's input: 1 to 4 questions, each text once (the answers are keyed by it).
export const QuestionsInput = z.looseObject({
  questions: z
    .array(AskQuestion)
    .min(1)
    .max(4)
    .refine((qs) => new Set(qs.map((q) => q.question)).size === qs.length, "repeated question"),
});
// ExitPlanMode's input: the plan as Markdown.
export const PlanInput = z.looseObject({ plan: z.string().max(500_000) });

// What `aos ask-hook` reads on stdin: Claude's hook payload, only the fields used.
export const HookPayload = z.looseObject({
  hook_event_name: z.string(),
  session_id: SessionId,
  tool_name: z.string(),
  tool_input: z.record(z.string(), z.unknown()).optional(),
  agent_id: z.string().max(200).optional(),
  agent_type: z.string().max(200).optional(),
});

// The hook opening a wait (held until the page answers, or the ask ends), and closing one.
export const AskOpenBody = z.object({
  sessionId: SessionId,
  agentId: AgentKey,
  // The subagent's kind, for the card of its permission.
  agentType: z.string().max(200).default(""),
  tool: z.string().min(1).max(200),
  input: z.record(z.string(), z.unknown()),
  // Sent again after the server went away: the ask may have been answered meanwhile.
  retry: z.boolean().default(false),
  // One per hook run, the same on each retry; a permission's only. Empty: none given.
  askId: z.string().max(200).default(""),
});
export const AskDoneBody = z.object({ sessionId: SessionId, agentId: AgentKey, tool: AskTool });

// The modes the plan dialog itself offers: bypass (option 1) and manual (option 2). Never
// more: an agent's permissions come from PERMISSIONS (shared/harness-capabilities.ts).
export const PlanMode = z.enum(["bypassPermissions", "default"]);

// What the server hands the hook, which prints it as Claude's decision; null: no decision, so
// Claude keeps its own dialog.
export const AskDecision = z
  .discriminatedUnion("behavior", [
    z.object({
      behavior: z.literal("allow"),
      // A question's answers or the plan's own input. A permission carries none: Claude runs
      // what it asked for, and an input sent back is checked against the ask rules again, which
      // leaves its dialog open.
      updatedInput: z.record(z.string(), z.unknown()).optional(),
      updatedPermissions: z
        .array(
          z.object({
            type: z.literal("setMode"),
            mode: PlanMode,
            destination: z.literal("session"),
          }),
        )
        .max(1)
        .optional(),
    }),
    z.object({
      behavior: z.literal("deny"),
      message: z.string().min(1).max(8000),
      // Stops the agent that asked, as "No" in Claude's dialog does.
      interrupt: z.boolean().optional(),
    }),
  ])
  .nullable();
export type AskDecision = z.infer<typeof AskDecision>;
export const AskOpenResult = z.object({ decision: AskDecision });

// The page's answer to a question or a plan: one label (or several, or the user's own text)
// per question, keyed by the question's text; or the plan approved in a mode, or sent back with
// what to change.
const AskAnswerOf = z.union([
  z.object({ answers: z.record(z.string().min(1).max(4000), z.string().min(1).max(8000)) }),
  z.object({ approve: z.enum(["bypass", "manual"]) }),
  z.object({ approve: z.literal(false), message: z.string().trim().min(1).max(8000) }),
]);
export type AskAnswer = z.infer<typeof AskAnswerOf>;
// And to a permission: given or refused, nothing else. The page never changes what runs.
const PermitAnswerOf = z.object({ permit: z.boolean() });
export type PermitAnswer = z.infer<typeof PermitAnswerOf>;
export const AskAnswerBody = z.union([PermitAnswerOf, AskAnswerOf]);

// What a terminal's agent shows the page it asks (TerminalInfo.agent.ask). `key`: the ask's
// content hashed, so the Canvas answers agents together only when theirs match. A decision is
// a turn that ended on a question in prose: it is answered by writing to the agent.
export type AgentAskData =
  | { kind: "question"; id: string; key: string; questions: AskQuestion[] }
  | { kind: "plan"; id: string; key: string; plan: string }
  | { kind: "decision" };

// A permission to run a tool, as the page shows it (TerminalInfo.agent.permits): what the hook
// received, never read from the screen. `lead`: what it is for; `code`: the command, or the
// tool's input as JSON, whole unless `clipped` (then it cannot be approved from the page).
// `sub`: the kind of subagent that asks, null for the terminal's own agent. `id` is the wait's,
// new each time the hook sends it again after the server went away; `askId` is the hook run's,
// the same across those, so the page knows the ask it showed before (empty: none given).
export const PERMIT_MAX = 8000;
export type AgentPermit = {
  id: string;
  tool: string;
  lead: string;
  code: string;
  clipped: boolean;
  sub: string | null;
  askId: string;
};

// "Other" with the user's own text, and the labels picked in a multi-select, as Claude takes
// them: one string per question, labels joined by ", ".
export const joinLabels = (labels: string[]) => labels.join(", ");
