import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { APP_ROOT, type Config, type RepoConfig } from "../../config.ts";
import { CONFIG_PATH, ConfigInvalid, editConfig } from "../../config-file.ts";
import { LaunchError } from "../../launching.ts";
import { isInside } from "../../paths.ts";
import { isRepoRoot } from "../git/status.ts";
import { GitRefusal, noTerminalInside } from "../git/sync.ts";
import type { Terminals } from "../terminals/contract.ts";

// Repos the user adds from the tree, chosen in the app's folder picker. They go into
// data/config.json as local-only repos, so they get git, worktrees and "Update repos" like
// the configured ones; the PTY host reads the file again on its next launch. Removing one only
// takes it off the list, never touches the folder.

export { CONFIG_PATH };

// A repo id from a folder name: what the config's ids look like, unique among the repos.
export function repoId(name: string, taken: string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "repo";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

// Rewrites the repos list in config.json (config-file.ts: the whole file must still parse).
async function editRepos(
  configPath: string,
  edit: (repos: unknown[]) => unknown[],
): Promise<RepoConfig[]> {
  const config = await editConfig(configPath, (raw) => ({
    ...raw,
    repos: edit(Array.isArray(raw.repos) ? raw.repos : []),
  })).catch((err: unknown) => {
    throw err instanceof ConfigInvalid ? new LaunchError(err.message) : err;
  });
  return config.repos;
}

// The running config follows the file: the server read it once at start.
const adopt = (config: Config, repos: RepoConfig[]) => {
  config.repos.splice(0, config.repos.length, ...repos);
};

export async function addRepo(
  config: Config,
  env: Record<string, string>,
  path: string,
  configPath = CONFIG_PATH,
  appRoot = APP_ROOT,
): Promise<RepoConfig> {
  if (!isAbsolute(path)) throw new GitRefusal("bad_folder", "The path must be absolute.");
  const dir = await realpath(path).catch(() => null);
  if (!dir || !(await stat(dir)).isDirectory())
    throw new GitRefusal("bad_folder", `${path} is not a folder.`);
  const bin = config.git.bin;
  if (!bin) throw new LaunchError("git.bin is not set in the profile");
  if (!(await isRepoRoot({ bin, cwd: dir, env })))
    throw new GitRefusal("not_a_repo", "The folder is not the root of a git repo.");
  // The tree files a checkout by where it sits: one inside another, the envs root or the
  // worktrees root would show twice or vanish. The app's own folder, itself, may be added:
  // the tree then shows Agentic OS as that repo.
  const app = await realpath(appRoot).catch(() => null);
  const others = [
    ...(app === dir ? [] : [{ name: "Agentic OS", path: appRoot }]),
    ...(config.envs ? [{ name: "the environments folder", path: config.envs.root }] : []),
    ...(config.worktrees ? [{ name: "the worktrees folder", path: config.worktrees.root }] : []),
    ...config.repos.map((r) => ({ name: r.id, path: r.localPath })),
  ];
  for (const o of others) {
    const other = await realpath(o.path).catch(() => null);
    if (other && (isInside(other, dir) || isInside(dir, other)))
      throw new GitRefusal("overlaps", `${dir} overlaps ${o.name}.`);
  }
  const id = repoId(
    basename(dir),
    config.repos.map((r) => r.id),
  );
  const repos = await editRepos(configPath, (list) => [...list, { id, localPath: dir }]);
  adopt(config, repos);
  return repos.find((r) => r.id === id) as RepoConfig;
}

// Only a repo added here (local-only, in no group) can leave the list from the tree.
export const removable = (r: RepoConfig) => !r.group && !r.owner;

export async function removeRepo(
  config: Config,
  terminals: Pick<Terminals, "list">,
  id: string,
  configPath = CONFIG_PATH,
): Promise<void> {
  const repo = config.repos.find((r) => r.id === id);
  if (!repo || !removable(repo))
    throw new GitRefusal("not_removable", "That repo cannot be removed from here.");
  const dir = await realpath(repo.localPath).catch(() => repo.localPath);
  await noTerminalInside(terminals, dir);
  const repos = await editRepos(configPath, (list) =>
    list.filter((r) => (r as { id?: unknown }).id !== id),
  );
  adopt(config, repos);
}
