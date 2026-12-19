import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseLstart } from "../server/features/sessions/scan.ts";
import { pausedByGuard } from "./busy.ts";

const dir = mkdtempSync(join(tmpdir(), "aos-busy-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ps = (pid: number, field: string) =>
  Bun.spawnSync(["/bin/ps", "-o", `${field}=`, "-p", `${pid}`], { env: { LC_ALL: "C", TZ: "UTC" } })
    .stdout.toString()
    .trim();
const startedAt = (pid: number) => new Date(parseLstart(ps(pid, "lstart")) ?? 0).toISOString();
// One entry as the guard writes it.
const entry = (label: string, pid: number, at = startedAt(pid)) => ({
  key: `${pid}:${at}`,
  label,
  pausedAt: new Date().toISOString(),
  mb: 900,
  owner: null,
  procs: [{ pid, startedAt: at }],
});

test("reads what the guard wrote, and a missing or broken file holds nothing", async () => {
  const file = join(dir, "memory-guard.json");
  expect(pausedByGuard(file)).toEqual([]);
  writeFileSync(file, "{ half");
  expect(pausedByGuard(file)).toEqual([]);
  // A process really stopped, as the guard leaves one.
  const held = Bun.spawn(["/bin/sleep", "30"]);
  try {
    process.kill(held.pid, "SIGSTOP");
    // Bounded: a test cut by its timeout would skip the kill below and leave it stopped.
    for (let i = 0; !ps(held.pid, "state").startsWith("T"); i++) {
      if (i > 100) throw new Error("the sleep never stopped");
      await Bun.sleep(10);
    }
    writeFileSync(file, JSON.stringify([entry("lead: bun", held.pid)]));
    expect(pausedByGuard(file)).toEqual(["lead: bun"]);
    // A list left behind by a reboot holds nothing: its pids are gone, belong by now to a
    // process that runs (this one), or to a stopped one that started at another time.
    const gone = Bun.spawn(["/usr/bin/true"]);
    await gone.exited;
    const stale = [
      entry("gone: tsc", gone.pid, new Date(0).toISOString()),
      entry("reused: node", process.pid),
      entry("other: bun", held.pid, new Date(0).toISOString()),
    ];
    writeFileSync(file, JSON.stringify([...stale, entry("lead: bun", held.pid)]));
    expect(pausedByGuard(file)).toEqual(["lead: bun"]);
    writeFileSync(file, JSON.stringify(stale));
    expect(pausedByGuard(file)).toEqual([]);
  } finally {
    held.kill("SIGKILL");
  }
});
