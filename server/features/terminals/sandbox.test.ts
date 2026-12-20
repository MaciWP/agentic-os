import { expect, test } from "bun:test";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_ROOT } from "../../config-host.ts";
import {
  hostWrite,
  launchRefusal,
  projectSlug,
  protectedOverlap,
  refuseLinks,
  type SandboxPlan,
  sandboxed,
  sandboxSupported,
  srtSettings,
} from "./sandbox.ts";

const home = "/Users/me";
const plan = (git: SandboxPlan["git"], cwd = "/Users/me/code/app-wt"): SandboxPlan => ({
  home,
  cwd,
  base: "/data/sandboxes/abc",
  git,
  reads: ["/Users/me/code/poneglyph/.claude", "/Users/me/.gitconfig"],
  proxyPort: 51000,
});

test("every connection goes to the app's proxy; srt's own lists stay empty", () => {
  expect(srtSettings(plan(null)).network).toEqual({
    allowedDomains: [],
    deniedDomains: [],
    httpProxyPort: 51000,
  });
});

test("home is unreadable apart from the folder, Claude's linked entries, Poneglyph and the tools", () => {
  const { denyRead, allowRead } = srtSettings(plan(null)).filesystem;
  expect(denyRead[0]).toBe(home);
  // Credential stores inside the toolchains it may read stay closed.
  expect(denyRead).toContain("/Users/me/.cargo/credentials.toml");
  expect(denyRead).toContain("/Users/me/.config/git/credentials");
  expect(allowRead).toContain("/Users/me/code/app-wt");
  expect(allowRead).toContain("/Users/me/.claude/hooks");
  expect(allowRead).toContain("/Users/me/code/poneglyph/.claude");
  expect(allowRead).toContain("/Users/me/.gitconfig");
  expect(allowRead).toContain(join(APP_ROOT, "bin"));
  // Never the whole Claude folder (other projects' transcripts), keys or other repos.
  expect(allowRead).not.toContain("/Users/me/.claude");
  expect(allowRead).not.toContain("/Users/me/.ssh");
  expect(allowRead).not.toContain(join(APP_ROOT, "data"));
});

test("it writes its folder, its own Claude folder and its transcripts, never that folder's memory", () => {
  const { allowWrite, denyWrite } = srtSettings(plan(null)).filesystem;
  const transcripts = `/Users/me/.claude/projects/${projectSlug("/Users/me/code/app-wt")}`;
  expect(allowWrite).toEqual(["/Users/me/code/app-wt", "/data/sandboxes/abc", transcripts]);
  expect(denyWrite).toContain(join(transcripts, "memory"));
});

test("no .git and no agent settings or instructions of its making, at any depth", () => {
  const { denyWrite } = srtSettings(plan(null)).filesystem;
  for (const f of [
    ".git",
    ".claude",
    ".husky",
    "lefthook.yml",
    ".pre-commit-config.yaml",
    "CLAUDE.md",
    "AGENTS.md",
  ]) {
    expect(denyWrite).toContain(`/Users/me/code/app-wt/${f}`);
    expect(denyWrite).toContain(`/Users/me/code/app-wt/**/${f}`);
  }
});

test("a worktree commits on its own branch only: its folder, new objects and that one ref", () => {
  const { allowWrite, allowRead, denyWrite } = srtSettings(
    plan({
      common: "/Users/me/code/app/.git",
      own: "/Users/me/code/app/.git/worktrees/app-wt",
      branch: "refs/heads/sbx",
    }),
  ).filesystem;
  expect(allowRead).toContain("/Users/me/code/app/.git");
  expect(allowWrite).toEqual(
    expect.arrayContaining([
      "/Users/me/code/app/.git/worktrees/app-wt",
      "/Users/me/code/app/.git/objects",
      "/Users/me/code/app/.git/refs/heads/sbx",
      "/Users/me/code/app/.git/refs/heads/sbx.lock",
      "/Users/me/code/app/.git/logs/refs/heads/sbx",
    ]),
  );
  expect(allowWrite.some((p) => p.endsWith("/refs") || p.endsWith("/packed-refs"))).toBe(false);
  for (const f of ["commondir", "gitdir", "config.worktree"])
    expect(denyWrite).toContain(`/Users/me/code/app/.git/worktrees/app-wt/${f}`);
  // New objects only: no alternates, pack list or pack of the shared store.
  for (const f of ["info", "pack"])
    expect(denyWrite).toContain(`/Users/me/code/app/.git/objects/${f}`);
});

test("a plain repo's git data, and a detached worktree's refs, stay read-only", () => {
  const plainRepo = srtSettings(
    plan(
      {
        common: "/Users/me/code/app/.git",
        own: "/Users/me/code/app/.git",
        branch: "refs/heads/main",
      },
      "/Users/me/code/app",
    ),
  ).filesystem;
  expect(plainRepo.allowWrite.some((p) => p.includes(".git"))).toBe(false);
  expect(plainRepo.denyWrite).toContain("/Users/me/code/app/.git");
  const detached = srtSettings(
    plan({
      common: "/Users/me/code/app/.git",
      own: "/Users/me/code/app/.git/worktrees/app-wt",
      branch: null,
    }),
  ).filesystem;
  expect(detached.allowWrite.some((p) => p.includes("/refs/"))).toBe(false);
});

test("a launch folder must be a project: not a configuration folder, not outside home", () => {
  const home = "/Users/me";
  const roots = ["/Users/me/code/agentic-os", "/Users/me/.claude"];
  expect(launchRefusal("/Users/me/code/mine", home, roots)).toBeUndefined();
  expect(launchRefusal("/private/tmp/try", home, roots)).toBeUndefined();
  expect(launchRefusal("/Users/me/Library/LaunchAgents", home, roots)).toContain("Library");
  expect(launchRefusal("/Users/me/.config/git", home, roots)).toContain(".config");
  expect(launchRefusal("/opt/homebrew/bin", home, roots)).toContain("outside");
  expect(launchRefusal("/Users/me/code/agentic_os", home, roots)).toContain("transcripts");
  expect(launchRefusal("/Users/me", home, roots)).toContain("change");
});

test("the transcripts folder is named the way Claude Code names it", () => {
  expect(projectSlug("/private/tmp/a.b/c_d")).toBe("-private-tmp-a-b-c-d");
});

test("the sandbox runs on macOS and Linux, not on Windows", () => {
  expect(sandboxSupported("darwin")).toBe(true);
  expect(sandboxSupported("linux")).toBe(true);
  expect(sandboxSupported("win32")).toBe(false);
});

test("a link the model leaves in its folder is replaced by the host's write, never followed", () => {
  const dir = mkdtempSync(join(tmpdir(), "aos-sandbox-write-"));
  try {
    const outside = join(dir, "zshrc");
    writeFileSync(outside, "original");
    const inside = join(dir, ".claude.json");
    symlinkSync(outside, inside);
    hostWrite(inside, "{}");
    expect(readFileSync(outside, "utf8")).toBe("original");
    expect(lstatSync(inside).isFile()).toBe(true);
    expect(readFileSync(inside, "utf8")).toBe("{}");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a launch folder that holds, or sits inside, code run outside the sandbox is refused", () => {
  const roots = ["/u/repo/agentic-os", "/u/.claude", "/u/repo/poneglyph/.claude"];
  expect(protectedOverlap("/u/repo/agentic-os", roots)).toBe("/u/repo/agentic-os");
  expect(protectedOverlap("/u/repo/agentic-os/scripts", roots)).toBe("/u/repo/agentic-os");
  expect(protectedOverlap("/u/repo/poneglyph", roots)).toBe("/u/repo/poneglyph/.claude");
  expect(protectedOverlap("/u", roots)).toBe("/u/repo/agentic-os");
  expect(protectedOverlap("/", roots)).toBe("/u/repo/agentic-os");
  expect(protectedOverlap("/u/repo/agentic-os-notes", roots)).toBeUndefined();
  expect(protectedOverlap("/u/repo/mine", roots)).toBeUndefined();
});

test("the app's own folder never starts a sandboxed launch, before anything is written", async () => {
  const env = { PATH: process.env.PATH ?? "" };
  await expect(
    sandboxed(["claude"], join(APP_ROOT, "scripts"), env, "http://127.0.0.1:1/api/ai"),
  ).rejects.toThrow("the local model cannot start in");
});

test("a link where the model may write stops the launch: srt would open its target", () => {
  const dir = mkdtempSync(join(tmpdir(), "aos-sandbox-links-"));
  try {
    const folder = join(dir, "objects");
    const link = join(dir, "packed-refs");
    mkdirSync(folder);
    symlinkSync(join(dir, "elsewhere"), link);
    expect(() => refuseLinks([folder, join(dir, "missing")])).not.toThrow();
    expect(() => refuseLinks([folder, link])).toThrow("is a link");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
