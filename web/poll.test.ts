import { expect, test } from "bun:test";
import { backoff, pollEvery } from "./poll.ts";

test("a failed read waits longer; a good one keeps the pace", () => {
  expect(backoff(1000, false)).toBe(1000);
  expect(backoff(1000, true)).toBe(6000);
  expect(backoff(1000, true, 3)).toBe(3000);
});

test("a failing read is polled slower until it answers again", () => {
  const every = pollEvery(3000);
  expect(every({ state: { status: "success" } })).toBe(3000);
  expect(every({ state: { status: "error" } })).toBe(18_000);
  expect(pollEvery(3000, 10)({ state: { status: "error" } })).toBe(30_000);
});
