import type { MachineView, MemoryPart, UserGroup } from "../../../shared/machine-view.ts";
import type { MachineTick } from "../machine/sampler.ts";

// Labels kept per group in the PC panel: the rest of the group is its total.
const TOP_LABELS = 3;

// The sampler's last tick as the PC panel shows it; null when there is none (the sampler runs
// only on macOS, and a tick older than its STALE_MS is none).
export function machineView(t: MachineTick | null): MachineView | null {
  if (t === null) return null;
  const totalKb = t.totalKb ?? 0;
  const o = t.outside;
  const parts: { part: MemoryPart; kb: number }[] = [];
  if (o && totalKb > 0 && o.freeKb !== undefined) {
    const held = o.kernelKb + o.gpuKb + o.compressorKb + o.cacheKb + o.freeKb;
    parts.push(
      { part: "app", kb: Math.max(0, totalKb - held) },
      { part: "kernel", kb: o.kernelKb },
      { part: "gpu", kb: o.gpuKb },
      { part: "compressed", kb: o.compressorKb },
      { part: "cache", kb: o.cacheKb },
      { part: "free", kb: o.freeKb },
    );
  }
  const byGroup = new Map<UserGroup, { kb: number; labels: { label: string; kb: number }[] }>();
  for (const g of t.groups) {
    const entry = byGroup.get(g.group) ?? { kb: 0, labels: [] };
    entry.kb += g.kb;
    if (g.label !== "other") entry.labels.push({ label: g.label, kb: g.kb });
    byGroup.set(g.group, entry);
  }
  const groups = [...byGroup.entries()]
    .map(([group, e]) => ({
      group,
      kb: e.kb,
      top: e.labels.sort((a, b) => b.kb - a.kb).slice(0, TOP_LABELS),
    }))
    .sort((a, b) => b.kb - a.kb);
  return {
    at: new Date(t.at).toISOString(),
    pressure: t.pressure,
    cpu: { busyCores: Math.round(t.busyCores * 100) / 100, cores: t.cores, load: t.load ?? [] },
    memory: { totalKb, parts },
    groups,
    swap: t.swap ?? null,
    swapins: t.swapins,
    disk: { freeBytes: t.freeDiskBytes, totalBytes: t.totalDiskBytes ?? null },
    procs: t.procs ?? null,
    uptimeS: t.uptimeS ?? null,
    battery: t.battery ?? null,
  };
}
