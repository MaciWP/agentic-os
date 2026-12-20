import type { Database } from "bun:sqlite";
import { LOCAL_MODEL } from "../../../shared/harness-capabilities.ts";
import { Listeners } from "../../listeners.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";
import { decorated } from "./decorated.ts";

// What only the server keeps on a terminal's row: a Claude terminal's launch model and effort,
// whether the user launched it on the local model outside the sandbox, and the managed agent that
// launched any terminal. The host's wire carries the parent only for the new
// terminal's own variables (protocol 11); this row is what the Canvas and a resume read.
export function withModels(inner: Terminals, db: Database): Terminals {
  const row = db.query<
    { model: string | null; effort: string | null; parent_id: string | null; unsandboxed: number },
    [string]
  >("SELECT model, effort, parent_id, unsandboxed FROM terminal_sessions WHERE id = ?");
  const writeLaunch = db.query<unknown, [string | null, string | null, string]>(
    "UPDATE terminal_sessions SET model = ?, effort = ? WHERE id = ?",
  );
  const write = db.query<unknown, [string, string]>(
    "UPDATE terminal_sessions SET parent_id = ? WHERE id = ? AND parent_id IS NULL",
  );
  const changes = new Listeners();
  const decorate = (t: TerminalInfo): TerminalInfo => {
    const r = row.get(t.id);
    return {
      ...t,
      parent: r?.parent_id ?? null,
      ...(t.harness === "claude" && { model: r?.model ?? null, effort: r?.effort ?? null }),
      ...(t.harness === "claude" &&
        r?.model === LOCAL_MODEL &&
        r.unsandboxed === 1 && { unsandboxed: true }),
    };
  };
  const terminals = decorated(inner, decorate, (listener) => changes.add(listener));
  // The host writes the parent with the row; this backfills a launch whose answer timed out.
  terminals.setParent = (id, parent) => {
    if (write.run(parent, id).changes) changes.notify();
  };
  // The host reads the row when it starts the terminal again, so the pick outlives a restart
  // and a hibernation.
  terminals.setLaunch = (id, { model, effort }) => {
    if (writeLaunch.run(model, effort, id).changes) changes.notify();
  };
  return terminals;
}
