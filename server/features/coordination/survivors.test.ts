import { expect, test } from "bun:test";
import type { Proc } from "../system/orphans.ts";
import { earlierAlive } from "./survivors.ts";

const STARTED = "2026-12-05T16:06:26.664Z";
const proc = (pid: number, ppid: number, at: string, exe: string): Proc => ({
  pid,
  ppid,
  startedAt: new Date(at),
  exe,
});
const leader = proc(10, 1, "2026-12-05T16:06:26Z", "claude --resume x AOS_AGENT_ID=a HOME=/u");

test("the current generation's own processes leave nothing earlier alive", () => {
  const procs = [
    leader,
    // A daemon in its own group, child of the leader, that started in the leader's second.
    proc(11, 10, "2026-12-05T16:06:26Z", "git fsmonitor--daemon run AOS_AGENT_ID=a"),
    proc(12, 11, "2026-12-05T16:07:00Z", "git AOS_AGENT_ID=a"),
    // Reparented to launchd, but started after the leader.
    proc(13, 1, "2026-12-05T16:06:27Z", "bun watch AOS_AGENT_ID=a"),
    // Another agent's, and one whose id only starts the same.
    proc(20, 1, "2026-12-05T15:00:00Z", "codex AOS_AGENT_ID=b"),
    proc(21, 1, "2026-12-05T15:00:00Z", "codex AOS_AGENT_ID=ab"),
  ];
  expect(earlierAlive(procs, "a", 10, STARTED)).toBe(false);
});

test("a process of the owner from before the leader, outside its tree, is an earlier generation", () => {
  const old = proc(7, 1, "2026-12-05T15:59:00Z", "node server.js AOS_AGENT_ID=a");
  expect(earlierAlive([leader, old], "a", 10, STARTED)).toBe(true);
  // lstart has whole seconds: the leader's own second counts as earlier when not in its tree.
  const same = proc(8, 1, "2026-12-05T16:06:26Z", "node AOS_AGENT_ID=a");
  expect(earlierAlive([leader, same], "a", 10, STARTED)).toBe(true);
});

test("fails closed when the leader is not among the owner's processes", () => {
  expect(earlierAlive([], "a", 10, STARTED)).toBe(true);
  // The leader's pid seen, but without the owner's id: ps could not read its environment.
  expect(earlierAlive([proc(10, 1, "2026-12-05T16:06:26Z", "claude")], "a", 10, STARTED)).toBe(
    true,
  );
});
