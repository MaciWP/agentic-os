// Project-agnostic multi-harness maintenance CLI: sync | bootstrap | doctor.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { HOST_IDS, renderHostConfigs } from "./hosts.ts";
import { type HarnessPolicy, POLICY } from "./policy.ts";
import { bootstrapSkills, inspectSkills, SKILLS_INSTALL, syncSkills } from "./skills.ts";

export type DoctorReport = {
  readonly sourceErrors: readonly string[];
  readonly installErrors: readonly string[];
  readonly installNotices: readonly string[];
  readonly runtimeNotices: readonly string[];
};

const ROOT = join(import.meta.dir, "..", "..");

function findCli(bin: string): string | null {
  const onPath = Bun.which(bin);
  if (onPath) return onPath;
  const local = join(homedir(), ".local", "bin", bin);
  return existsSync(local) ? local : null;
}

export function syncConfigs(
  root: string,
  policy: HarnessPolicy,
  options: { dryRun?: boolean } = {},
): { written: string[]; unchanged: string[] } {
  const dryRun = options.dryRun ?? false;
  const rendered = renderHostConfigs(policy);
  const written: string[] = [];
  const unchanged: string[] = [];

  for (const [relPath, expected] of Object.entries(rendered)) {
    const absPath = join(root, relPath);
    const current = existsSync(absPath) ? readFileSync(absPath, "utf8") : null;
    if (current === expected) {
      unchanged.push(relPath);
      continue;
    }
    written.push(relPath);
    if (!dryRun) {
      mkdirSync(dirname(absPath), { recursive: true });
      writeFileSync(absPath, expected, "utf8");
    }
  }
  return { written, unchanged };
}

export function runDoctor(
  root: string,
  policy: HarnessPolicy,
  options: { strictSkills?: boolean } = {},
): DoctorReport {
  const sourceErrors: string[] = [];
  const installErrors: string[] = [];
  const installNotices: string[] = [];
  const runtimeNotices: string[] = [];

  // 1. Source invariants (must hold on every checkout, including fresh PCs).
  const agentsPath = join(root, policy.instructions.canonical);
  if (!existsSync(agentsPath)) {
    sourceErrors.push(`Missing canonical instructions file: ${policy.instructions.canonical}`);
  } else {
    const bytes = statSync(agentsPath).size;
    if (bytes > policy.instructions.maxBytes) {
      sourceErrors.push(
        `${policy.instructions.canonical} is ${bytes} bytes (limit ${policy.instructions.maxBytes} for Antigravity)`,
      );
    }
  }

  const stubPath = join(root, policy.instructions.claudeStub);
  const expectedStub = `@${policy.instructions.canonical}\n`;
  if (!existsSync(stubPath)) {
    sourceErrors.push(`Missing Claude stub: ${policy.instructions.claudeStub}`);
  } else if (readFileSync(stubPath, "utf8") !== expectedStub) {
    sourceErrors.push(`${policy.instructions.claudeStub} must be exactly "${expectedStub.trim()}"`);
  }

  for (const [relPath, expected] of Object.entries(renderHostConfigs(policy))) {
    const absPath = join(root, relPath);
    if (!existsSync(absPath)) {
      sourceErrors.push(`Missing generated config: ${relPath} (run sync)`);
    } else if (readFileSync(absPath, "utf8") !== expected) {
      sourceErrors.push(`Config drift detected in ${relPath} (run sync)`);
    }
  }

  // 2. Local install state (skills parity & frontmatter).
  const skills = inspectSkills(root, policy);
  for (const dir of skills.unmigratedDirs) {
    installErrors.push(`Unmigrated skill directory: ${dir} (run sync)`);
  }
  for (const link of skills.missingLinks) {
    installErrors.push(`Missing/invalid skill symlink: ${link} (run sync)`);
  }
  for (const broken of skills.brokenLinks) {
    installErrors.push(`Broken skill symlink: ${broken}`);
  }
  for (const err of skills.frontmatterErrors) {
    installErrors.push(`Frontmatter: ${err}`);
  }
  if (skills.missingFromDisk.length > 0) {
    const msg = `${skills.missingFromDisk.length}/${skills.lockSkills.length} locked skills not installed locally; run \`bun scripts/harness/cli.ts bootstrap\``;
    if (options.strictSkills) installErrors.push(msg);
    else installNotices.push(msg);
  }
  if (skills.emptyLockHashes.length > 0) {
    sourceErrors.push(
      `${policy.skills.lockfile}: empty computedHash for ${skills.emptyLockHashes.join(", ")}; bootstrap refuses them (\`bunx skills@1.11.0 update <name>\` records one)`,
    );
  }
  if (skills.manualOnlySkills.length > 0) {
    installNotices.push(
      `Manual-only skills (disable-model-invocation: true; honored by Claude/Antigravity, ignored by Codex): ${skills.manualOnlySkills.join(", ")}`,
    );
  }

  // 3. Runtime preconditions (host CLIs & trust gates, never assumed verified by static files).
  for (const host of HOST_IDS) {
    const binPath = findCli(host);
    runtimeNotices.push(binPath ? `${host}: CLI found (${binPath})` : `${host}: CLI not found`);
  }
  runtimeNotices.push(
    "codex: trust this repo and approve .codex/hooks.json via `/hooks` in an interactive session",
  );

  return { sourceErrors, installErrors, installNotices, runtimeNotices };
}

function printDoctor(report: DoctorReport): void {
  const section = (title: string, items: readonly string[], okLabel: string) => {
    console.log(`\n[${title}]`);
    if (items.length === 0) console.log(`  ok: ${okLabel}`);
    else for (const item of items) console.log(`  - ${item}`);
  };
  section("Source", report.sourceErrors, "instructions & generated configs in sync");
  section("Local Install (errors)", report.installErrors, "no broken links or frontmatter errors");
  if (report.installNotices.length > 0) {
    section("Local Install (notices)", report.installNotices, "");
  }
  section("Runtime Preconditions", report.runtimeNotices, "");
}

if (import.meta.main) {
  const cmd = process.argv[2] ?? "doctor";
  const dryRun = process.argv.includes("--dry-run");
  const strictSkills = process.argv.includes("--strict-skills");

  if (cmd === "sync") {
    const cfg = syncConfigs(ROOT, POLICY, { dryRun });
    const sk = syncSkills(ROOT, POLICY, { dryRun });
    const tag = dryRun ? "sync (dry-run)" : "sync";
    console.log(
      `${tag}: configs written=${cfg.written.length} unchanged=${cfg.unchanged.length} | skills migrated=${sk.migrated.length} linked=${sk.linked.length} conflicts=${sk.conflicts.length}`,
    );
    if (cfg.written.length > 0) console.log(`  configs: ${cfg.written.join(", ")}`);
    if (sk.migrated.length > 0) console.log(`  migrated: ${sk.migrated.join(", ")}`);
    if (sk.linked.length > 0) console.log(`  linked: ${sk.linked.join(", ")}`);
    if (sk.conflicts.length > 0) {
      for (const c of sk.conflicts) console.error(`  conflict: ${c}`);
      process.exit(1);
    }
    process.exit(0);
  }

  if (cmd === "bootstrap") {
    const boot = bootstrapSkills(ROOT, POLICY, { dryRun });
    if (dryRun) {
      console.log(`bootstrap (dry-run): ${boot.missing.length} skill(s) to install`);
      if (boot.missing.length > 0)
        console.log(`  ${boot.missing.join(", ")}\n  ${SKILLS_INSTALL.join(" ")}`);
      const cfg = syncConfigs(ROOT, POLICY, { dryRun: true });
      if (cfg.written.length > 0) console.log(`  configs to write: ${cfg.written.join(", ")}`);
      process.exit(0);
    }
    syncConfigs(ROOT, POLICY);
    console.log(`bootstrap: ${boot.missing.length} skill(s) installed from the lock`);
    if (!boot.ok) {
      console.error(
        `  \`${SKILLS_INSTALL.join(" ")}\` failed: a skill is missing upstream or no longer matches its locked hash`,
      );
      process.exit(1);
    }
    const report = runDoctor(ROOT, POLICY);
    printDoctor(report);
    process.exit(report.sourceErrors.length + report.installErrors.length > 0 ? 1 : 0);
  }

  if (cmd === "doctor") {
    const report = runDoctor(ROOT, POLICY, { strictSkills });
    printDoctor(report);
    process.exit(report.sourceErrors.length + report.installErrors.length > 0 ? 1 : 0);
  }

  console.error(
    "Usage: bun scripts/harness/cli.ts <sync|bootstrap|doctor> [--dry-run] [--strict-skills]",
  );
  process.exit(1);
}
