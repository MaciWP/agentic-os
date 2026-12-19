// The throwaway git repos every isolated run makes (scripts/e2e-isolated.ts) and puts first in
// its config, where the specs launch their shells: never in a repo of the user's.
export const E2E_REPOS = ["e2e-one", "e2e-two"] as const;
export const REPO_ONE = `repo:${E2E_REPOS[0]}`;
export const REPO_TWO = `repo:${E2E_REPOS[1]}`;
export const [NAME_ONE, NAME_TWO] = E2E_REPOS;
