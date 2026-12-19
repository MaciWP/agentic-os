import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import { cleanEnv } from "./env.ts";
import { hibernatedRows, markLost } from "./lost.ts";
import { MAX_KEPT, TerminalManager } from "./pty.ts";

const dir = mkdtempSync(join(tmpdir(), "aos-hibernate-"));
// An agent that stays up until it is stopped, whatever its arguments.
const agent = join(dir, "agent");
writeFileSync(agent, "#!/bin/sh\nexec sleep 30\n");
chmodSync(agent, 0o755);
const config = ConfigSchema.parse({
  terminals: { shell: "/bin/sh", bins: { codex: agent, claude: agent } },
});
const SID = "0f0e0d0c-0b0a-4908-8706-050403020100";

const managers: TerminalManager[] = [];
const host = (db = openDb(":memory:")) => {
  const manager = new TerminalManager(
    config,
    db,
    () => Promise.resolve(cleanEnv({ PATH: "/usr/bin:/bin" }, {})),
    undefined,
    undefined,
    // Its sessions count as written: the real ~/.claude is never read.
    async () => true,
  );
  managers.push(manager);
  return { db, manager };
};
afterAll(async () => {
  for (const m of managers) await m.stopAll(200);
  rmSync(dir, { recursive: true, force: true });
});

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(25);
  expect(ok()).toBe(true);
};
const row = (db: ReturnType<typeof openDb>, id: string) =>
  db
    .query<{ state: string; hibernated: string | null; rest: string | null }, [string]>(
      "SELECT state, hibernated_at AS hibernated, rest_since AS rest FROM terminal_sessions WHERE id = ?",
    )
    .get(id);

// A Codex agent whose rollout was linked: hibernation keeps only what a session id brings back.
async function linkedAgent(
  manager: ReturnType<typeof host>["manager"],
  db: ReturnType<typeof host>["db"],
) {
  const made = await manager.create({ harness: "codex", location: "app" });
  db.query("UPDATE terminal_sessions SET session_id = ? WHERE id = ?").run(SID, made.id);
  return made;
}

describe("hibernation in the PTY host", () => {
  test("an agent is stopped and stays in the list as hibernated; resume brings it back in the same row", async () => {
    const { db, manager } = host();
    const { id, pid } = await linkedAgent(manager, db);
    db.query("UPDATE terminal_sessions SET rest_since = '2026-12-06T08:00:00Z' WHERE id = ?").run(
      id,
    );
    expect(manager.hibernate(id)).toBe(true);
    await until(() => manager.get(id)?.state === "hibernated");
    expect(manager.get(id)?.pid).toBeNull();
    expect(Bun.spawnSync(["kill", "-0", String(pid)]).exitCode).not.toBe(0);
    expect(row(db, id)).toMatchObject({ state: "lost", hibernated: expect.any(String) });
    // Not running any more: a second call stops nothing.
    expect(manager.hibernate(id)).toBe(false);

    const back = await manager.resume(id);
    expect(back).toMatchObject({ id, state: "running" });
    expect(row(db, id)).toEqual({ state: "running", hibernated: null, rest: null });
  });

  test("input that arrived after the caller read the list keeps the agent awake", async () => {
    const { db, manager } = host();
    const { id } = await linkedAgent(manager, db);
    expect(manager.write(id, "x")).toBe(true);
    expect(manager.hibernate(id, 60_000)).toBe(false);
    expect(manager.get(id)?.state).toBe("running");
    expect(manager.hibernate(id)).toBe(true);
  });

  test("what cannot come back is not hibernated: a shell keeps running", async () => {
    const { manager } = host();
    const { id } = await manager.create({ harness: "shell", location: "app" });
    expect(manager.hibernate(id)).toBe(false);
    expect(manager.get(id)?.state).toBe("running");
    expect(manager.hibernate("nope")).toBe(false);
  });

  test("an agent without a session id is not hibernated: a host restart would lose it", async () => {
    const { manager } = host();
    const { id } = await manager.create({ harness: "codex", location: "app" });
    expect(manager.hibernate(id)).toBe(false);
    expect(manager.get(id)?.state).toBe("running");
  });

  test("a hibernated terminal is never evicted by new ones, and removing it forgets the hibernation", async () => {
    const { db, manager } = host();
    const { id } = await linkedAgent(manager, db);
    manager.hibernate(id);
    await until(() => manager.get(id)?.state === "hibernated");
    for (let i = 0; i < MAX_KEPT + 2; i++) {
      const shell = await manager.create({ harness: "shell", location: "app" });
      manager.stop(shell.id);
      await until(() => manager.get(shell.id)?.state !== "running");
    }
    expect(manager.get(id)?.state).toBe("hibernated");
    expect(manager.list().filter((t) => t.state === "exited").length).toBeLessThanOrEqual(MAX_KEPT);
    // A wake already on its way when the terminal is removed finds no row to claim.
    const waking = manager.resume(id);
    expect(manager.remove(id)).toBe(true);
    expect(row(db, id)).toMatchObject({ state: "exited", hibernated: null });
    expect(await waking).toBeUndefined();
    expect(manager.get(id)).toBeUndefined();
  });

  test("at its start the host reopens what was working and brings back hibernated what was at rest", async () => {
    const db = openDb(":memory:");
    const insert = db.query(
      `INSERT INTO terminal_sessions (id, harness, location, cwd, state, started_at, resumes, session_id, rest_since, hibernated_at)
       VALUES (?, 'claude', 'app', '/x', ?, '2026-12-06T07:00:00Z', 0, ?, ?, ?)`,
    );
    insert.run("working", "running", SID, null, null);
    insert.run("resting", "running", SID, "2026-12-06T08:00:00Z", null);
    // At rest but with no session to come back to: lost as before.
    insert.run("no-session", "running", null, "2026-12-06T08:00:00Z", null);
    insert.run("asleep", "lost", SID, null, "2026-12-06T08:30:00Z");

    const lost = markLost(db);
    const reopen = lost.filter((r) => !r.hibernatedAt).map((r) => r.id);
    expect(reopen.sort()).toEqual(["no-session", "working"]);
    expect(
      hibernatedRows(db)
        .map((r) => r.id)
        .sort(),
    ).toEqual(["asleep", "resting"]);

    const { manager } = host(db);
    manager.restore(hibernatedRows(db));
    expect(manager.list().map((t) => [t.id, t.state])).toEqual([
      ["resting", "hibernated"],
      ["asleep", "hibernated"],
    ]);
    // No screen yet, but there: a send reads it to know it must wake it.
    expect(await manager.read("asleep", 1)).toEqual({ text: "", seq: 0, state: "hibernated" });
    const woken = await manager.resume("resting");
    expect(woken).toMatchObject({ id: "resting", state: "running", harness: "claude" });
    expect(row(db, "resting")).toEqual({ state: "running", hibernated: null, rest: null });
    expect(manager.list().filter((t) => t.id === "resting")).toHaveLength(1);
  });
});
