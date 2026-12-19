import type { Database } from "bun:sqlite";
import { z } from "zod";
import { ModelSchema } from "../../../shared/harness-capabilities.ts";
import { EffortSchema, HarnessSchema } from "./harness.ts";

// A crash-loop guard, not a lifetime limit: a session is resumed on its own at most this many
// times in a row, so a host that keeps dying cannot relaunch it forever. One that ran for
// STABLE_MS before it was lost starts counting again.
export const MAX_RESUMES = 3;
export const STABLE_MS = 10 * 60_000;

export type LostTerminal = {
  id: string;
  harness: string;
  location: string;
  ticket: string | null;
  sessionId: string | null;
  name: string | null;
  model: string | null;
  effort: string | null;
  parent: string | null;
  resumes: number;
  // 1 when the user launched it on the local model outside the sandbox (migration 023).
  unsandboxed?: number;
  // Set by markLost on a session that was at rest: it comes back hibernated, not reopened.
  hibernatedAt?: string | null;
};

const LOST_COLUMNS =
  "id, harness, location, ticket, session_id AS sessionId, name, model, effort, parent_id AS parent, resumes, unsandboxed";

// PTYs die with the process that owns them. Only that process (the PTY host) calls this,
// at its start: whatever was still running before it is lost. Returns what it marked.
export function markLost(db: Database): LostTerminal[] {
  return db
    .query<LostTerminal, [string, number]>(
      `UPDATE terminal_sessions SET state = 'lost', ended_at = ?1,
         resumes = CASE WHEN (julianday(?1) - julianday(started_at)) * 86400000 >= ?2
                   THEN 0 ELSE resumes END,
         hibernated_at = CASE WHEN rest_since IS NOT NULL AND session_id IS NOT NULL
                         THEN ?1 ELSE NULL END
       WHERE state = 'running'
       RETURNING ${LOST_COLUMNS}, hibernated_at AS hibernatedAt`,
    )
    .all(new Date().toISOString(), STABLE_MS);
}

// The rows the host shows again at its start with no process: the hibernated ones.
export type HibernatedRow = {
  id: string;
  harness: string;
  location: string;
  cwd: string;
  ticket: string | null;
  name: string | null;
  startedAt: string;
  hibernatedAt: string;
};
export function hibernatedRows(db: Database): HibernatedRow[] {
  return db
    .query<HibernatedRow, []>(
      `SELECT id, harness, location, cwd, ticket, name, started_at AS startedAt,
              hibernated_at AS hibernatedAt
       FROM terminal_sessions
       WHERE state = 'lost' AND hibernated_at IS NOT NULL AND session_id IS NOT NULL`,
    )
    .all();
}

// One row in a given state: lost for a manual resume, running for a restart.
export function lostRow(
  db: Database,
  id: string,
  state: "lost" | "running" | "exited" = "lost",
): LostTerminal | null {
  return db
    .query<LostTerminal, [string, string]>(
      `SELECT ${LOST_COLUMNS} FROM terminal_sessions WHERE id = ? AND state = ?`,
    )
    .get(id, state);
}

// Whether "Resume" can bring a lost row back: an agent with a session, or a Codex or FreeHand.
export const canResume = (row: LostTerminal) => ResumeRow.safeParse({ ...row, resumes: 0 }).success;

// What a row needs to start a new session in it (a Code Mode restart): no session id. The row
// is read back from the database, so every field is checked again.
export const RelaunchRow = z.object({
  id: z.string().min(1),
  harness: HarnessSchema.exclude(["shell"]),
  location: z.string().min(1),
  ticket: z.string().nullable(),
  sessionId: z.string().min(1).nullable(),
  name: z.string().nullable(),
  model: ModelSchema.nullable().catch(null),
  effort: EffortSchema.nullable().catch(null),
  // The managed agent that launched it: a resumed worker stays a worker.
  parent: z.string().min(1).nullable().catch(null),
  // Anything but 1 starts it sandboxed: the safe side.
  unsandboxed: z
    .number()
    .transform((n) => n === 1)
    .catch(false),
  resumes: z
    .number()
    .int()
    .max(MAX_RESUMES - 1),
});
// What may be resumed of a lost row: an agent with its session id, under the resume cap. A
// Codex or FreeHand without one comes back on its session picker.
export const ResumeRow = RelaunchRow.refine(
  (r) => r.sessionId !== null || r.harness === "codex" || r.harness === "freehand",
);

// Every terminal row and whether it is open: running, or lost (a lost agent can be resumed by
// hand, hibernated or not). Read only: the host owns these rows.
export function terminalsOpen(db: Database): { id: string; open: boolean }[] {
  return db
    .query<{ id: string; open: number }, []>(
      "SELECT id, state IN ('running','lost') AS open FROM terminal_sessions",
    )
    .all()
    .map((r) => ({ id: r.id, open: r.open === 1 }));
}
