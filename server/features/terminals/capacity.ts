import { LaunchError } from "../../launching.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";

// One pool of running terminals: a launch that would run more than `max` of the pool's own is
// refused, while the host's cap (MAX_TOTAL) holds every pool together. The user's terminals and
// the crews' are two pools (shared/terminals.ts), so a crew never takes the user's room.
// Launches of a pool go one at a time from the count to the start, so two at once never both
// pass the last place. Resume and restart reopen a terminal that already had its place and skip
// the pool; the host still counts them.
export function capped(
  inner: Terminals,
  max: number,
  // Read once per launch: which terminals are the pool's.
  pool: () => (t: TerminalInfo) => boolean,
  what: string,
  // Filled with each terminal this pool starts, for the pools to count it before its owner
  // records it (a crew's slot takes it a moment later).
  started?: Set<string>,
): Terminals {
  let queue: Promise<unknown> = Promise.resolve();
  const gate = (launch: () => Promise<TerminalInfo>): Promise<TerminalInfo> => {
    const run = queue.then(async () => {
      const mine = pool();
      const running = (await inner.list()).filter((t) => t.state === "running" && mine(t));
      if (running.length >= max) throw new LaunchError(`at most ${max} ${what} run at once`);
      const t = await launch();
      started?.add(t.id);
      return t;
    });
    queue = run.catch(() => {});
    return run;
  };
  // Everything else is the inner object's, getters included.
  return Object.create(inner, {
    create: { value: (spec: Parameters<Terminals["create"]>[0]) => gate(() => inner.create(spec)) },
    createEnv: {
      value: (...a: Parameters<Terminals["createEnv"]>) => gate(() => inner.createEnv(...a)),
    },
    runEnv: { value: (...a: Parameters<Terminals["runEnv"]>) => gate(() => inner.runEnv(...a)) },
  }) as Terminals;
}
