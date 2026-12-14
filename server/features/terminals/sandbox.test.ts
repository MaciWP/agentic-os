import { expect, test } from "bun:test";
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_ROOT } from "../../config-host.ts";
import {
  hostWrite,
  projectSlug,
  type SandboxPlan,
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
  expect(denyRead).toEqual([home]);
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
  expect(denyWrite).toEqual([join(transcripts, "memory")]);
});

test("a worktree writes its own git folder and the shared objects and refs, never hooks or config", () => {
  const { allowWrite, allowRead, denyWrite } = srtSettings(
    plan({ common: "/Users/me/code/app/.git", own: "/Users/me/code/app/.git/worktrees/app-wt" }),
  ).filesystem;
  expect(allowRead).toContain("/Users/me/code/app/.git");
  expect(allowWrite).toContain("/Users/me/code/app/.git/worktrees/app-wt");
  expect(allowWrite).toContain("/Users/me/code/app/.git/objects");
  expect(allowWrite).toContain("/Users/me/code/app/.git/refs");
  expect(allowWrite).not.toContain("/Users/me/code/app/.git");
  expect(denyWrite).toContain("/Users/me/code/app/.git/hooks");
  expect(denyWrite).toContain("/Users/me/code/app/.git/config");
});

test("a plain repo writes its .git, still never its hooks or config", () => {
  const { allowWrite, denyWrite } = srtSettings(
    plan(
      { common: "/Users/me/code/app/.git", own: "/Users/me/code/app/.git" },
      "/Users/me/code/app",
    ),
  ).filesystem;
  expect(allowWrite).toContain("/Users/me/code/app/.git");
  expect(denyWrite).toContain("/Users/me/code/app/.git/hooks");
  expect(denyWrite).toContain("/Users/me/code/app/.git/config");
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
