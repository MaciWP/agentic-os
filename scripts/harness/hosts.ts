// Project-agnostic host protocol adapters and deterministic native config generators.
// Keeps zero node:fs or subprocess imports so the hook hot path (guard.ts) stays near ~10ms.
import { type HarnessPolicy, judgeShellCommand } from "./policy.ts";

export const HOST_IDS = ["claude", "codex", "agy"] as const;
export type HostId = (typeof HOST_IDS)[number];

type JsonObject = Record<string, unknown>;

const CODEX_SHELL_TOOLS = new Set(["Bash", "exec_command", "shell", "shell_command"]);

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : null;
}

function extractCommand(host: HostId, payload: JsonObject): string | null {
  if (host === "agy") {
    const call = asObject(payload.toolCall);
    if (call?.name !== "run_command") return null;
    const args = asObject(call.args);
    return typeof args?.CommandLine === "string" ? args.CommandLine : null;
  }
  const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
  if (host === "claude" && toolName !== "Bash") return null;
  if (host === "codex" && !CODEX_SHELL_TOOLS.has(toolName)) return null;
  const input = asObject(payload.tool_input);
  if (!input) return null;
  if (typeof input.command === "string") return input.command;
  if (host === "codex" && typeof input.cmd === "string") return input.cmd;
  return null;
}

function formatDeny(host: HostId, reason: string): JsonObject {
  if (host === "agy") {
    // Antigravity parses PreToolUse output with strict protojson (no unknown keys, exit 0).
    return { decision: "deny", reason };
  }
  // Claude Code and Codex share the same PreToolUse hookSpecificOutput contract.
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}

export function evaluateGuard(
  policy: HarnessPolicy,
  host: HostId,
  payload: unknown,
): JsonObject | null {
  const obj = asObject(payload);
  if (!obj) return null;
  const command = extractCommand(host, obj);
  if (!command) return null;
  const hit = judgeShellCommand(command, policy.shellGuards);
  return hit ? formatDeny(host, hit.reason) : null;
}

function prettyJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

// Deterministic project config files generated from one policy.
// Never writes personal model/effort/compaction overrides or local permission allowlists.
export function renderHostConfigs(policy: HarnessPolicy): Record<string, string> {
  const guard = policy.guardRelPath;

  const claudeSettings = {
    $schema: "https://json.schemastore.org/claude-code-settings.json",
    respectGitignore: true,
    hooks: {
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [
            {
              type: "command",
              command: `bun "$CLAUDE_PROJECT_DIR/${guard}" --host claude`,
              timeout: 5,
            },
          ],
        },
      ],
    },
  };

  const codexHooks = {
    description: policy.description,
    hooks: {
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [
            {
              type: "command",
              command: `bun "$(git rev-parse --show-toplevel)/${guard}" --host codex`,
              commandWindows: `bun ${guard} --host codex`,
              timeout: 5,
              statusMessage: `Checking ${policy.projectId} one-server guard`,
            },
          ],
        },
      ],
    },
  };

  const codexConfig = [
    'project_doc_fallback_filenames = ["CLAUDE.md"]',
    "",
    "[features]",
    "hooks = true",
    "",
  ].join("\n");

  // Antigravity runs hook commands with cwd = directory containing hooks.json (.agents/).
  const agyHooks = {
    [policy.agyHookGroup]: {
      PreToolUse: [
        {
          matcher: "run_command",
          hooks: [
            {
              type: "command",
              command: `bun ../${guard} --host agy`,
              timeout: 5,
            },
          ],
        },
      ],
    },
  };

  return {
    ".claude/settings.json": prettyJson(claudeSettings),
    ".codex/hooks.json": prettyJson(codexHooks),
    ".codex/config.toml": codexConfig,
    ".agents/hooks.json": prettyJson(agyHooks),
  };
}
