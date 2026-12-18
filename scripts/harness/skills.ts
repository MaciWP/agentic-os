// Project-agnostic Agent Skills reconciler, validator and lockfile bootstrap.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import type { HarnessPolicy } from "./policy.ts";

const KEBAB_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const MAX_DESCRIPTION_CHARS = 1024;

const LockEntry = z.object({
  source: z.string().min(1),
  sourceType: z.string().optional(),
  skillPath: z.string().min(1),
  computedHash: z.string().optional(),
});

const SkillsLock = z.object({
  version: z.number().int().positive(),
  skills: z.record(z.string(), LockEntry),
});

export type SkillFrontmatterResult = {
  readonly name: string;
  readonly errors: readonly string[];
  readonly disableModelInvocation: boolean;
};

export type SyncSkillsResult = {
  readonly migrated: readonly string[];
  readonly linked: readonly string[];
  readonly conflicts: readonly string[];
  readonly brokenLinks: readonly string[];
};

export type SkillsInspection = {
  readonly canonicalSkills: readonly string[];
  readonly lockSkills: readonly string[];
  readonly missingFromDisk: readonly string[];
  readonly emptyLockHashes: readonly string[];
  readonly unmigratedDirs: readonly string[];
  readonly missingLinks: readonly string[];
  readonly brokenLinks: readonly string[];
  readonly frontmatterErrors: readonly string[];
  readonly manualOnlySkills: readonly string[];
};

export type BootstrapResult = {
  readonly planned: readonly { name: string; source: string; argv: readonly string[] }[];
  readonly installed: readonly string[];
  readonly failed: readonly string[];
};

function parseFrontmatter(content: string): Record<string, string> | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) return null;
  const lines = (match[1] ?? "").split(/\r?\n/);
  const fields: Record<string, string> = {};
  let currentKey: string | null = null;
  let blockLines: string[] = [];

  const flush = () => {
    if (!currentKey) return;
    const joined = blockLines.join(" ").replace(/\s+/g, " ").trim();
    if (joined) fields[currentKey] = joined;
    currentKey = null;
    blockLines = [];
  };

  for (const line of lines) {
    const keyMatch = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (keyMatch) {
      flush();
      const key = keyMatch[1] ?? "";
      const rawVal = (keyMatch[2] ?? "").trim();
      if (rawVal === "" || /^[>|][+-]?$/.test(rawVal)) {
        currentKey = key;
        blockLines = [];
      } else {
        fields[key] = rawVal.replace(/^["']|["']$/g, "");
      }
      continue;
    }
    if (currentKey && /^\s+\S/.test(line)) {
      blockLines.push(line.trim());
    }
  }
  flush();
  return fields;
}

export function validateSkillFrontmatter(
  skillDir: string,
  dirName: string,
): SkillFrontmatterResult {
  const errors: string[] = [];
  const skillFile = join(skillDir, "SKILL.md");
  if (!existsSync(skillFile)) {
    return {
      name: dirName,
      errors: [`${dirName}: missing SKILL.md`],
      disableModelInvocation: false,
    };
  }
  const fields = parseFrontmatter(readFileSync(skillFile, "utf8"));
  if (!fields) {
    return {
      name: dirName,
      errors: [`${dirName}: missing YAML frontmatter`],
      disableModelInvocation: false,
    };
  }
  const name = fields.name ?? "";
  if (!name) {
    errors.push(`${dirName}: missing frontmatter name`);
  } else {
    if (name !== dirName)
      errors.push(`${dirName}: frontmatter name "${name}" does not match folder`);
    if (!KEBAB_NAME.test(name) || name.includes("--")) {
      errors.push(`${dirName}: invalid Agent Skills kebab name "${name}"`);
    }
  }
  const description = fields.description ?? "";
  if (!description) {
    errors.push(`${dirName}: missing frontmatter description`);
  } else if (description.length > MAX_DESCRIPTION_CHARS) {
    errors.push(
      `${dirName}: description exceeds ${MAX_DESCRIPTION_CHARS} chars (${description.length})`,
    );
  }
  return {
    name: name || dirName,
    errors,
    disableModelInvocation: fields["disable-model-invocation"] === "true",
  };
}

function listNames(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => !n.startsWith("."))
    .sort();
}

function expectedLinkTarget(linkPath: string, canonicalTarget: string): string {
  return relative(dirname(linkPath), canonicalTarget).replaceAll("\\", "/");
}

function linkPointsToTarget(linkPath: string, canonicalTarget: string): boolean {
  try {
    const stat = lstatSync(linkPath);
    if (!stat.isSymbolicLink()) return false;
    const raw = readlinkSync(linkPath);
    return resolve(dirname(linkPath), raw) === resolve(canonicalTarget);
  } catch {
    return false;
  }
}

export function syncSkills(
  root: string,
  policy: HarnessPolicy,
  options: { dryRun?: boolean } = {},
): SyncSkillsResult {
  const dryRun = options.dryRun ?? false;
  const canonicalRoot = join(root, policy.skills.canonicalDir);
  const migrated: string[] = [];
  const linked: string[] = [];
  const conflicts: string[] = [];
  const brokenLinks: string[] = [];

  // 1. Migrate real directories sitting inside host-specific link dirs into canonicalDir.
  for (const relLinkDir of policy.skills.linkDirs) {
    const linkRoot = join(root, relLinkDir);
    for (const name of listNames(linkRoot)) {
      const entryPath = join(linkRoot, name);
      const stat = lstatSync(entryPath);
      if (stat.isSymbolicLink()) {
        if (!existsSync(entryPath)) brokenLinks.push(`${relLinkDir}/${name}`);
        continue;
      }
      if (!stat.isDirectory()) continue;
      const targetPath = join(canonicalRoot, name);
      if (existsSync(targetPath)) {
        conflicts.push(`${relLinkDir}/${name} already exists in ${policy.skills.canonicalDir}`);
        continue;
      }
      migrated.push(name);
      if (!dryRun) {
        mkdirSync(canonicalRoot, { recursive: true });
        renameSync(entryPath, targetPath);
        const relTarget = expectedLinkTarget(entryPath, targetPath);
        symlinkSync(
          process.platform === "win32" ? targetPath : relTarget,
          entryPath,
          process.platform === "win32" ? "junction" : "dir",
        );
      }
    }
  }

  // 2. Ensure every canonical skill has a valid link in every linkDir.
  const canonicalNames = listNames(canonicalRoot).filter((name) =>
    existsSync(join(canonicalRoot, name, "SKILL.md")),
  );
  for (const relLinkDir of policy.skills.linkDirs) {
    const linkRoot = join(root, relLinkDir);
    for (const name of canonicalNames) {
      const targetPath = join(canonicalRoot, name);
      const linkPath = join(linkRoot, name);
      if (linkPointsToTarget(linkPath, targetPath)) continue;
      if (existsSync(linkPath)) {
        const stat = lstatSync(linkPath);
        if (!stat.isSymbolicLink()) {
          conflicts.push(`${relLinkDir}/${name} is not a symlink`);
          continue;
        }
        if (!dryRun) unlinkSync(linkPath);
      } else {
        // Broken symlink: existsSync is false, lstatSync succeeds.
        try {
          if (lstatSync(linkPath).isSymbolicLink() && !dryRun) unlinkSync(linkPath);
        } catch {
          // Path truly absent.
        }
      }
      linked.push(`${relLinkDir}/${name}`);
      if (!dryRun) {
        mkdirSync(linkRoot, { recursive: true });
        const relTarget = expectedLinkTarget(linkPath, targetPath);
        symlinkSync(
          process.platform === "win32" ? targetPath : relTarget,
          linkPath,
          process.platform === "win32" ? "junction" : "dir",
        );
      }
    }
  }

  return { migrated, linked, conflicts, brokenLinks };
}

function readLockfile(root: string, policy: HarnessPolicy): z.infer<typeof SkillsLock> | null {
  const lockPath = join(root, policy.skills.lockfile);
  if (!existsSync(lockPath)) return null;
  return SkillsLock.parse(JSON.parse(readFileSync(lockPath, "utf8")));
}

export function inspectSkills(root: string, policy: HarnessPolicy): SkillsInspection {
  const canonicalRoot = join(root, policy.skills.canonicalDir);
  const canonicalSkills = listNames(canonicalRoot).filter((name) =>
    existsSync(join(canonicalRoot, name, "SKILL.md")),
  );
  const canonicalSet = new Set(canonicalSkills);

  const lock = readLockfile(root, policy);
  const lockSkills = lock ? Object.keys(lock.skills).sort() : [];
  const missingFromDisk = lockSkills.filter((name) => !canonicalSet.has(name));
  const emptyLockHashes = lock ? lockSkills.filter((name) => !lock.skills[name]?.computedHash) : [];

  const unmigratedDirs: string[] = [];
  const missingLinks: string[] = [];
  const brokenLinks: string[] = [];

  for (const relLinkDir of policy.skills.linkDirs) {
    const linkRoot = join(root, relLinkDir);
    for (const name of listNames(linkRoot)) {
      const entryPath = join(linkRoot, name);
      const stat = lstatSync(entryPath);
      if (stat.isSymbolicLink()) {
        if (!existsSync(entryPath)) brokenLinks.push(`${relLinkDir}/${name}`);
      } else if (stat.isDirectory()) {
        unmigratedDirs.push(`${relLinkDir}/${name}`);
      }
    }
    for (const name of canonicalSkills) {
      const targetPath = join(canonicalRoot, name);
      const linkPath = join(linkRoot, name);
      if (!linkPointsToTarget(linkPath, targetPath)) missingLinks.push(`${relLinkDir}/${name}`);
    }
  }

  const frontmatterErrors: string[] = [];
  const manualOnlySkills: string[] = [];
  for (const name of canonicalSkills) {
    const res = validateSkillFrontmatter(join(canonicalRoot, name), name);
    frontmatterErrors.push(...res.errors);
    if (res.disableModelInvocation) manualOnlySkills.push(name);
  }

  return {
    canonicalSkills,
    lockSkills,
    missingFromDisk,
    emptyLockHashes,
    unmigratedDirs,
    missingLinks,
    brokenLinks,
    frontmatterErrors,
    manualOnlySkills,
  };
}

export function bootstrapSkills(
  root: string,
  policy: HarnessPolicy,
  options: { dryRun?: boolean } = {},
): BootstrapResult {
  const dryRun = options.dryRun ?? false;
  const lock = readLockfile(root, policy);
  if (!lock) return { planned: [], installed: [], failed: [] };

  const canonicalRoot = join(root, policy.skills.canonicalDir);
  const planned: { name: string; source: string; argv: readonly string[] }[] = [];
  const installed: string[] = [];
  const failed: string[] = [];

  for (const name of Object.keys(lock.skills).sort()) {
    const entry = lock.skills[name];
    if (!entry) continue;
    if (existsSync(join(canonicalRoot, name, "SKILL.md"))) continue;
    const argv = ["bunx", "skills", "add", entry.source, "--skill", name, "-y"];
    planned.push({ name, source: entry.source, argv });
    if (dryRun) continue;
    const run = Bun.spawnSync([...argv], { cwd: root, stdout: "inherit", stderr: "inherit" });
    if (run.exitCode === 0) installed.push(name);
    else failed.push(name);
  }

  if (!dryRun) syncSkills(root, policy);
  return { planned, installed, failed };
}
