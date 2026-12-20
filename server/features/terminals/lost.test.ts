import { expect, test } from "bun:test";
import { canResume, type LostTerminal } from "./lost.ts";

const row = (harness: string, sessionId: string | null): LostTerminal => ({
  id: "t1",
  harness,
  location: "local",
  ticket: null,
  sessionId,
  name: null,
  model: null,
  effort: null,
  parent: null,
  resumes: 0,
});

test("a lost agent without its session id resumes only where the CLI has a session picker", () => {
  expect(canResume(row("claude", "3ae99637-95b1-4ba8-adaf-0cb93a329ba4"))).toBe(true);
  expect(canResume(row("codex", null))).toBe(true);
  expect(canResume(row("freehand", null))).toBe(true);
  expect(canResume(row("agy", null))).toBe(false);
  expect(canResume(row("claude", null))).toBe(false);
});
