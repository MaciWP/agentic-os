import { expect, test } from "bun:test";
import { LaunchError } from "../../launching.ts";
import { capped } from "./capacity.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";

// A host that starts every launch after a tick, as the real one awaits its env.
function host(running: { id: string }[]) {
  const list = [...running];
  let n = 0;
  const start = async () => {
    await Bun.sleep(1);
    const t = { id: `new-${n++}`, state: "running" } as TerminalInfo;
    list.push(t);
    return t;
  };
  return {
    get env() {
      return Promise.resolve({ PATH: "/bin" });
    },
    list: async () => list.map((t) => ({ state: "running", ...t }) as TerminalInfo),
    create: start,
    createEnv: start,
    runEnv: start,
  } as unknown as Terminals;
}

test("a full pool refuses one more; the other pool's terminals never count", async () => {
  const inner = host([{ id: "crew-1" }, { id: "crew-2" }, { id: "user-1" }]);
  const crew = new Set(["crew-1", "crew-2"]);
  const user = capped(inner, 2, () => (t) => !crew.has(t.id), "terminals");
  await user.create({ harness: "shell", location: "app" });
  await expect(user.create({ harness: "shell", location: "app" })).rejects.toBeInstanceOf(
    LaunchError,
  );
  await expect(user.runEnv({} as never)).rejects.toThrow("at most 2 terminals run at once");
  // The rest is the inner object's, getters included.
  expect(await user.env).toEqual({ PATH: "/bin" });
});

test("launches at once go one by one, so they never pass the last place together", async () => {
  const user = capped(host([]), 3, () => () => true, "terminals");
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, () => user.create({ harness: "shell", location: "app" })),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
  expect(results.filter((r) => r.status === "rejected")).toHaveLength(2);
});

test("a pool notes each terminal it starts, before its owner records it", async () => {
  const started = new Set<string>();
  const crew = capped(host([]), 5, () => () => true, "crew terminals", started);
  const t = await crew.create({ harness: "shell", location: "app" });
  expect([...started]).toEqual([t.id]);
});
