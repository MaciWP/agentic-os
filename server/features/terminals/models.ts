import type { Database } from "bun:sqlite";
import { Listeners } from "../../listeners.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";
import { decorated } from "./decorated.ts";

// What only the server keeps on a terminal's row: a Claude terminal's launch model, and the
// managed agent that launched any terminal. The host's wire carries the parent only for the new
// terminal's own variables (protocol 11); this row is what the Canvas and a resume read.
export function withModels(inner: Terminals, db: Database): Terminals {
  const row = db.query<{ model: string | null; parent_id: string | null }, [string]>(
    "SELECT model, parent_id FROM terminal_sessions WHERE id = ?",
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
      ...(t.harness === "claude" && { model: r?.model ?? null }),
    };
  };
  const terminals = decorated(inner, decorate, (listener) => changes.add(listener));
  // The host writes the parent with the row; this backfills a launch whose answer timed out.
  terminals.setParent = (id, parent) => {
    if (write.run(parent, id).changes) changes.notify();
  };
  return terminals;
}
