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
    '#!/bin/sh\necho "SANDBOXED=$SANDBOXED BASE=$ANTHROPIC_BASE_URL TOKEN=$ANTHROPIC_AUTH_TOKEN GH=$GH_TOKEN ARGS=$*"\nsleep 5\n',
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
    () => Promise.resolve(cleanEnv({ PATH: "/usr/bin:/bin", GH_TOKEN: "login-token" }, {})),
    realClock,
    fakeSandbox,
    async () => true,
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
      "SANDBOXED=1 BASE=http://127.0.0.1:4999/api/machines/win/ai TOKEN=local GH= ",
    );
    expect(text).toContain(`--resume ${session} --model local`);
    // A terminal on the Anthropic login is never wrapped.
    const plain = await manager.create({ harness: "claude", location: "app" });
    await manager.waitFor(plain.id, { quietMs: 300, timeoutMs: 3000 });
    // It keeps the login environment; the sandboxed one above did not get the token.
    expect((await manager.read(plain.id))?.text ?? "").toContain("SANDBOXED= BASE= ");
    expect((await manager.read(plain.id))?.text ?? "").toContain("GH=login-token");
  } finally {
    await manager.stopAll(200);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a session Claude never wrote (no message yet) comes back as a new one, not a failed resume", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aos-unwritten-"));
  const claude = join(dir, "claude");
  writeFileSync(claude, '#!/bin/sh\necho "ARGS=$*"\nsleep 5\n');
  chmodSync(claude, 0o755);
  const config = ConfigSchema.parse({
    ai: { machine: "win" },
    terminals: { shell: "/bin/sh", bins: { claude } },
  });
  const db = openDb(":memory:");
  const written = crypto.randomUUID();
  const asked: string[] = [];
  const manager = new TerminalManager(
    config,
    db,
    () => Promise.resolve(cleanEnv({ PATH: "/usr/bin:/bin" }, {})),
    realClock,
    fakeSandbox,
    async (id) => {
      asked.push(id);
      return id === written;
    },
  );
  const empty = crypto.randomUUID();
  const insert = db.query(
    `INSERT INTO terminal_sessions (id, harness, location, cwd, state, started_at, resumes, model, session_id)
     VALUES (?, 'claude', 'app', '/x', 'lost', '2026-10-13T05:00:00Z', 0, 'local', ?)`,
  );
  insert.run("never-written", empty);
  insert.run("written", written);
  const args = async (id: string) => {
    await manager.waitFor(id, { quietMs: 300, timeoutMs: 3000 });
    return /ARGS=.*/.exec((await manager.read(id))?.text ?? "")?.[0] ?? "";
  };
  try {
    expect((await manager.resume("never-written"))?.state).toBe("running");
    const fresh = await args("never-written");
    expect(fresh).toContain("--dangerously-skip-permissions");
    expect(fresh).not.toContain("--resume");
    expect((await manager.resume("written"))?.state).toBe("running");
    expect(await args("written")).toContain(`--resume ${written}`);
    expect(asked).toEqual([empty, written]);
  } finally {
    await manager.stopAll(200);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a Local Claude launched without the sandbox starts, lists and comes back unsandboxed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aos-local-free-"));
  const claude = join(dir, "claude");
  writeFileSync(
    claude,
    '#!/bin/sh\necho "SANDBOXED=$SANDBOXED BASE=$ANTHROPIC_BASE_URL"\nsleep 5\n',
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
    async () => true,
  );
  const terminals = withModels(manager, db);
  try {
    // Only the local model takes the pick; the host checks it again.
    await expect(
      terminals.create({ harness: "claude", location: "app", unsandboxed: true }),
    ).rejects.toThrow("only the local model");
    const free = await terminals.create({
      harness: "claude",
      location: "app",
      model: "local",
      unsandboxed: true,
    });
    const boxed = await terminals.create({ harness: "claude", location: "app", model: "local" });
    await manager.waitFor(free.id, { quietMs: 300, timeoutMs: 3000 });
    // Still on the local model, just not wrapped.
    expect((await manager.read(free.id))?.text ?? "").toContain(
      "SANDBOXED= BASE=http://127.0.0.1:4999/api/machines/win/ai",
    );
    expect(await terminals.get(free.id)).toMatchObject({ model: "local", unsandboxed: true });
    expect(await terminals.get(boxed.id)).not.toHaveProperty("unsandboxed");
    // A sandboxed one in the app's own folder could not come back, so it is never hibernated;
    // the unsandboxed one can.
    db.query("UPDATE terminal_sessions SET session_id = ? WHERE id IN (?, ?)").run(
      crypto.randomUUID(),
      free.id,
      boxed.id,
    );
    expect(manager.hibernate(boxed.id)).toBe(false);
    expect(manager.hibernate(free.id)).toBe(true);
    await manager.waitFor(free.id, { timeoutMs: 3000 }).catch(() => {});
    // Its wake reads the row: unsandboxed again.
    await manager.resume(free.id);
    await manager.waitFor(free.id, { quietMs: 300, timeoutMs: 3000 });
    expect((await manager.read(free.id))?.text ?? "").toContain("SANDBOXED= BASE=http");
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

test("a model and effort picked later are the row's: listed at once, and what a resume launches with", async () => {
  const terminals = withModels(inner, parentsDb);
  let changed = 0;
  terminals.subscribe(() => changed++);
  expect(await terminals.get("lead")).toMatchObject({ model: "opus", effort: null });

  terminals.setLaunch?.("lead", { model: "sonnet", effort: "low" });
  expect(await terminals.get("lead")).toMatchObject({ model: "sonnet", effort: "low" });
  expect(
    parentsDb.query("SELECT model, effort FROM terminal_sessions WHERE id = 'lead'").get(),
  ).toEqual({ model: "sonnet", effort: "low" });
  expect(changed).toBe(1);
  // No such terminal: nothing written, nobody told.
  terminals.setLaunch?.("gone", { model: "haiku", effort: null });
  expect(changed).toBe(1);
  expect(await terminals.get("worker")).not.toHaveProperty("effort");
});
