import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_DIR, migrate } from "../../db.ts";

const HIBERNATE = "021_terminal_hibernate.sql";
const dir = mkdtempSync(join(tmpdir(), "aos-mig-021-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("021 adds the hibernation columns and marks only open agent sessions as at rest", () => {
  // The real migrations before 021, so the rows below meet the schema 021 runs on.
  for (const f of readdirSync(MIGRATIONS_DIR).filter(
    (f) => /^\d{3}_.*\.sql$/.test(f) && f < HIBERNATE,
  ))
    copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
  const db = new Database(":memory:");
  migrate(db, dir);
  const add = db.query(
    "INSERT INTO terminal_sessions (id, harness, location, cwd, state, started_at, session_id) VALUES (?, 'claude', 'app', '/w', ?, '2026-12-01T10:00:00Z', ?)",
  );
  add.run("open", "running", "s1");
  add.run("shell", "running", null);
  add.run("exited", "exited", "s2");
  add.run("failed", "failed", "s3");
  add.run("lost", "lost", "s4");

  copyFileSync(join(MIGRATIONS_DIR, HIBERNATE), join(dir, HIBERNATE));
  expect(migrate(db, dir)).toEqual([HIBERNATE]);

  const columns = db
    .query<{ name: string }, []>("PRAGMA table_info(terminal_sessions)")
    .all()
    .map((c) => c.name);
  expect(columns).toContain("hibernated_at");
  expect(columns).toContain("rest_since");
  const rows = db
    .query<{ id: string; rest_since: string | null; hibernated_at: string | null }, []>(
      "SELECT id, rest_since, hibernated_at FROM terminal_sessions ORDER BY id",
    )
    .all();
  const rest = Object.fromEntries(rows.map((r) => [r.id, r.rest_since]));
  // Only the running agent with a session can come back hibernated; a shell has nothing to resume.
  expect(rest.open).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  expect([rest.shell, rest.exited, rest.failed, rest.lost]).toEqual([null, null, null, null]);
  expect(rows.every((r) => r.hibernated_at === null)).toBe(true);
});
