import { expect, test } from "bun:test";
import { Load, loadSampler, MAX_WINDOW_MS, MIN_WINDOW_MS, readHost } from "./load.ts";

const GB = 1024 ** 3;

function host() {
  let busy = 0;
  let all = 0;
  let reads = 0;
  return {
    reads: () => reads,
    add: (b: number, total: number) => {
      busy += b;
      all += total;
    },
    reset: () => {
      busy = 0;
      all = 0;
    },
    read: () => {
      reads++;
      return { times: { busy, all }, total: 16 * GB, free: 4 * GB };
    },
  };
}

test("the CPU is unknown on the first sample, then the busy share since the one before", () => {
  const h = host();
  let at = 0;
  const sample = loadSampler(h.read, () => at);
  expect(sample()).toEqual({ cpu: null, ramUsed: 12 * GB, ramTotal: 16 * GB, ageMs: 0 });
  h.add(250, 1000);
  at = MIN_WINDOW_MS;
  expect(sample().cpu).toBe(25);
});

test("reads inside the window share one sample, so a burst never gets a tiny window", () => {
  const h = host();
  let at = 0;
  const sample = loadSampler(h.read, () => at);
  sample();
  at = MIN_WINDOW_MS;
  h.add(500, 1000);
  sample();
  at += 100;
  h.add(100, 100);
  expect(sample()).toMatchObject({ cpu: 50, ageMs: 100 });
  expect(h.reads()).toBe(2);
});

test("a long gap or counters that went back make the CPU unknown again", () => {
  const h = host();
  let at = 0;
  const sample = loadSampler(h.read, () => at);
  sample();
  h.add(500, 1000);
  at = MAX_WINDOW_MS + 1;
  expect(sample().cpu).toBeNull();
  h.reset();
  at += MIN_WINDOW_MS;
  expect(sample().cpu).toBeNull();
});

test("this machine's own sample passes the schema the hub parses with", () => {
  const sample = loadSampler(readHost);
  expect(Load.safeParse(sample()).success).toBe(true);
});

test("the hub refuses a figure out of range", () => {
  const ok = { cpu: 12, ramUsed: 1, ramTotal: 2, ageMs: 0 };
  expect(Load.safeParse(ok).success).toBe(true);
  expect(Load.safeParse({ ...ok, cpu: 101 }).success).toBe(false);
  expect(Load.safeParse({ ...ok, ramUsed: 3 }).success).toBe(false);
  expect(Load.safeParse({ ...ok, ramTotal: 0 }).success).toBe(false);
});
