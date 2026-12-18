import { describe, expect, test } from "bun:test";
import type { MachineTick } from "../machine/sampler.ts";
import { machineView } from "./machine-view.ts";

const GB = 1024 * 1024;
const tick = (over: Partial<MachineTick> = {}): MachineTick => ({
  at: Date.parse("2026-12-14T15:20:00.000Z"),
  pressure: 1,
  swapins: 0,
  busyCores: 3.256,
  cores: 8,
  groups: [
    { group: "agents", label: "claude agentic-os 1", kb: 2 * GB, cpuS: 1 },
    { group: "agents", label: "codex acme 2", kb: 1 * GB, cpuS: 1 },
    { group: "agents", label: "other", kb: 100, cpuS: 0 },
    { group: "browsers", label: "Google Chrome", kb: 4 * GB, cpuS: 1 },
  ],
  freeDiskBytes: 32e9,
  totalDiskBytes: 460e9,
  intervalS: 30,
  gap: null,
  outside: { kernelKb: 2 * GB, gpuKb: GB, compressorKb: 5 * GB, cacheKb: 3 * GB, freeKb: GB },
  costMs: 40,
  totalKb: 16 * GB,
  swap: { usedBytes: 4e9, totalBytes: 5e9 },
  load: [4.09, 4.67, 5.04],
  uptimeS: 86_400,
  procs: { total: 616, runtimes: 15 },
  battery: null,
  ...over,
});

describe("PC view", () => {
  test("the memory in parts that add up to the Mac's, apps being what the rest leaves", () => {
    const view = machineView(tick());
    expect(view?.memory.parts).toEqual([
      { part: "app", kb: 4 * GB },
      { part: "kernel", kb: 2 * GB },
      { part: "gpu", kb: GB },
      { part: "compressed", kb: 5 * GB },
      { part: "cache", kb: 3 * GB },
      { part: "free", kb: GB },
    ]);
    expect(view?.memory.parts.reduce((n, p) => n + p.kb, 0)).toBe(16 * GB);
  });

  test("who holds it by group, largest first, with each group's largest labels", () => {
    expect(machineView(tick())?.groups).toEqual([
      { group: "browsers", kb: 4 * GB, top: [{ label: "Google Chrome", kb: 4 * GB }] },
      {
        group: "agents",
        kb: 3 * GB + 100,
        top: [
          { label: "claude agentic-os 1", kb: 2 * GB },
          { label: "codex acme 2", kb: GB },
        ],
      },
    ]);
  });

  test("CPU, swap, disk and processes as measured; no tick is no view", () => {
    const view = machineView(tick());
    expect(view?.cpu).toEqual({ busyCores: 3.26, cores: 8, load: [4.09, 4.67, 5.04] });
    expect(view?.disk).toEqual({ freeBytes: 32e9, totalBytes: 460e9 });
    expect(view?.procs).toEqual({ total: 616, runtimes: 15 });
    expect(machineView(null)).toBeNull();
  });

  test("a tick without the free pages has no memory parts, never a guessed split", () => {
    const view = machineView(
      tick({ outside: { kernelKb: 1, gpuKb: 1, compressorKb: 1, cacheKb: 1 } }),
    );
    expect(view?.memory.parts).toEqual([]);
  });
});
