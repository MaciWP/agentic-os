import { z } from "zod";

// Processes the app can name as left behind, for the system panel to close (GET
// /api/system/orphans). `parentless`: re-parented to launchd (pid 1) over an hour ago, of a
// family the app or its agents start. `hostChildWithoutTerminal`: a child of the PTY host that
// no live terminal owns, two minutes after it started. The panel only lists; the user closes.
export const OrphanReason = z.enum(["parentless", "hostChildWithoutTerminal"]);
export type OrphanReason = z.infer<typeof OrphanReason>;

// By the executable's own name. `shell` (zsh, bash, sh, fish) only as a host child: a shell
// terminal whose entry was lost.
export const OrphanFamily = z.enum([
  "bun",
  "node",
  "codex",
  "claude",
  "chrome-headless-shell",
  "shell",
]);
export type OrphanFamily = z.infer<typeof OrphanFamily>;

export const Orphan = z.object({
  pid: z.number().int().positive(),
  // ISO, to the second (ps's lstart): with the pid, it names one process even after the pid is
  // reused, so the stop request carries it back.
  startedAt: z.iso.datetime(),
  // The executable and the names of its first arguments, never their paths or values: an
  // argument can hold a token.
  command: z.string(),
  family: OrphanFamily,
  ageS: z.number().int().nonnegative(),
  // Physical footprint as Activity Monitor shows it; null when macOS would not say.
  footprintMb: z.number().int().nonnegative().nullable(),
  reason: OrphanReason,
});
export type Orphan = z.infer<typeof Orphan>;

export const OrphansResponse = z.object({ orphans: z.array(Orphan) });
export type OrphansResponse = z.infer<typeof OrphansResponse>;

// POST /api/system/orphans/:pid/stop
export const StopOrphanBody = z.object({ startedAt: z.iso.datetime() });
export const StopOrphanResult = z.object({
  pid: z.number().int().positive(),
  // `term`: it ended on SIGTERM; `kill`: still running after 5 s, so SIGKILL.
  stoppedWith: z.enum(["term", "kill"]),
});
export type StopOrphanResult = z.infer<typeof StopOrphanResult>;

// POST /api/system/orphans/stop: several at once, each named by its pid and start as listed.
export const StopOrphansBody = z.object({
  orphans: z
    .array(z.object({ pid: z.number().int().positive(), startedAt: z.iso.datetime() }))
    .min(1)
    .max(500),
});
export type StopOrphansBody = z.infer<typeof StopOrphansBody>;
// `refused`: no orphan now, or its pid names another process, so never signalled. `failed`: the
// signal itself was refused (EPERM…), with the error.
export const StopOrphansResult = z.object({
  stopped: z.array(StopOrphanResult),
  refused: z.array(z.number().int().positive()),
  failed: z.array(z.object({ pid: z.number().int().positive(), error: z.string() })),
});
export type StopOrphansResult = z.infer<typeof StopOrphansResult>;

// A refusal: `not_orphan` (409) when it is no orphan now or the pid names another process;
// `unsupported` (501) on a machine without ps (the Windows worker).
export const OrphanError = z.object({
  error: z.enum(["bad_request", "not_orphan", "unsupported"]),
});
