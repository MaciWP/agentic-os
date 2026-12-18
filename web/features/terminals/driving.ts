import { createStore, useStore } from "../../store.ts";

// What the reader is doing to a terminal over several steps: a restart with another model, a
// walk through the permission modes, a command of Claude's own and the wait for its answer.
// One at a time per terminal: keys of two of them mixed would land on the wrong screen. Send
// waits for a drive to end (composer.tsx). Left outside on purpose: Interrupt and the answer to
// a permission, which must reach the agent at any time, and the tile's own Restart and Code
// Mode, which replace the session a drive works on.
export type Drive = "model" | "mode" | "command";
const held = createStore<ReadonlyMap<string, Drive>>(new Map());

export const useDriving = (id: string) => useStore(held).get(id);

// Runs `work` holding the terminal, or says which drive holds it and runs nothing.
export async function drive<T>(
  id: string,
  kind: Drive,
  work: () => Promise<T>,
): Promise<{ ran: true; value: T } | { ran: false; by: Drive }> {
  const by = held.get().get(id);
  if (by) return { ran: false, by };
  held.update((m) => new Map(m).set(id, kind));
  try {
    return { ran: true, value: await work() };
  } finally {
    held.update((m) => {
      const next = new Map(m);
      next.delete(id);
      return next;
    });
  }
}
