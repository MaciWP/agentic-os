import { z } from "zod";
// The coding agents a terminal can run; `agy` is Google's Antigravity CLI and `freehand`
// Microsoft's FreeHand.
export const AGENT_HARNESSES = ["claude", "codex", "grok", "agy", "freehand"] as const;
export type AgentKind = (typeof AGENT_HARNESSES)[number];
export const HarnessSchema = z.enum(["shell", ...AGENT_HARNESSES]);
export type Harness = z.infer<typeof HarnessSchema>;
// The agents whose working or waiting state is never read: their CLI keeps none we can read.
const STATELESS: ReadonlySet<AgentKind> = new Set(["grok", "agy", "freehand"]);
// Whether a terminal's kind is one of the coding agents.
export const isAgentHarness = (kind: string): kind is AgentKind =>
  (AGENT_HARNESSES as readonly string[]).includes(kind);
export const isStateless = (kind: string) => isAgentHarness(kind) && STATELESS.has(kind);
export const EffortSchema = z.enum(["minimal", "low", "medium", "high", "xhigh", "max"]);
export type Effort = z.infer<typeof EffortSchema>;
// Consultations advertise only the restricted adapter's verified capabilities.
// Interactive sessions retain the user's existing bypass policy.
export const HARNESS_CAPABILITIES: Record<
  Exclude<Harness, "shell">,
  { interactive: readonly Effort[]; consultation: readonly Effort[] }
> = {
  claude: {
    interactive: ["low", "medium", "high", "xhigh", "max"],
    consultation: ["low", "medium", "high", "max"],
  },
  codex: {
    interactive: ["minimal", "low", "medium", "high", "xhigh"],
    consultation: ["minimal", "low", "medium", "high", "xhigh"],
  },
  grok: { interactive: ["low", "medium", "high"], consultation: [] },
  // agy 1.5.26 takes a base model with `--effort` and refuses a level its model lacks; its
  // default (Gemini 4 Neon) takes low to xhigh.
  agy: { interactive: ["low", "medium", "high", "xhigh"], consultation: [] },
  // freehand 0.1.3 takes none to max (`none` is not offered here) and fits a level its model
  // lacks to the nearest one.
  freehand: { interactive: ["low", "medium", "high", "xhigh", "max"], consultation: [] },
};

type Agent = Exclude<Harness, "shell">;

// A model id is one argv element: no leading '-', no '=' (Codex reads `-c key=value`).
export const ModelSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/);

// The model id that sends a Claude terminal to the local model on the GPU machine instead of
// Anthropic (server/features/ai). The engine serves under this same name.
export const LOCAL_MODEL = "local";
// The Claude models a person picks by name, as the aliases its CLI takes (`--model opus`), best
// first. The launch presets and the reader's model menu both read this list.
export const CLAUDE_MODELS = ["fable", "opus", "sonnet", "haiku"] as const;
export type ClaudeModel = (typeof CLAUDE_MODELS)[number];

// Claude moves 3 lines per wheel report in xterm.js; this sets 1, and the web terminal sends one
// report per row of travel (web/features/terminals/wheel.ts), so the text follows the finger
// instead of jumping. It goes in after cleanEnv, which strips CLAUDE_CODE_* from the login
// environment.
const AGENT_ENV: Record<Agent, Record<string, string>> = {
  claude: { CLAUDE_CODE_SCROLL_SPEED: "1" },
  codex: {},
  grok: {},
  agy: {},
  freehand: {},
};

// The variables a harness gets on top of the login environment.
export const envFor = (harness: Harness): Record<string, string> =>
  harness === "shell" ? {} : AGENT_ENV[harness];

// What a run may do, by harness and mode: the one place permission flags are decided.
// `bypass`: a terminal the local user opted into the CLI's bypass mode, resumes included
// (native managed restrictions and hooks may still apply; cwd is not a security boundary).
// `plan`: a new Claude session in plan mode, bypass one approval away.
// `consult`: a read-only consultation, no MCP, no user settings, no web. null: not offered.
export type PermissionMode = "bypass" | "plan" | "consult";
export const PERMISSIONS: Record<Agent, Record<PermissionMode, readonly string[] | null>> = {
  claude: {
    bypass: ["--dangerously-skip-permissions"],
    plan: ["--allow-dangerously-skip-permissions", "--permission-mode", "plan"],
    consult: [
      "--restricted",
      "--permission-mode",
      "dontAsk",
      "--tools",
      "Read,Glob,Grep",
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
      "--setting-sources",
      "",
      "--disable-slash-commands",
    ],
  },
  codex: {
    bypass: ["--dangerously-bypass-approvals-and-sandbox"],
    plan: null,
    consult: [
      "--sandbox",
      "read-only",
      "--ignore-user-config",
      "--ignore-rules",
      "--ephemeral",
      "--skip-git-repo-check",
      "-c",
      "features.multi_agent=false",
      "-c",
      'web_search="disabled"',
    ],
  },
  grok: { bypass: ["--always-approve", "--no-plan"], plan: null, consult: null },
  // No consultation: agy loads ~/.gemini/config/mcp_config.json and hooks.json, and no flag
  // keeps them out (probed with lsof on 1.5.26).
  agy: { bypass: ["--dangerously-skip-permissions"], plan: null, consult: null },
  // FreeHand never asks before it runs a command and has no sandbox, so there is no flag to
  // pass and no read-only mode to offer (0.1.3).
  freehand: { bypass: [], plan: null, consult: null },
};

// The ticket kickoff's modes: "Start ticket" plans first, "Review ticket" works at once.
export const KICKOFF_PERMISSION = { start: "plan", review: "bypass" } as const satisfies Record<
  string,
  PermissionMode
>;

// The subagents a worker (an agent with a parent) may start per turn: set as
// PONEGLYPH_SUBAGENT_CAP in its environment, which Poneglyph's Agent hook enforces, and told to a
// crew's lead so it plans around it.
export const SUBAGENT_CAP = 3;
