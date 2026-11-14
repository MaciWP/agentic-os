import { z } from "zod";
import { TerminalRecord } from "./host-contract.ts";

export const ConnectionSchema = z.object({
  provider: z.enum(["atlassian", "github", "google"]),
  status: z.enum(["connected", "missing_credentials", "not_connected", "error"]),
  account: z.string().nullable(),
  detail: z.string().nullable(),
  // Jira's configured project key: the client knows a ticket key before the tickets load.
  project: z.string().optional(),
});
export type Connection = z.infer<typeof ConnectionSchema>;

// A running terminal that holds a checkout back from a fast-forward (server/features/git/
// sync.ts), as the 409 and "Update repos" name it. `working`: its agent is mid-turn; null for
// a shell or a harness that records no state.
export const TerminalInsideSchema = TerminalRecord.pick({
  id: true,
  name: true,
  harness: true,
  cwd: true,
}).extend({ working: z.boolean().nullable() });
export type TerminalInside = z.infer<typeof TerminalInsideSchema>;
