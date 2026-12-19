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
  readlinkSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Subprocess } from "bun";
import { z } from "zod";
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

// `branch`: the full ref HEAD names (`refs/heads/x`), null when detached.
const GitDirsSchema = z.object({
  common: z.string(),
  own: z.string(),
  branch: z.string().nullable(),
});
export type GitDirs = z.infer<typeof GitDirsSchema>;

// Files that agent sessions outside the sandbox load and act on by themselves (settings, hooks,
// skills, instructions), and git hook folders a repo may point at: never the model's to write.
const AGENT_FILES = [
  ".claude",
  ".codex",
  ".agents",
  ".gemini",
  ".husky",
  ".githooks",
  // Hook managers' configs: the hook they install runs them on the next commit, outside.
  "lefthook.yml",
  ".lefthook.yml",
  "lefthook-local.yml",
  ".pre-commit-config.yaml",
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
  "GEMINI.md",
];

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
  // Only a worktree commits, and only on its own branch: its index and HEAD in its own folder,
  // new objects and that one ref. A plain repo's git data, other branches, tags and remotes stay
  // read-only, so nothing the model writes there is read as config or moves another ref.
  // The object store is shared: packs and objects/info (alternates, the pack list) stay
  // read-only, so it cannot point the repo at other objects or drop a pack. A loose object other
  // branches use could still be removed; a commit cannot be made without writing objects there.
  const tree = git && git.own !== git.common ? git : null;
  const gitWrite = !tree
    ? []
    : [
        tree.own,
        join(tree.common, "objects"),
        ...(tree.branch
          ? [
              join(tree.common, tree.branch),
              join(tree.common, `${tree.branch}.lock`),
              join(tree.common, "logs", tree.branch),
            ]
          : []),
      ];
  const gitDeny = [
    // No `.git` of its making anywhere in the folder: a gitfile or a `commondir` there would make
    // the next `git status` outside the sandbox (the app's git panel, a prompt) read its config.
    join(p.cwd, ".git"),
    join(p.cwd, "**", ".git"),
    ...(tree ? ["commondir", "gitdir", "config.worktree"].map((f) => join(tree.own, f)) : []),
    ...(tree ? ["info", "pack"].map((f) => join(tree.common, "objects", f)) : []),
  ];
  const agentDeny = AGENT_FILES.flatMap((f) => [join(p.cwd, f), join(p.cwd, "**", f)]);
  return {
    network: { allowedDomains: [], deniedDomains: [], httpProxyPort: p.proxyPort },
    filesystem: {
      // Credential stores inside folders it may read.
      denyRead: [
        p.home,
        ...[
          ".cargo/credentials",
          ".cargo/credentials.toml",
          ".config/git/credentials",
          // ~/.local is read for the tools it holds (claude links into .local/share/claude);
          // these are the logins it also keeps.
          ".local/share/gh",
          ".local/share/uv/credentials",
          ".local/share/keyrings",
        ].map((f) => join(p.home, f)),
      ],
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
      denyWrite: [...gitDeny, ...agentDeny, join(transcripts, "memory")],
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
      // The model API only (`/v1/messages`...); the engine's start and stop stay out of reach.
      { prefix: `${url.pathname.replace(/\/$/, "")}/v1/` },
      { method: "POST", path: "/api/agent-asks" },
      { method: "POST", path: "/api/agent-asks/done" },
    ],
  };
}

async function gitDirs(cwd: string, env: Record<string, string>): Promise<GitDirs | null> {
  const r = await run(
    [
      "git",
      "-C",
      cwd,
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      "--git-dir",
      "--symbolic-full-name",
      "HEAD",
    ],
    { timeoutMs: 10_000, env },
  );
  const out = r.stdout.trim().split("\n");
  if (r.code !== 0 || out.length !== 3) return null;
  const [common = "", own = ""] = out.slice(0, 2).map((p) => realpathSync(p));
  const branch = out[2]?.startsWith("refs/heads/") ? out[2] : null;
  // The launch folder's `.git` is the model's to write: it must still name this folder's own
  // repository, never another one's git data. A plain repo keeps it in the folder; a worktree's
  // entry in the main repo points back here, and only git outside the sandbox writes that.
  const back = (() => {
    try {
      return realpathSync(dirname(readFileSync(join(own, "gitdir"), "utf8").trim()));
    } catch {
      return null;
    }
  })();
  const plain = own === common && own === join(cwd, ".git");
  const worktree = dirname(own) === join(common, "worktrees") && back === cwd;
  if (!plain && !worktree)
    throw new LaunchError(
      `the sandbox will not start: ${cwd} is not the top of its own git repository or worktree`,
    );
  return { common, own, branch };
}

type Proxy = { port: number; proc: Subprocess };
// One proxy per rules set, kept as a promise so concurrent launches share one start.
const proxies = new Map<string, Promise<Proxy>>();
const alive = (p: Subprocess) => p.exitCode === null && p.signalCode === null;

function proxyPort(key: string, node: string): Promise<number> {
  const known = proxies.get(key) ?? Promise.resolve(null);
  const next = known.then(
    // A dead one comes back on its port: running sessions were told that one.
    (p) => (p && alive(p.proc) ? p : startProxy(key, node, p?.port ?? 0)),
    () => startProxy(key, node, 0),
  );
  proxies.set(key, next);
  return next.then((p) => p.port);
}

async function eachLine(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void) {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) if (line) onLine(line);
  }
  if (rest) onLine(rest);
}

async function startProxy(key: string, node: string, port: number): Promise<Proxy> {
  const proc = Bun.spawn(
    // Node strips the proxy's types itself; its notice about that is no news for the log.
    [node, "--disable-warning=ExperimentalWarning", PROXY_SCRIPT, String(port), key],
    {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const started = Date.now();
  let ready: (port: number) => void = () => {};
  const listening = new Promise<number>((resolve) => {
    ready = resolve;
  });
  // After its `listening` line, its lines are the connections it refused.
  void eachLine(proc.stdout, (line) => {
    const m = /^listening (\d+)$/.exec(line);
    if (m) ready(Number(m[1]));
    else log("sandbox").info(line);
  });
  void eachLine(proc.stderr, (line) => log("sandbox").warn(`proxy: ${line}`));
  const got = await Promise.race([
    listening,
    proc.exited.then(() => 0),
    Bun.sleep(5000).then(() => 0),
  ]);
  if (!got) {
    proc.kill();
    // Its old port taken by another process: a new one, for the launches from now on.
    if (port !== 0) return startProxy(key, node, 0);
    throw new LaunchError("the sandbox proxy did not start; its reason is in the sandbox log");
  }
  void proc.exited.then(() => {
    log("sandbox").warn(`proxy on port ${got} stopped (${proc.exitCode ?? proc.signalCode})`);
    // One that ran a while comes back at once, so running sessions keep the web and the model;
    // one that dies at start waits for the next launch rather than loop.
    if (Date.now() - started > 10_000) void proxyPort(key, node).catch(() => {});
  });
  return { port: got, proc };
}

// A write by the host into a folder the model can change: a new file renamed over the old name,
// so a link left there is replaced, never followed to a file outside.
export function hostWrite(path: string, text: string): void {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, text, { flag: "wx" });
  renameSync(temp, path);
}

// The git data and branch a folder had at its first sandboxed launch, kept where only the host
// writes: the model can move its HEAD, so a later launch must not take a new branch from it.
function pinGit(pin: string, found: GitDirs | null): void {
  // A plain repo's git is read-only inside, so its branch is the user's to switch.
  const git = found && found.own === found.common ? { ...found, branch: null } : found;
  if (!existsSync(pin)) {
    hostWrite(pin, JSON.stringify(git));
    return;
  }
  const was = GitDirsSchema.nullable().safeParse(JSON.parse(readFileSync(pin, "utf8")));
  if (!was.success || JSON.stringify(was.data) !== JSON.stringify(git))
    throw new LaunchError(
      `the sandbox will not start: this folder's git data or branch changed since its first sandboxed launch (${was.data?.branch ?? "none"} then, ${git?.branch ?? "none"} now); if you changed it, delete ${pin}`,
    );
}

// A link the host keeps in a folder the model can change: whatever the model left at that name
// (another link, a file, a folder) is moved aside, never deleted, and the link made again.
function relink(target: string, path: string): void {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink() && readlinkSync(path) === target) return;
    renameSync(path, `${path}.replaced-${randomUUID()}`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  symlinkSync(target, path);
}

// The model can rename a folder it may write and leave a link in its place, and srt follows
// links in its allow list: such a link would open its target on the next launch.
export function refuseLinks(paths: string[]): void {
  for (const p of paths) {
    let link = false;
    try {
      link = lstatSync(p).isSymbolicLink();
    } catch {}
    if (link)
      throw new LaunchError(`the sandbox will not start: ${p} is a link, which could widen it`);
  }
}

// The session's own Claude folder: links to the read-only entries, and its own .claude.json
// that trusts the launch folder (its trust question would hold the kickoff prompt).
function claudeFolder(home: string, base: string, cwd: string): string {
  const dir = join(base, "claude");
  mkdirSync(dir, { recursive: true });
  // Checked again right before use: another sandboxed session in the same folder shares `base`
  // and may have swapped these for links since the launch's first check.
  refuseLinks([dir, join(dir, "projects")]);
  for (const entry of LINKED) {
    const real = join(home, ".claude", entry);
    if (existsSync(real)) relink(real, join(dir, entry));
  }
  // Its transcripts where the app's reader finds them.
  const projects = join(dir, "projects");
  const transcripts = join(home, ".claude", "projects", projectSlug(cwd));
  mkdirSync(projects, { recursive: true });
  mkdirSync(transcripts, { recursive: true });
  relink(transcripts, join(projects, projectSlug(cwd)));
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

// Whether `child` is `parent` or lies below it.
const within = (child: string, parent: string) =>
  child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`);

// The protected root a launch folder overlaps, if any. The model may write its whole launch
// folder, so it must hold no code that later runs outside the sandbox (the app, this sandbox's
// own state, Claude's folder, the Poneglyph hooks behind its links), and must not sit above
// one of them (home, the Desktop).
export function protectedOverlap(cwd: string, roots: string[]): string | undefined {
  return roots.find((r) => within(cwd, r) || within(r, cwd));
}

// Temporary folders outside home where a project may live.
const TEMP_ROOTS = ["/private/tmp", "/private/var/folders"];

// Why a launch folder is refused, if it is: it overlaps code that runs outside the sandbox, it
// is a configuration folder (a dot-folder of home, ~/Library), it lies outside home, or its
// transcripts folder would be another protected folder's (the slug folds `_` and `-`).
export function launchRefusal(cwd: string, home: string, roots: string[]): string | undefined {
  const overlap = protectedOverlap(cwd, roots);
  if (overlap) return `it would be able to change ${overlap}, which runs outside its sandbox`;
  const twin = roots.find((r) => projectSlug(r) === projectSlug(cwd));
  if (twin) return `its transcripts would be ${twin}'s`;
  if (within(cwd, home)) {
    const first = cwd.slice(home.length + 1).split("/")[0] ?? "";
    if (first.startsWith(".") || first === "Library")
      return `${join(home, first)} holds configuration that runs outside its sandbox`;
    return undefined;
  }
  return TEMP_ROOTS.some((t) => within(cwd, t)) ? undefined : "it lies outside the home folder";
}

// Plugin marketplaces kept in a local folder: Claude loads their code in every session.
function marketplaceFolders(home: string): string[] {
  const Known = z.record(
    z.string(),
    z.looseObject({ source: z.looseObject({ source: z.string(), path: z.string().optional() }) }),
  );
  try {
    const known = Known.parse(
      JSON.parse(readFileSync(join(home, ".claude", "plugins", "known_marketplaces.json"), "utf8")),
    );
    return Object.values(known).flatMap((m) =>
      m.source.source === "directory" && m.source.path ? [m.source.path] : [],
    );
  } catch {
    return [];
  }
}

// The folders a sandboxed session must not be able to change, and the folders behind the
// linked Claude entries (hooks import their neighbours, so the session reads those).
function protectedRoots(home: string): { linked: string[]; roots: string[] } {
  const linked = [
    ...new Set(
      LINKED.map((e) => join(home, ".claude", e))
        .filter((p) => existsSync(p))
        .map((p) => realpathSync(p))
        .filter((p) => !p.startsWith(join(home, ".claude")))
        .map((p) => dirname(p)),
    ),
  ];
  const roots = [
    APP_ROOT,
    join(home, ".claude"),
    join(home, ".cache", "agentic-os"),
    ...linked,
    ...marketplaceFolders(home),
  ]
    .filter((p) => existsSync(p))
    .map((p) => realpathSync(p));
  return { linked, roots };
}

// Why a local-model launch in this folder would be refused, known before anything is stopped.
export function sandboxRefusal(cwd: string): string | undefined {
  const home = homedir();
  let real: string;
  try {
    real = realpathSync(cwd);
  } catch {
    return undefined;
  }
  return launchRefusal(real, home, protectedRoots(home).roots);
}

// The part of the login environment a sandboxed session keeps: what a shell and its tools need
// to run (paths, terminal, language, time zone). Everything else, a GH_TOKEN or AWS_* a profile
// exports, stays outside; the terminal's own variables are added after this.
const SANDBOX_ENV = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "TERM_PROGRAM",
  "COLORTERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "TZ",
  "TMPDIR",
]);
export const sandboxEnv = (env: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([k]) => SANDBOX_ENV.has(k)));

// srt reads these characters in a path as a glob: a folder holding one would open its siblings.
const GLOB = /[*?[\]{}]/;

// The launch wrapped in srt. Throws rather than launch bare.
export async function sandboxed(
  argv: string[],
  cwd: string,
  env: Record<string, string>,
  relayBase: string,
): Promise<string[]> {
  if (!sandboxSupported())
    throw new LaunchError("the local model runs sandboxed, and srt does not run here");
  const home = homedir();
  const real = realpathSync(cwd);
  const { linked, roots } = protectedRoots(home);
  const refusal = launchRefusal(real, home, roots);
  if (refusal)
    throw new LaunchError(
      `the local model cannot start in ${real}: ${refusal}; start it in a project folder`,
    );
  if (!existsSync(SRT_BIN))
    throw new LaunchError(`the sandbox runtime is not installed at ${SRT_BIN}`);
  const node = Bun.which("node", { PATH: env.PATH ?? "" });
  if (!node) throw new LaunchError("the sandbox needs node on the terminal PATH");
  const base = join(
    // Outside the repo: its links into ~/.claude would put other projects' tests in `bun test`.
    home,
    ".cache",
    "agentic-os",
    "sandboxes",
    createHash("sha256").update(real).digest("hex").slice(0, 16),
  );
  const tmp = join(base, "tmp");
  const transcripts = join(home, ".claude", "projects", projectSlug(real));
  refuseLinks([
    cwd,
    base,
    tmp,
    transcripts,
    join(base, "claude"),
    join(base, "claude", "projects"),
  ]);
  mkdirSync(tmp, { recursive: true });
  const config = claudeFolder(home, base, real);
  const reads = [
    ...readdirSync(home)
      .filter((n) => n.startsWith(".gitconfig") || n.startsWith(".gitignore"))
      .map((n) => join(home, n)),
    ...linked,
  ];
  const git = await gitDirs(real, env);
  // srt reads * ? [ ] { } in a path as a pattern, which could cover more than the folder.
  const pattern = [real, git?.common, git?.own].find((d) => d && GLOB.test(d));
  if (pattern)
    throw new LaunchError(
      `the local model cannot start in ${real}: ${pattern} has a character the sandbox reads as a pattern (* ? [ ] { })`,
    );
  pinGit(join(dirname(base), `${basename(base)}.git.json`), git);
  const gitOverlap = git && protectedOverlap(git.common, roots);
  if (gitOverlap)
    throw new LaunchError(
      `the local model cannot start in ${real}: its git data is ${gitOverlap}'s, which runs outside its sandbox`,
    );
  const plan: SandboxPlan = {
    home,
    cwd: real,
    base,
    git,
    reads,
    proxyPort: await proxyPort(JSON.stringify(hubRules(relayBase)), node),
  };
  refuseLinks(srtSettings(plan).filesystem.allowWrite);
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
