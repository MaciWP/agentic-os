import os from "node:os";
import { z } from "zod";

// The CPU and RAM a machine reports on /api/health, so the hub's status bar shows a worker's
// load from the probe it runs anyway (never the worker's /api/system: that one walks every
// process through CIM on Windows). RAM is total − free: on Windows free is the memory still
// available; on a Mac it leaves the file cache out, so the hub reads its own from /api/system.
// `ageMs`: how old the sample is, so neither side compares the other's clock.
export const Load = z
  .object({
    cpu: z.number().min(0).max(100).nullable(),
    ramUsed: z.number().int().nonnegative(),
    ramTotal: z.number().int().positive(),
    ageMs: z.number().int().nonnegative(),
  })
  .refine((l) => l.ramUsed <= l.ramTotal, "RAM used above the total");
export type Load = z.infer<typeof Load>;

export type HostTimes = { busy: number; all: number };
export type HostRead = () => { times: HostTimes; total: number; free: number };

// A sample is kept this long: a page polling the health for the server's pid gets the same
// figure, never a CPU share over a few milliseconds.
export const MIN_WINDOW_MS = 5_000;
// Past this since the last sample the CPU is unknown: an average over minutes is not "now".
export const MAX_WINDOW_MS = 120_000;

// Each core's idle and total time since boot, in ms (Bun builds the array lazily, so `.times`
// is read in the same step).
export type CpuTimes = { idle: number; total: number }[];
export const cpuTimes = (): CpuTimes =>
  os
    .cpus()
    .map(({ times: t }) => ({ idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq }));

// Every core's times summed at once.
export const readHost: HostRead = () => {
  let idle = 0;
  let all = 0;
  for (const c of cpuTimes()) {
    idle += c.idle;
    all += c.total;
  }
  return { times: { busy: all - idle, all }, total: os.totalmem(), free: os.freemem() };
};

// No timer: a sample is taken when the health is read, so a machine nobody asks does no work.
// The CPU is the busy share since the sample before; unknown on the first, after a long gap or
// when the counters went back (a reset).
export function loadSampler(read: HostRead = readHost, now: () => number = Date.now) {
  let last: { at: number; times: HostTimes; load: Omit<Load, "ageMs"> } | undefined;
  return (): Load => {
    const at = now();
    if (last && at - last.at < MIN_WINDOW_MS) return { ...last.load, ageMs: at - last.at };
    const { times, total, free } = read();
    let cpu: number | null = null;
    if (last && at - last.at <= MAX_WINDOW_MS) {
      const busy = times.busy - last.times.busy;
      const all = times.all - last.times.all;
      if (all > 0 && busy >= 0 && busy <= all) cpu = Math.round((1000 * busy) / all) / 10;
    }
    const used = Math.min(total, Math.max(0, total - free));
    last = { at, times, load: { cpu, ramUsed: Math.round(used), ramTotal: Math.round(total) } };
    return { ...last.load, ageMs: 0 };
  };
}
