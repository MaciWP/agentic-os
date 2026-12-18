import { join } from "node:path";
import { z } from "zod";
import { ASK_TOOLS } from "../../../shared/agent-asks.ts";
import {
  type Effort,
  envFor,
  HARNESS_CAPABILITIES,
  type Harness,
  isAgentHarness,
  LOCAL_MODEL,
  ModelSchema,
  PERMISSIONS,
  SUBAGENT_CAP,
} from "../../../shared/harness-capabilities.ts";
import { APP_ROOT, type HostConfig } from "../../config-host.ts";
import { LaunchError } from "../../launching.ts";
import { sandboxSupported } from "./sandbox.ts";

export {
  type Effort,
  EffortSchema,
  type Harness,
  HarnessSchema,
} from "../../../shared/harness-capabilities.ts";

// Kept here for the callers inside terminals; other features import ../../launching.ts.
export {
  LaunchError,
  type Location,
  listLocations,
  resolveLocation,
} from "../../launching.ts";

export const MAX_PROMPT_BYTES = 16 * 1024;

// The prompt is a single argv element, never shell text. It must not look like an option.
// Server-built prompts always start with a fixed header, so they never match a subcommand.
export function checkPrompt(prompt: string): string {
  if (prompt.startsWith("-")) throw new LaunchError("prompt must not start with '-'");
  if (prompt.includes("\0")) throw new LaunchError("prompt must not contain NUL");
  if (Buffer.byteLength(prompt) > MAX_PROMPT_BYTES) throw new LaunchError("prompt too long");
  return prompt;
}

type Agent = Exclude<Harness, "shell">;

// Codex and Grok draw inline, so their output lands in xterm's scrollback: the scrollbar shows
// and the wheel scrolls it. In the alternate screen they ask for no mouse reports, and xterm
// turns the wheel into arrow keys, which they read as prompt history. Claude stays fullscreen:
// it takes the wheel through mouse tracking.
const INLINE: Record<Agent, string[]> = {
  claude: [],
  codex: ["--no-alt-screen"],
  grok: ["--no-alt-screen"],
  agy: [],
  freehand: [],
};

const effortArgs: Record<Agent, (e: Effort) => string[]> = {
  claude: (e) => ["--effort", e],
  codex: (e) => ["-c", `model_reasoning_effort=${e}`],
  grok: (e) => ["--reasoning-effort", e],
  agy: (e) => ["--effort", e],
  freehand: (e) => ["--effort", e],
};
const modelArgs: Record<Agent, (m: string) => string[]> = {
  claude: (m) => ["--model", m],
  codex: (m) => ["-m", m],
  grok: (m) => ["-m", m],
  agy: (m) => ["--model", m],
  freehand: freehandModel,
};

// FreeHand starts on the provider in its settings (ChatGPT) and does not tell it from the model's
// name, so a Claude model needs the Messages API named; `claude` alone takes FreeHand's own
// Claude model (0.1.3), as model names change too often to hard-code.
// `resumed`: FreeHand keeps a resumed session's provider (its transcript is in that format) and
// says so on stderr; model and effort still apply.
function freehandModel(m: string, resumed = false): string[] {
  const anthropic = !resumed && (m === "claude" || m.startsWith("claude-"));
  return [
    ...(anthropic ? ["--provider", "anthropic"] : []),
    ...(m === "claude" ? [] : ["--model", m]),
  ];
}

// Whether `harness` can start with this model and effort; throws a LaunchError saying why not.
// The launch and a restart that changes them (terminals/routes.ts) share it, so a pick the
// relaunch would refuse is refused before anything stops. `unsandboxed`: the user's pick to run
// the local model outside the sandbox; `sandboxed` says whether srt runs on this system.
export function checkModelEffort(
  harness: Agent,
  model?: string,
  effort?: Effort,
  unsandboxed = false,
  sandboxed = sandboxSupported(),
): void {
  if (model !== undefined) {
    if (!ModelSchema.safeParse(model).success) throw new LaunchError("invalid model id");
    if (model === LOCAL_MODEL && harness !== "claude")
      throw new LaunchError("only Claude runs on the local model");
    if (model === LOCAL_MODEL && effort !== undefined)
      throw new LaunchError("the local model takes no effort level");
    // Inside the sandbox (sandbox.ts) unless the user picked otherwise; Windows has no srt.
    if (model === LOCAL_MODEL && !unsandboxed && !sandboxed)
      throw new LaunchError(
        "the sandbox does not run on this system: launch the local model without it",
      );
  }
  if (effort !== undefined && !HARNESS_CAPABILITIES[harness].interactive.includes(effort))
    throw new LaunchError(
      `${harness} takes effort ${HARNESS_CAPABILITIES[harness].interactive.join(", ")}`,
    );
}

// A harness's session id, as its CLI takes it back: a UUID, so never an option. FreeHand names
// a session by its local start time and six hex digits (`20261208-210045-a5b242`).
export const SessionIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const FreehandIdSchema = z.string().regex(/^\d{8}-\d{6}-[0-9a-f]{6}$/);
const sessionIdOf = (harness: Agent) =>
  harness === "freehand" ? FreehandIdSchema : SessionIdSchema;

// FreeHand's subcommands: a prompt that is one of them would run it instead (`logout` signs out).
const FREEHAND_COMMANDS = new Set([
  "login",
  "logout",
  "status",
  "models",
  "sessions",
  "trace",
  "skills",
  "mcp",
  "web",
  "stats",
  "doctor",
  "gc",
  "update",
  "check",
]);

// `resume` reopens that session; it takes no prompt. `pick` (Codex only) opens Codex's own
// list of this folder's sessions, for a lost terminal whose session id was never found.
// `plan` (Claude only) starts in plan mode with bypass one approval away, instead of in it.
// `codeMode` (Claude only): the session runs in Code Mode (CODE_MODE_ENV) with
// `terminals.codeModeOff` turned off. `cwd`: the folder it starts in, which agy is told to trust.
export type LaunchOptions = {
  cwd?: string;
  prompt?: string;
  model?: string;
  effort?: Effort;
  resume?: string;
  pick?: boolean;
  plan?: boolean;
  codeMode?: boolean;
  // The local model outside the sandbox, as the user picked: it runs where srt does not.
  unsandboxed?: boolean;
};

// Fixed server map from harness id to argv. Callers only ever pick an id, a model id and an
// effort level; every flag is built here.
export function argvFor(harness: Harness, config: HostConfig, opts: LaunchOptions = {}): string[] {
  const { shell, bins } = config.terminals;
  const { prompt, model, effort, resume, pick, plan, codeMode, cwd, unsandboxed } = opts;
  if (codeMode && harness !== "claude") throw new LaunchError("only Claude runs in Code Mode");
  if (harness === "shell") {
    if (
      prompt !== undefined ||
      model !== undefined ||
      effort !== undefined ||
      resume !== undefined ||
      pick ||
      plan
    )
      throw new LaunchError("a shell takes no prompt, model, effort, session or plan mode");
    // pwsh has no login flag; -l is zsh/bash only.
    return process.platform === "win32" ? [shell, "-NoLogo"] : [shell, "-l"];
  }
  if (resume !== undefined) {
    if (!sessionIdOf(harness).safeParse(resume).success)
      throw new LaunchError("invalid session id");
    if (prompt !== undefined) throw new LaunchError("a resumed session takes no prompt");
  }
  if (plan && (harness !== "claude" || resume !== undefined))
    throw new LaunchError("only a new Claude session starts in plan mode");
  if (pick) {
    if (harness !== "codex" && harness !== "freehand")
      throw new LaunchError(`${harness} has no session picker here`);
    if (resume !== undefined || prompt !== undefined)
      throw new LaunchError("a session picker takes no session or prompt");
  }
  // Resumes use the same permissions. Codex reopens a session with its own subcommand, and
  // without an id that subcommand lists the folder's sessions.
  const codexResume = harness === "codex" && (resume !== undefined || pick === true);
  const bin = bins[harness];
  if (bin === undefined)
    throw new LaunchError(`${harness} is not configured: set terminals.bins.${harness}`);
  const argv = [
    bin,
    ...(codexResume ? ["resume", ...(resume !== undefined ? [resume] : [])] : []),
    ...(PERMISSIONS[harness][plan ? "plan" : "bypass"] ?? []),
    ...INLINE[harness],
  ];
  // agy documents `--conversation`; its `--resume` is an alias.
  if (resume !== undefined && harness !== "codex")
    argv.push(harness === "agy" ? "--conversation" : "--resume", resume);
  checkModelEffort(harness, model, effort, unsandboxed);
  if (model !== undefined)
    argv.push(
      ...(harness === "freehand"
        ? freehandModel(model, resume !== undefined)
        : modelArgs[harness](model)),
    );
  if (effort !== undefined) argv.push(...effortArgs[harness](effort));
  if (harness === "claude") argv.push(...claudeSettings(config, codeMode === true));
  if (harness === "agy") argv.push(...agySettings(cwd));
  // FreeHand's `--resume` with no id lists the folder's sessions (Esc starts a new one). Last,
  // as its value is optional.
  if (harness === "freehand" && pick) argv.push("--resume");
  // agy reads a prompt only after -i; a bare argument is an error.
  if (prompt !== undefined) {
    if (harness === "freehand" && FREEHAND_COMMANDS.has(prompt.trim()))
      throw new LaunchError("prompt must not be a FreeHand command");
    argv.push(...(harness === "agy" ? ["-i"] : []), checkPrompt(prompt));
  }
  return argv;
}

// The ask hook (scripts/ask-hook.ts, server/features/agents/asks.ts): it brings an agent's
// questions, plan approval and the permission to run any other tool to the page, and is the only
// hook a launch adds (ADR 0002). Claude runs it through its shell with the terminal's PATH, where
// `bin/aos` finds bun as the agents' own `aos` calls do (never bun's versioned path, which an
// upgrade removes). The path goes single-quoted; one with a quote of its own gets no hook. A
// consultation never has it: its argv is built in coordination/adapters.ts.
// ponytail: none on Windows (its hook shell untested); upgrade when a worker's agent asks.
export function askHookCommand(): string | null {
  const aos = join(APP_ROOT, "bin", "aos");
  if (process.platform === "win32" || aos.includes("'")) return null;
  return `'${aos}' ask-hook`;
}

// agy's `--settings` for this session only, never saved. It draws inline (see INLINE), and it
// trusts the start folder: otherwise a new folder stops at its trust question even with the
// bypass flag, and the kickoff prompt waits behind it.
export function agySettings(cwd?: string): string[] {
  const settings = { altScreenMode: "never", ...(cwd && { trustedWorkspaces: [cwd] }) };
  return ["--settings", JSON.stringify(settings)];
}

// Claude kills a hook at its timeout. The ask waits for the user as long as Claude lets it (an
// hour); the PostToolUse report is one quick call. PermissionRequest runs only when Claude is
// about to ask, so it takes every tool; PostToolUse runs on every call, so it stays on the two
// tools that need it (a question and a plan).
const ASK_HOOK_S = 3600;
const DONE_HOOK_S = 30;

// Claude's one `--settings` for a launch, merged with the user's own: the ask hook, and in Code
// Mode `terminals.codeModeOff` turned off for this session only.
export function claudeSettings(config: HostConfig, codeMode: boolean): string[] {
  const command = askHookCommand();
  const on = (timeout: number, matcher = ASK_TOOLS.join("|")) => [
    { matcher, hooks: [{ type: "command", command, timeout }] },
  ];
  const off = codeMode ? config.terminals.codeModeOff : [];
  const settings = {
    ...(command && {
      hooks: {
        PermissionRequest: on(ASK_HOOK_S, "*"),
        PostToolUse: on(DONE_HOOK_S),
        PostToolUseFailure: on(DONE_HOOK_S),
      },
    }),
    ...(off.length > 0 && { enabledPlugins: Object.fromEntries(off.map((p) => [p, false])) }),
  };
  return Object.keys(settings).length > 0 ? ["--settings", JSON.stringify(settings)] : [];
}

// The variables a terminal gets on top of the login environment. An agent another agent launched
// is its worker: AOS_PARENT_ID names the parent, and PONEGLYPH_CRITIC_GATE=0 turns off the
// Poneglyph critic gate, since the orchestrator owns the review of its workers' output, and
// PONEGLYPH_SUBAGENT_CAP caps the subagents it starts per turn (its Agent hook).
// FORCE_HYPERLINK: the web terminal opens OSC 8 links, but Claude Code guesses by TERM_PROGRAM and
// only emits them when told. Claude only: every child inherits it and supports-hyperlinks checks it
// before isTTY, so a piped Node CLI would write raw OSC 8 into files; Codex, Grok and the shell get
// their bare URLs from the web-links addon. Claude's own Bash children still inherit it. Never in
// loginEnv: consultations share it.
export const terminalEnv = (
  harness: Harness,
  config: HostConfig,
  model?: string,
  parent?: string,
): Record<string, string> => ({
  ...(harness === "claude" ? { FORCE_HYPERLINK: "1" } : {}),
  ...envFor(harness),
  ...(harness === "claude" && model === LOCAL_MODEL ? localModelEnv(config) : {}),
  ...(parent && isAgentHarness(harness)
    ? {
        AOS_PARENT_ID: parent,
        PONEGLYPH_CRITIC_GATE: "0",
        PONEGLYPH_SUBAGENT_CAP: String(SUBAGENT_CAP),
      }
    : {}),
});

// The variable a Claude terminal in Code Mode adds to its launch, beside `codeMode` in argvFor.
export const CODE_MODE_ENV = { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1" };

// A Claude terminal on the local model: Claude Code runs here, beside the files, and only the
// model runs on the GPU machine, through this server (its own engine, or the hub's relay to the
// worker that has one, server/features/ai). The Origin header passes local-guard the way `aos`
// does. The placeholder token keeps Claude from sending the user's Anthropic login there; a
// token, not ANTHROPIC_API_KEY, which the interactive TUI stops to ask the user to approve.
export function localModelEnv(config: HostConfig): Record<string, string> {
  const own = `http://127.0.0.1:${config.port}`;
  const { engine, machine } = config.ai ?? {};
  const base = engine ? `${own}/api/ai` : machine ? `${own}/api/machines/${machine}/ai` : null;
  if (!base)
    throw new LaunchError("no local model here: config.json needs ai.engine or ai.machine");
  return {
    ANTHROPIC_BASE_URL: base,
    ANTHROPIC_AUTH_TOKEN: "local",
    ANTHROPIC_DEFAULT_OPUS_MODEL: LOCAL_MODEL,
    ANTHROPIC_DEFAULT_SONNET_MODEL: LOCAL_MODEL,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: LOCAL_MODEL,
    ANTHROPIC_CUSTOM_HEADERS: `Origin: ${own}`,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    // A queued request waits for the engine's one slot; the hub's relay waits as long.
    API_TIMEOUT_MS: "600000",
  };
}
