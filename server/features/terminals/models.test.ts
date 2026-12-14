import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import { realClock } from "./activity.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";
import { cleanEnv } from "./env.ts";
import { withModels } from "./models.ts";
import { TerminalManager } from "./pty.ts";

// Stands in for srt: marks the argv so a test sees which launches were wrapped.
const fakeSandbox = async (argv: string[]) => ["/usr/bin/env", "SANDBOXED=1", ...argv];

test("a Claude terminal lists with its launch model, so the page can say 'Local Claude'", async () => {
  const config = ConfigSchema.parse({
    ai: { machine: "win" },
    terminals: { shell: "/bin/sh", bins: { claude: "/usr/bin/true" } },
  });
  const db = openDb(":memory:");
  const wrapped: string[][] = [];
  const manager = new TerminalManager(
    config,
    db,
    () => Promise.resolve(cleanEnv({ PATH: "/usr/bin:/bin" }, {})),
    realClock,
    async (argv) => {
      wrapped.push(argv);
      return argv;
    },
  );
  const terminals = withModels(manager, db);
  try {
    const local = await terminals.create({ harness: "claude", location: "app", model: "local" });
    const plain = await terminals.create({ harness: "claude", location: "app" });
    const shell = await terminals.create({ harness: "shell", location: "app" });
    expect((await terminals.get(local.id))?.model).toBe("local");
    const listed = new Map((await terminals.list()).map((t) => [t.id, t.model]));
    expect(listed.get(local.id)).toBe("local");
    expect(listed.get(plain.id)).toBeNull();
    expect(listed.get(shell.id)).toBeUndefined();
    // Only the local-model launch went through the sandbox.
    expect(wrapped).toHaveLength(1);
    expect(wrapped[0]).toContain("local");
  } finally {
    await manager.stopAll(200);
  }
});

test("a lost Local Claude terminal resumes on the local model, never on the Anthropic login", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aos-local-resume-"));
  const claude = join(dir, "claude");
  writeFileSync(
    claude,
    '#!/bin/sh\necho "SANDBOXED=$SANDBOXED BASE=$ANTHROPIC_BASE_URL TOKEN=$ANTHROPIC_AUTH_TOKEN ARGS=$*"\nsleep 5\n',
  );
  chmodSync(claude, 0o755);
  const config = ConfigSchema.parse({
    port: 4999,
    ai: { machine: "win" },
    terminals: { shell: "/bin/sh", bins: { claude } },
  });
  const db = openDb(":memory:");
  const manager = new TerminalManager(
    config,
    db,
    () => Promise.resolve(cleanEnv({ PATH: "/usr/bin:/bin" }, {})),
    realClock,
    fakeSandbox,
  );
  const session = crypto.randomUUID();
  db.query(
    `INSERT INTO terminal_sessions (id, harness, location, cwd, state, started_at, resumes, model, session_id)
     VALUES ('lost-local', 'claude', 'app', '/x', 'lost', '2026-10-13T05:00:00Z', 0, 'local', ?)`,
  ).run(session);
  try {
    expect((await manager.resume("lost-local"))?.id).toBe("lost-local");
    // The fake prints once, then sits quiet: the screen holds its line.
    await manager.waitFor("lost-local", { quietMs: 300, timeoutMs: 3000 });
    const text = (await manager.read("lost-local"))?.text ?? "";
    expect(text).toContain(
      "SANDBOXED=1 BASE=http://127.0.0.1:4999/api/machines/win/ai TOKEN=local",
    );
    expect(text).toContain(`--resume ${session} --model local`);
    // A terminal on the Anthropic login is never wrapped.
    const plain = await manager.create({ harness: "claude", location: "app" });
    await manager.waitFor(plain.id, { quietMs: 300, timeoutMs: 3000 });
    expect((await manager.read(plain.id))?.text ?? "").toContain("SANDBOXED= BASE= ");
  } finally {
    await manager.stopAll(200);
    rmSync(dir, { recursive: true, force: true });
  }
});

const parentsDb = openDb(":memory:");
const row = (id: string, harness: string, model: string | null) =>
  parentsDb
    .query(
      "INSERT INTO terminal_sessions (id, harness, location, cwd, state, started_at, model) VALUES (?, ?, 'app', '/w', 'running', '2026-11-14T00:00:00Z', ?)",
    )
    .run(id, harness, model);
row("lead", "claude", "opus");
row("worker", "codex", null);
const info = (id: string, harness: string) => ({ id, harness }) as unknown as TerminalInfo;
const listed = [info("lead", "claude"), info("worker", "codex")];
const inner = {
  list: async () => listed,
  get: async (id: string) => listed.find((t) => t.id === id),
  subscribe: () => () => {},
} as unknown as Terminals;

test("a terminal names the agent that launched it, whatever its harness; only Claude gets a model", async () => {
  const terminals = withModels(inner, parentsDb);
  let changed = 0;
  terminals.subscribe(() => changed++);
  expect(await terminals.get("worker")).toMatchObject({ parent: null });

  terminals.setParent?.("worker", "lead");
  const [lead, worker] = await terminals.list();
  expect(lead).toMatchObject({ parent: null, model: "opus" });
  expect(worker).toMatchObject({ parent: "lead" });
  expect(worker).not.toHaveProperty("model");
  expect(changed).toBe(1);
});

test("the first parent sticks: a retry or another agent never moves a worker", async () => {
  const terminals = withModels(inner, parentsDb);
  terminals.setParent?.("worker", "lead");
  let changed = 0;
  terminals.subscribe(() => changed++);
  terminals.setParent?.("worker", "someone-else");
  expect(await terminals.get("worker")).toMatchObject({ parent: "lead" });
  expect(changed).toBe(0);
});
