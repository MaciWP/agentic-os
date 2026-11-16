import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../app.ts";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import type { GithubClient } from "../github/prs.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";
import { AttachTokens } from "./ws-guard.ts";

// POST /api/terminals records who launched a terminal: the running managed agent named by
// x-aos-agent-id, on a first launch and on a retry of the same requestId.
const dir = mkdtempSync(join(tmpdir(), "aos-parent-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const info = (id: string, over: Partial<TerminalInfo> = {}) =>
  ({ id, harness: "claude", cwd: "/work", state: "running", ...over }) as TerminalInfo;
const list = [info("lead"), info("sh", { harness: "shell" })];
const parents: [string, string][] = [];
const specParents: (string | undefined)[] = [];
const launched = new Map<string, { fingerprint: string; terminal: TerminalInfo }>();
let next = 0;
const terminals = {
  subscribe: () => () => {},
  list: () => list,
  get: (id: string) => list.find((t) => t.id === id),
  create: async (spec: { requestId?: string; requestFingerprint: string; parent?: string }) => {
    specParents.push(spec.parent);
    const terminal = info(`new-${++next}`, { harness: "shell" });
    if (spec.requestId)
      launched.set(spec.requestId, { fingerprint: spec.requestFingerprint, terminal });
    return terminal;
  },
  launchStatus: async (id: string) => launched.get(id),
  setParent: (id: string, parent: string) => parents.push([id, parent]),
} as unknown as Terminals;
const app = createApp({
  config: ConfigSchema.parse({ repos: [] }),
  db: openDb(":memory:"),
  terminals,
  tokens: new AttachTokens(),
  github: {} as GithubClient,
  memoryRoots: { home: join(dir, "home"), dataDir: join(dir, "data"), repos: [] },
  pastesDir: join(dir, "pastes"),
});
const launch = (body: object, agent?: string) =>
  app.request("/api/terminals", {
    method: "POST",
    headers: {
      host: "127.0.0.1:4317",
      origin: "http://127.0.0.1:4317",
      "content-type": "application/json",
      ...(agent !== undefined && { "x-aos-agent-id": agent }),
    },
    body: JSON.stringify({ harness: "shell", location: "app", ...body }),
  });

test("a launch from a running agent records it as the parent; anything else records none", async () => {
  parents.length = 0;
  specParents.length = 0;
  expect((await launch({}, "lead")).status).toBe(201);
  expect(parents).toEqual([["new-1", "lead"]]);
  for (const agent of [undefined, "", "sh", "ghost"])
    expect((await launch({}, agent)).status).toBe(201);
  expect(parents).toEqual([["new-1", "lead"]]);
  // The host gets it too, for the worker's own variables (terminalEnv).
  expect(specParents).toEqual(["lead", undefined, undefined, undefined, undefined]);
});

test("a retry of the same request records the parent on the terminal the first try made", async () => {
  parents.length = 0;
  const body = { requestId: crypto.randomUUID() };
  const first = await launch(body);
  expect(first.status).toBe(201);
  const { terminal } = (await first.json()) as { terminal: TerminalInfo };
  expect(parents).toEqual([]);
  expect((await launch(body, "lead")).status).toBe(200);
  expect(parents).toEqual([[terminal.id, "lead"]]);
});
