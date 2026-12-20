import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDoctor, syncConfigs } from "./cli.ts";
import { evaluateGuard, type HostId, renderHostConfigs } from "./hosts.ts";
import { judgeShellCommand, POLICY } from "./policy.ts";
import { bootstrapSkills, syncSkills, validateSkillFrontmatter } from "./skills.ts";

const ROOT = join(import.meta.dir, "..", "..");
const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "aos-harness-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("policy shell guards", () => {
  const blocked: [string, string][] = [
    ["bun run dev", "no-live-server"],
    ["bun scripts/dev.ts", "no-live-server"],
    ["bun ./scripts/dev.ts", "no-live-server"],
    ["bun run start", "no-live-server"],
    ["NODE_ENV=production bun server/index.ts", "no-live-server"],
    ["vite", "no-live-server"],
    ["bunx vite --port 5173", "no-live-server"],
    ["./node_modules/.bin/vite preview", "no-live-server"],
    ["bun run build", "no-direct-dist-build"],
    ["bunx vite build", "no-direct-dist-build"],
    ["vite build --outDir dist", "no-direct-dist-build"],
    ["bun run e2e", "no-live-e2e"],
    ["bunx playwright test e2e/home.e2e.ts", "no-live-e2e"],
    ["./node_modules/.bin/playwright test", "no-live-e2e"],
    ["cd web && bun run dev", "no-live-server"],
    ["env FOO=1 bun run e2e", "no-live-e2e"],
    ["(bun run start)", "no-live-server"],
    ["bun run server/index.ts", "no-live-server"],
    ["bun --watch server/index.ts", "no-live-server"],
    ["bun --hot ./server/index.ts", "no-live-server"],
    ["bun /Users/me/code/agentic-os/server/index.ts", "no-live-server"],
    ["bun scripts/supervise.ts", "no-live-server"],
    ["bun run --bun dev", "no-live-server"],
    ["bun dev", "no-live-server"],
    ["npm run dev", "no-live-server"],
    ["pnpm start", "no-live-server"],
    ["yarn run build", "no-direct-dist-build"],
    ["npm run e2e", "no-live-e2e"],
    ["sh -c 'bun run dev'", "no-live-server"],
    ['bash -lc "cd web; bun run e2e"', "no-live-e2e"],
  ];

  for (const [cmd, expectedRule] of blocked) {
    test(`blocks ${cmd}`, () => {
      const hit = judgeShellCommand(cmd);
      expect(hit?.ruleId).toBe(expectedRule);
      expect(hit?.reason).toContain("[one-server-guard]");
    });
  }

  const allowed = [
    "bun run refresh",
    "bun run e2e:isolated e2e/home.e2e.ts --project main",
    "bun run check",
    "bun test scripts/harness/harness.test.ts",
    "vite --version",
    "bunx vite build --outDir dist.next --emptyOutDir",
    'rg "bun run dev" AGENTS.md',
    'git commit -m "avoid bun run e2e and vite build"',
    'echo "bun run build"',
    "# bun run dev",
    "bun build scripts/aos.ts --outdir /tmp/out",
    "bun test server/index.test.ts",
    "npm run lint",
    "sh -c 'bun run check'",
    "bun scripts/aos.ts list",
  ];

  for (const cmd of allowed) {
    test(`allows ${cmd}`, () => {
      expect(judgeShellCommand(cmd)).toBeNull();
    });
  }
});

describe("host protocol adapters and guard CLI", () => {
  test("formats Claude and Codex PreToolUse deny payloads", () => {
    for (const host of ["claude", "codex"] as const) {
      const denied = evaluateGuard(POLICY, host, {
        tool_name: "Bash",
        tool_input: { command: "bun run dev" },
      });
      expect(denied).toEqual({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: expect.stringContaining("[one-server-guard]"),
        },
      });
      expect(
        evaluateGuard(POLICY, host, {
          tool_name: "Read",
          tool_input: { command: "bun run dev" },
        }),
      ).toBeNull();
    }
    const codexExec = evaluateGuard(POLICY, "codex", {
      tool_name: "Bash",
      tool_input: { cmd: "bun run e2e" },
    });
    expect(codexExec).not.toBeNull();
  });

  test("formats Antigravity strict protojson deny payload", () => {
    const denied = evaluateGuard(POLICY, "agy", {
      toolCall: { name: "run_command", args: { CommandLine: "bunx vite build" } },
    });
    expect(denied).toEqual({
      decision: "deny",
      reason: expect.stringContaining("[one-server-guard]"),
    });
    expect(Object.keys(denied ?? {}).sort()).toEqual(["decision", "reason"]);
    expect(
      evaluateGuard(POLICY, "agy", {
        toolCall: { name: "read_file", args: { CommandLine: "bun run dev" } },
      }),
    ).toBeNull();
  });

  function runGuard(host: HostId, stdin: string, cwd = ROOT) {
    const script =
      cwd === join(ROOT, ".agents") ? "../scripts/harness/guard.ts" : "scripts/harness/guard.ts";
    return Bun.spawnSync([process.execPath, script, "--host", host], {
      cwd,
      stdin: new TextEncoder().encode(stdin),
      stdout: "pipe",
      stderr: "pipe",
    });
  }

  test("executes guard.ts end-to-end for claude, codex and agy (from .agents/)", () => {
    const claudeRes = runGuard(
      "claude",
      JSON.stringify({ tool_name: "Bash", tool_input: { command: "bun run dev" } }),
    );
    expect(claudeRes.exitCode).toBe(0);
    expect(JSON.parse(claudeRes.stdout.toString()).hookSpecificOutput.permissionDecision).toBe(
      "deny",
    );

    const codexRes = runGuard(
      "codex",
      JSON.stringify({ tool_name: "Bash", tool_input: { command: "bun run e2e" } }),
    );
    expect(codexRes.exitCode).toBe(0);
    expect(JSON.parse(codexRes.stdout.toString()).hookSpecificOutput.permissionDecision).toBe(
      "deny",
    );

    const agyRes = runGuard(
      "agy",
      JSON.stringify({
        toolCall: { name: "run_command", args: { CommandLine: "bunx vite build" } },
      }),
      join(ROOT, ".agents"),
    );
    expect(agyRes.exitCode).toBe(0);
    expect(JSON.parse(agyRes.stdout.toString())).toEqual({
      decision: "deny",
      reason: expect.stringContaining("[one-server-guard]"),
    });

    const allowedRes = runGuard(
      "claude",
      JSON.stringify({ tool_name: "Bash", tool_input: { command: "bun run refresh" } }),
    );
    expect(allowedRes.exitCode).toBe(0);
    expect(allowedRes.stdout.toString()).toBe("");

    const malformedRes = runGuard("agy", "{not-json");
    expect(malformedRes.exitCode).toBe(0);
    expect(malformedRes.stdout.toString()).toBe("");
  });
});

describe("skills reconciliation, validation and fresh-PC portability", () => {
  test("migrates .claude/skills dirs into .agents/skills with symlinks idempotently", () => {
    const repo = makeTempRepo();
    const skillDir = join(repo, ".claude", "skills", "demo-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: demo-skill\ndescription: Demo skill for tests.\n---\n\n# Demo\n",
    );

    const first = syncSkills(repo, POLICY);
    expect(first.migrated).toEqual(["demo-skill"]);
    expect(first.conflicts).toEqual([]);
    expect(existsSync(join(repo, ".agents", "skills", "demo-skill", "SKILL.md"))).toBe(true);
    expect(lstatSync(skillDir).isSymbolicLink()).toBe(true);

    const second = syncSkills(repo, POLICY);
    expect(second.migrated).toEqual([]);
    expect(second.linked).toEqual([]);
    expect(second.conflicts).toEqual([]);
  });

  test("validates Agent Skills frontmatter constraints", () => {
    const repo = makeTempRepo();
    const badDir = join(repo, "bad-skill");
    mkdirSync(badDir, { recursive: true });
    writeFileSync(
      join(badDir, "SKILL.md"),
      `---\nname: Wrong_Name\ndescription: ${"a".repeat(1025)}\n---\n`,
    );
    const res = validateSkillFrontmatter(badDir, "bad-skill");
    expect(res.errors.length).toBe(3);
  });

  test("fresh checkout passes doctor without optional skills and plans bootstrap", () => {
    const repo = makeTempRepo();
    writeFileSync(join(repo, "AGENTS.md"), "# Fresh Repo\n");
    writeFileSync(join(repo, "CLAUDE.md"), "@AGENTS.md\n");
    writeFileSync(
      join(repo, "skills-lock.json"),
      JSON.stringify({
        version: 2,
        skills: {
          "sample-skill": {
            source: "example/repo",
            skillPath: "skills/sample-skill/SKILL.md",
            computedHash: "abc123",
          },
        },
      }),
    );
    syncConfigs(repo, POLICY);

    const report = runDoctor(repo, POLICY);
    expect(report.sourceErrors).toEqual([]);
    expect(report.installErrors).toEqual([]);
    expect(report.installNotices.some((n) => n.includes("1/1 locked skills not installed"))).toBe(
      true,
    );

    const strict = runDoctor(repo, POLICY, { strictSkills: true });
    expect(strict.installErrors.length).toBe(1);

    const plan = bootstrapSkills(repo, POLICY, { dryRun: true });
    expect(plan).toEqual({ missing: ["sample-skill"], ok: true });
  });

  test("a locked skill without a hash fails doctor: bootstrap would refuse it", () => {
    const repo = makeTempRepo();
    writeFileSync(join(repo, "AGENTS.md"), "# Fresh Repo\n");
    writeFileSync(join(repo, "CLAUDE.md"), "@AGENTS.md\n");
    writeFileSync(
      join(repo, "skills-lock.json"),
      JSON.stringify({
        version: 2,
        skills: { unchecked: { source: "example/repo", skillPath: "SKILL.md", computedHash: "" } },
      }),
    );
    syncConfigs(repo, POLICY);
    expect(runDoctor(repo, POLICY).sourceErrors).toEqual([
      expect.stringContaining("empty computedHash for unchecked"),
    ]);
  });
});

describe("repository drift gate and gitignore contract", () => {
  test("AGENTS.md, CLAUDE.md and generated harness configs have zero drift", () => {
    const agentsText = readFileSync(join(ROOT, POLICY.instructions.canonical), "utf8");
    expect(Buffer.byteLength(agentsText, "utf8")).toBeLessThanOrEqual(POLICY.instructions.maxBytes);
    expect(readFileSync(join(ROOT, POLICY.instructions.claudeStub), "utf8")).toBe(
      `@${POLICY.instructions.canonical}\n`,
    );

    for (const [relPath, expected] of Object.entries(renderHostConfigs(POLICY))) {
      expect(readFileSync(join(ROOT, relPath), "utf8")).toBe(expected);
    }
  });

  test(".gitignore tracks portable harness configs and ignores local/private paths", () => {
    const tracked = [
      ".claude/settings.json",
      ".agents/hooks.json",
      ".codex/config.toml",
      ".codex/hooks.json",
    ];
    for (const path of tracked) {
      const res = Bun.spawnSync(["git", "check-ignore", "-q", path], { cwd: ROOT });
      expect(res.exitCode).toBe(1);
    }

    const ignored = [
      ".claude/settings.local.json",
      ".claude/plans/sample",
      ".claude/learned/prompt-router.log",
      ".claude/skills/shadcn",
      ".agents/skills/shadcn",
      ".codex/config.local.toml",
      "CLAUDE.local.md",
      "AGENTS.override.md",
    ];
    for (const path of ignored) {
      const res = Bun.spawnSync(["git", "check-ignore", "-q", path], { cwd: ROOT });
      expect(res.exitCode).toBe(0);
    }
  });
});
