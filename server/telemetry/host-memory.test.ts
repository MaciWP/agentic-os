import { expect, test } from "bun:test";
import { HOST_GAUGES, hostSampler } from "./index.ts";

const recorder = () => {
  const gauges: [string, number][] = [];
  const processor = { gauge: (key: string, v: number) => void gauges.push([key, v]) };
  return { gauges, processor };
};
// Lets the host check a sample started settle before the next sample.
const settle = () => Bun.sleep(0);

test.skipIf(process.platform !== "darwin")(
  "a confirmed host's footprint is a gauge in MB; no pid, or a pid that is no host, writes nothing",
  async () => {
    const { gauges, processor } = recorder();
    let pid: number | null = null;
    const hosts = new Set<number>();
    const sample = hostSampler(processor, { pid: () => pid, isHost: async (p) => hosts.has(p) });
    sample();
    // The file outlived its host and the pid is another process now.
    pid = process.pid;
    sample();
    await settle();
    sample();
    sample();
    expect(gauges).toEqual([]);
  },
);

test.skipIf(process.platform !== "darwin")(
  "a new host is sampled once confirmed and marks its start once; the first one seen marks none",
  async () => {
    const child = Bun.spawn(["sleep", "5"]);
    try {
      const { gauges, processor } = recorder();
      let pid = process.pid;
      const hosts = new Set([process.pid, child.pid]);
      const sample = hostSampler(processor, { pid: () => pid, isHost: async (p) => hosts.has(p) });
      sample(); // checks
      await settle();
      sample();
      sample();
      pid = child.pid;
      sample(); // checks
      await settle();
      sample();
      sample();
      expect(gauges.map(([k]) => k)).toEqual([
        HOST_GAUGES.footprint,
        HOST_GAUGES.footprint,
        HOST_GAUGES.start,
        HOST_GAUGES.footprint,
        HOST_GAUGES.footprint,
      ]);
      // Any live process holds some memory, and far from a GB.
      for (const [, mb] of gauges.filter(([k]) => k === HOST_GAUGES.footprint)) {
        expect(mb).toBeGreaterThan(0);
        expect(mb).toBeLessThan(1024);
      }
    } finally {
      child.kill();
    }
  },
);

test("a failed host check counts as no host", async () => {
  const { gauges, processor } = recorder();
  const sample = hostSampler(processor, {
    pid: () => process.pid,
    isHost: () => Promise.reject(new Error("ps gone")),
  });
  sample();
  await settle();
  sample();
  expect(gauges).toEqual([]);
});
