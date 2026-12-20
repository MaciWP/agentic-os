import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeSources, withAgent } from "./sources.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "aos-sources-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("the listing names a subagent's meta file without opening it; withAgent reads its type", async () => {
  const sub = join(home, ".claude", "projects", "-w", "s-1", "subagents");
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, "agent-a1.jsonl"), "");
  writeFileSync(join(sub, "agent-a1.meta.json"), JSON.stringify({ agentType: "Explore" }));
  writeFileSync(join(sub, "agent-a2.jsonl"), "");

  const listed = (await claudeSources(home)).sort((a, b) => a.path.localeCompare(b.path));
  expect(listed.map(({ agent, meta }) => ({ agent, meta }))).toEqual([
    { agent: undefined, meta: join(sub, "agent-a1.meta.json") },
    { agent: undefined, meta: join(sub, "agent-a2.meta.json") },
  ]);
  expect(await Promise.all(listed.map(async (s) => (await withAgent(s)).agent))).toEqual([
    "Explore",
    "subagent",
  ]);
});

test("a main transcript has no meta file and withAgent leaves it as it is", async () => {
  const dir = join(home, ".claude", "projects", "-w");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "s-1.jsonl"), "");
  const [main] = await claudeSources(home);
  expect(main && (await withAgent(main))).toEqual({
    path: join(dir, "s-1.jsonl"),
    harness: "claude",
    sessionId: "s-1",
  });
});
