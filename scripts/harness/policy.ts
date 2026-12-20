// Project-specific declarative harness policy.
// To adopt this multi-harness setup in another repo, keep hosts.ts, guard.ts, skills.ts and cli.ts
// untouched and adapt only this file (plus AGENTS.md).

export type ShellGuardRule = {
  readonly id: string;
  readonly match: (tokens: readonly string[]) => boolean;
  readonly reason: string;
};

export type HarnessPolicy = {
  readonly projectId: string;
  readonly description: string;
  readonly agyHookGroup: string;
  readonly guardRelPath: string;
  readonly instructions: {
    readonly canonical: string;
    readonly claudeStub: string;
    readonly maxBytes: number;
  };
  readonly skills: {
    readonly canonicalDir: string;
    readonly linkDirs: readonly string[];
    readonly lockfile: string;
  };
  readonly shellGuards: readonly ShellGuardRule[];
};

const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPERS = new Set(["env", "exec", "nohup", "command", "time"]);

function baseName(token: string): string {
  const normalized = token.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function normalizeScriptPath(token: string): string {
  return token.replaceAll("\\", "/").replace(/^\.\//, "");
}

// Splits a shell command into top-level command segments on &&, ||, ;, |, newlines and subshells,
// ignoring delimiters inside single quotes, double quotes, backslash escapes and # comments.
function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;

  const flush = () => {
    const trimmed = cur.trim();
    if (trimmed) segments.push(trimmed);
    cur = "";
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i] ?? "";
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      cur += ch;
      continue;
    }
    if (ch === "\\") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "#" && (cur.length === 0 || /\s$/.test(cur))) {
      while (i < command.length && command[i] !== "\n") i++;
      flush();
      continue;
    }
    if (ch === "\n" || ch === ";" || ch === "(" || ch === ")") {
      flush();
      continue;
    }
    if (ch === "|" || ch === "&") {
      const next = command[i + 1];
      if (next === ch) i++;
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return segments;
}

// Tokenizes a single shell segment, stripping quotes and leading env assignments / wrappers.
function extractCommandTokens(segment: string): string[] {
  const raw: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;

  const push = () => {
    if (cur.length > 0) {
      raw.push(cur);
      cur = "";
    }
  };

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i] ?? "";
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      push();
      continue;
    }
    cur += ch;
  }
  push();

  let start = 0;
  while (start < raw.length) {
    const tok = raw[start] ?? "";
    if (ENV_ASSIGN.test(tok)) {
      start++;
      continue;
    }
    const base = baseName(tok);
    if (WRAPPERS.has(base)) {
      start++;
      // Skip short flags passed to env/command/time (e.g. `env -i FOO=1 bun ...`).
      while (start < raw.length && (raw[start] ?? "").startsWith("-")) start++;
      continue;
    }
    break;
  }
  return raw.slice(start);
}

function unwrapRunner(tokens: readonly string[]): readonly string[] {
  const bin = baseName(tokens[0] ?? "");
  if (bin === "bunx" || bin === "npx") {
    let idx = 1;
    while (idx < tokens.length && (tokens[idx] ?? "").startsWith("-")) idx++;
    return tokens.slice(idx);
  }
  if (bin === "bun" && tokens[1] === "x") {
    let idx = 2;
    while (idx < tokens.length && (tokens[idx] ?? "").startsWith("-")) idx++;
    return tokens.slice(idx);
  }
  return tokens;
}

function isViteBuildToCustomOutDir(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    let outDir: string | null = null;
    if (arg === "--outDir" || arg === "-o") outDir = args[i + 1] ?? null;
    else if (arg.startsWith("--outDir=")) outDir = arg.slice("--outDir=".length);
    if (outDir !== null) {
      const cleaned = outDir.replaceAll("\\", "/").replace(/\/+$/, "");
      return cleaned.length > 0 && baseName(cleaned) !== "dist";
    }
  }
  return false;
}

// Bun's own commands: `bun build` bundles, it never runs the package's `build` script.
const BUN_COMMANDS = new Set([
  "build",
  "test",
  "install",
  "add",
  "remove",
  "x",
  "init",
  "create",
  "link",
  "pm",
  "upgrade",
  "outdated",
  "update",
  "publish",
  "patch",
  "exec",
  "repl",
]);
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn"]);
const SERVER_FILES = ["scripts/dev.ts", "scripts/supervise.ts", "server/index.ts"];

// The package script or file a command runs: `bun [flags] [run] [flags] X` and
// `npm|pnpm|yarn [run] X`. Null when it runs neither (a Bun command, another program).
function runTarget(tokens: readonly string[]): string | null {
  const bin = baseName(tokens[0] ?? "");
  const skipFlags = (from: number) => {
    let i = from;
    while (i < tokens.length && (tokens[i] ?? "").startsWith("-")) i++;
    return i;
  };
  if (bin === "bun") {
    let i = skipFlags(1);
    const ran = tokens[i] === "run";
    if (ran) i = skipFlags(i + 1);
    const target = tokens[i] ?? "";
    return target && (ran || !BUN_COMMANDS.has(target)) ? target : null;
  }
  if (PACKAGE_RUNNERS.has(bin)) {
    const i = tokens[1] === "run" || tokens[1] === "run-script" ? 2 : 1;
    const target = tokens[i] ?? "";
    return target && !target.startsWith("-") ? target : null;
  }
  return null;
}

// A file named by its path from the repo root, relative (`./server/index.ts`) or absolute.
const isFile = (target: string, file: string) => {
  const path = normalizeScriptPath(target);
  return path === file || path.endsWith(`/${file}`);
};

function isDirectDistBuild(tokens: readonly string[]): boolean {
  if (runTarget(tokens) === "build") return true;
  const inner = unwrapRunner(tokens);
  if (baseName(inner[0] ?? "") === "vite" && inner[1] === "build") {
    return !isViteBuildToCustomOutDir(inner.slice(2));
  }
  return false;
}

function isLiveServerOrVite(tokens: readonly string[]): boolean {
  const target = runTarget(tokens);
  if (target === "dev" || target === "start") return true;
  if (target && SERVER_FILES.some((f) => isFile(target, f))) return true;
  const inner = unwrapRunner(tokens);
  if (baseName(inner[0] ?? "") === "vite") {
    const sub = inner[1] ?? "";
    if (sub === "build") return false; // Handled by no-direct-dist-build.
    if (sub === "--version" || sub === "-v" || sub === "--help" || sub === "-h") return false;
    return true;
  }
  return false;
}

function isLiveE2e(tokens: readonly string[]): boolean {
  if (runTarget(tokens) === "e2e") return true;
  const inner = unwrapRunner(tokens);
  return baseName(inner[0] ?? "") === "playwright" && inner[1] === "test";
}

const SHELLS = new Set(["sh", "bash", "zsh"]);

// Not covered: a path relative to a `cd` earlier in the chain (`cd server && bun index.ts`) and a
// command built at run time (backticks, `$(...)`, a variable). The guard stops slips, not intent.
export function judgeShellCommand(
  command: string,
  rules: readonly ShellGuardRule[] = POLICY.shellGuards,
): { ruleId: string; reason: string } | null {
  for (const segment of splitShellSegments(command)) {
    const tokens = extractCommandTokens(segment);
    if (tokens.length === 0) continue;
    // `sh -c '…'`: the quoted command is judged as one of its own.
    const c = SHELLS.has(baseName(tokens[0] ?? ""))
      ? tokens.findIndex((t) => /^-[a-z]*c[a-z]*$/.test(t))
      : -1;
    const inner = c > 0 ? tokens[c + 1] : undefined;
    if (inner !== undefined) {
      const hit = judgeShellCommand(inner, rules);
      if (hit) return hit;
    }
    for (const rule of rules) {
      if (rule.match(tokens)) return { ruleId: rule.id, reason: rule.reason };
    }
  }
  return null;
}

export const POLICY: HarnessPolicy = {
  projectId: "agentic-os",
  description: "Agentic OS workspace guards for the shared local server (:4317).",
  agyHookGroup: "agentic-os-one-server-guard",
  guardRelPath: "scripts/harness/guard.ts",
  instructions: {
    canonical: "AGENTS.md",
    claudeStub: "CLAUDE.md",
    maxBytes: 24_000,
  },
  skills: {
    canonicalDir: ".agents/skills",
    linkDirs: [".claude/skills"],
    lockfile: "skills-lock.json",
  },
  shellGuards: [
    {
      id: "no-live-server",
      match: isLiveServerOrVite,
      reason:
        "[one-server-guard] Never start Agentic OS (:4317) or Vite from an agent session. Run `bun run refresh` to update the running server's UI.",
    },
    {
      id: "no-direct-dist-build",
      match: isDirectDistBuild,
      reason:
        "[one-server-guard] Never build directly into `dist/` while the live server serves it. Run `bun run refresh` instead.",
    },
    {
      id: "no-live-e2e",
      match: isLiveE2e,
      reason:
        "[one-server-guard] Never run Playwright against the live server (:4317). Use `bun run e2e:isolated <files> --project main`.",
    },
  ],
};
