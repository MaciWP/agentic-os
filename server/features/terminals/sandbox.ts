// A Claude terminal on the local model runs inside Anthropic's sandbox runtime (srt), never bare
// (ADR 0002, "Local model sandbox"). The model is uncensored and runs with permission bypass, so
// the boundary is the OS one, not prompts:
// - writes: the launch folder, its git data (never .git/hooks or .git/config) and the session's
//   own Claude folder; reads: the same, Poneglyph's configuration and the toolchains, nothing
//   else under home (no other repo, no ~/.ssh, no keychain, so no push credentials);
// - network: every connection goes through sandbox-proxy.ts: the public web is open, this
//   machine is not, apart from the AI relay and the ask hook's two routes.
// Its Claude folder (CLAUDE_CONFIG_DIR) links Poneglyph's configuration read-only and keeps its
// own logs, snapshots and settings state, so nothing it writes is read later by a session
// outside the sandbox. Only its transcripts go to ~/.claude/projects, which the app reads, and
// never that folder's memory.
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Subprocess } from "bun";
import { APP_ROOT } from "../../config-host.ts";
import { LaunchError } from "../../launching.ts";
import { log } from "../../log.ts";
import { run } from "../../run.ts";
import type { HubRules } from "./sandbox-net.ts";

export const SRT_BIN = join(APP_ROOT, "node_modules", ".bin", "srt");
const PROXY_SCRIPT = join(import.meta.dir, "sandbox-proxy.ts");

// srt runs on macOS and Linux; its Windows build is an alpha that needs an admin install.
export const sandboxSupported = (platform: string = process.platform) =>
  platform === "darwin" || platform === "linux";

// The ~/.claude entries a sandboxed session reads through links; it writes everything else in
// its own folder.
const LINKED = [
  "CLAUDE.md",
  "settings.json",
  "commands",
  "hooks",
  "skills",
  "agents",
  "output-styles",
  "scripts",
  "plugins",
  "memory-global",
  "loop.md",
  "keybindings.json",
];
// Read-only roots for the tools a session runs.
const TOOLCHAINS = [".local", ".bun", ".npm", ".nvm", ".pyenv", ".cargo", ".rustup", ".config/git"];
// The app files the ask hook (bin/aos ask-hook) loads.
const APP_READ = [
  "bin",
  "scripts",
  "server",
  "shared",
  "node_modules",
  "package.json",
  "tsconfig.json",
];

// Claude Code's folder name for a project under ~/.claude/projects.
export const projectSlug = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

export type GitDirs = { common: string; own: string };

export type SandboxPlan = {
  home: string;
  cwd: string;
  base: string;
  git: GitDirs | null;
  // Read roots found at launch: the folders behind the linked Claude entries (Poneglyph's
  // repo) and every ~/.gitconfig* and ~/.gitignore* (the main one includes others).
  reads: string[];
  proxyPort: number;
};

export function srtSettings(p: SandboxPlan) {
  const claude = join(p.home, ".claude");
  const transcripts = join(claude, "projects", projectSlug(p.cwd));
  const git = p.git;
  const gitRead = git ? [git.common] : [];
  // A worktree keeps its index and HEAD in its own folder and shares objects and refs; the
  // hooks and config of the main repo run in sessions outside the sandbox.
  const gitWrite = !git
    ? []
    : git.own === git.common
      ? [git.common]
      : [
          git.own,
          ...["objects", "refs", "logs", "packed-refs", "packed-refs.lock"].map((d) =>
            join(git.common, d),
          ),
        ];
  const gitDeny = git ? [join(git.common, "hooks"), join(git.common, "config")] : [];
  return {
    network: { allowedDomains: [], deniedDomains: [], httpProxyPort: p.proxyPort },
    filesystem: {
      denyRead: [p.home],
      allowRead: [
        p.cwd,
        p.base,
        transcripts,
        ...gitRead,
        ...LINKED.map((e) => join(claude, e)),
        ...p.reads,
        ...TOOLCHAINS.map((e) => join(p.home, e)),
        ...APP_READ.map((e) => join(APP_ROOT, e)),
      ],
      allowWrite: [p.cwd, p.base, transcripts, ...gitWrite],
      denyWrite: [...gitDeny, join(transcripts, "memory")],
    },
  };
}

// The hub routes a sandboxed session may call: the AI relay of localModelEnv and the ask hook.
export function hubRules(baseUrl: string): HubRules {
  const url = new URL(baseUrl);
  const port = url.port || "80";
  return {
    origins: [`127.0.0.1:${port}`, `localhost:${port}`],
    rules: [
      { prefix: `${url.pathname.replace(/\/$/, "")}/` },
      { method: "POST", path: "/api/agent-asks" },
      { method: "POST", path: "/api/agent-asks/done" },
    ],
  };
}

async function gitDirs(cwd: string, env: Record<string, string>): Promise<GitDirs | null> {
  const r = await run(
    ["git", "-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir", "--git-dir"],
    { timeoutMs: 10_000, env },
  );
  const out = r.stdout.trim().split("\n");
  if (r.code !== 0 || out.length !== 2) return null;
  const [common = "", own = ""] = out.map((p) => realpathSync(p));
  return { common, own };
}

// One proxy per set of hub rules, kept for the host's life; a dead one comes back on its port,
// which running sessions' settings name.
const proxies = new Map<string, { port: number; proc: Subprocess }>();

async function proxyPort(rules: HubRules, node: string): Promise<number> {
  const key = JSON.stringify(rules);
  const known = proxies.get(key);
  if (known && known.proc.exitCode === null) return known.port;
  const proc = Bun.spawn([node, PROXY_SCRIPT, String(known?.port ?? 0), key], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + 5000;
  while (!/listening (\d+)\n/.test(text) && Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null),
    ]);
    if (!chunk || chunk.done) break;
    text += decoder.decode(chunk.value);
  }
  const port = Number(/listening (\d+)\n/.exec(text)?.[1]);
  if (!port) {
    proc.kill();
    throw new LaunchError("the sandbox proxy did not start");
  }
  proxies.set(key, { port, proc });
  // Its later lines are the connections it refused.
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      for (const line of decoder.decode(value).split("\n").filter(Boolean))
        log("sandbox").info(line);
    }
  })();
  return port;
}

// A write by the host into a folder the model can change: a new file renamed over the old name,
// so a link left there is replaced, never followed to a file outside.
export function hostWrite(path: string, text: string): void {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, text, { flag: "wx" });
  renameSync(temp, path);
}

// The session's own Claude folder: links to the read-only entries, and its own .claude.json
// that trusts the launch folder (its trust question would hold the kickoff prompt).
function claudeFolder(home: string, base: string, cwd: string): string {
  const dir = join(base, "claude");
  mkdirSync(dir, { recursive: true });
  for (const entry of LINKED) {
    const real = join(home, ".claude", entry);
    if (existsSync(real) && !existsSync(join(dir, entry))) symlinkSync(real, join(dir, entry));
  }
  // Its transcripts where the app's reader finds them.
  const projects = join(dir, "projects");
  const transcripts = join(home, ".claude", "projects", projectSlug(cwd));
  mkdirSync(projects, { recursive: true });
  mkdirSync(transcripts, { recursive: true });
  if (!existsSync(join(projects, projectSlug(cwd))))
    symlinkSync(transcripts, join(projects, projectSlug(cwd)));
  const state = join(dir, ".claude.json");
  let own: Record<string, unknown> = {};
  try {
    // The model can write this folder: a link here must not make the host read another file.
    if (lstatSync(state).isFile()) own = JSON.parse(readFileSync(state, "utf8"));
  } catch {}
  let user: Record<string, unknown> = {};
  try {
    user = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
  } catch {}
  const projectsState = (own.projects ?? {}) as Record<string, Record<string, unknown>>;
  const next = {
    theme: user.theme,
    editorMode: user.editorMode,
    ...own,
    hasCompletedOnboarding: true,
    lastOnboardingVersion: user.lastOnboardingVersion,
    projects: { ...projectsState, [cwd]: { ...projectsState[cwd], hasTrustDialogAccepted: true } },
  };
  hostWrite(state, JSON.stringify(next, null, 2));
  return dir;
}

// The launch wrapped in srt. Throws rather than launch bare.
export async function sandboxed(
  argv: string[],
  cwd: string,
  env: Record<string, string>,
  relayBase: string,
): Promise<string[]> {
  if (!sandboxSupported())
    throw new LaunchError("the local model runs sandboxed, and srt does not run here");
  if (!existsSync(SRT_BIN))
    throw new LaunchError(`the sandbox runtime is not installed at ${SRT_BIN}`);
  const node = Bun.which("node", { PATH: env.PATH ?? "" });
  if (!node) throw new LaunchError("the sandbox needs node on the terminal PATH");
  const home = homedir();
  const real = realpathSync(cwd);
  const base = join(
    // Outside the repo: its links into ~/.claude would put other projects' tests in `bun test`.
    home,
    ".cache",
    "agentic-os",
    "sandboxes",
    createHash("sha256").update(real).digest("hex").slice(0, 16),
  );
  const tmp = join(base, "tmp");
  mkdirSync(tmp, { recursive: true });
  const config = claudeFolder(home, base, real);
  // The folder holding each link's target: hooks import their neighbours.
  const reads = [
    ...readdirSync(home)
      .filter((n) => n.startsWith(".gitconfig") || n.startsWith(".gitignore"))
      .map((n) => join(home, n)),
    ...new Set(
      LINKED.map((e) => join(home, ".claude", e))
        .filter((p) => existsSync(p))
        .map((p) => realpathSync(p))
        .filter((p) => !p.startsWith(join(home, ".claude")))
        .map((p) => dirname(p)),
    ),
  ];
  const plan: SandboxPlan = {
    home,
    cwd: real,
    base,
    git: await gitDirs(real, env),
    reads,
    proxyPort: await proxyPort(hubRules(relayBase), node),
  };
  // Beside the sandbox folder, never in it: the model must not edit its own boundary.
  const settings = join(dirname(base), `${basename(base)}.srt.json`);
  hostWrite(settings, JSON.stringify(srtSettings(plan), null, 2));
  // Set inside srt: srt clears no_proxy for loopback (cleared again so the relay goes through
  // the proxy too), and its own socket under TMPDIR must stay within the 104-byte path limit.
  const inside = {
    NO_PROXY: "",
    no_proxy: "",
    CLAUDE_CONFIG_DIR: config,
    TMPDIR: tmp,
    CLAUDE_CODE_TMPDIR: tmp,
    // Bun refuses to run a file when it cannot write its install cache (~/.bun is read-only).
    BUN_INSTALL_CACHE_DIR: join(base, "bun-cache"),
  };
  return [
    SRT_BIN,
    "--settings",
    settings,
    // Without it srt takes the command's own options (Claude's --settings, a -c) as its own.
    "--",
    "/usr/bin/env",
    ...Object.entries(inside).map(([k, v]) => `${k}=${v}`),
    ...argv,
  ];
}
