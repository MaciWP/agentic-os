// The PC panel's view of the Mac, from the machine sampler's last tick (server/features/machine):
// what the bottom bar and the PC dialog read, every figure as measured, none estimated.

export type MemoryPart = "app" | "kernel" | "gpu" | "compressed" | "cache" | "free";
export type UserGroup =
  | "agents"
  | "terminals"
  | "agentic-os"
  | "dev-stacks"
  | "browsers"
  | "corporate"
  | "system"
  | "apps";

export type MachineView = {
  at: string;
  // kern.memorystatus_vm_pressure_level: 1 normal, 2 warning, 4 critical; 0 unread.
  pressure: number;
  cpu: { busyCores: number; cores: number; load: number[] };
  // The Mac's memory in parts that add up to its total, as Activity Monitor splits it.
  memory: { totalKb: number; parts: { part: MemoryPart; kb: number }[] };
  // Who holds it: each group's footprint, largest first. Footprints count compressed pages at
  // their full size, so these can add up to more than the Mac has.
  groups: { group: UserGroup; kb: number; top: { label: string; kb: number }[] }[];
  swap: { usedBytes: number; totalBytes: number } | null;
  // Pages swapped back in since the tick before: the Mac paging under pressure.
  swapins: number;
  disk: { freeBytes: number; totalBytes: number | null };
  procs: { total: number; runtimes: number } | null;
  uptimeS: number | null;
  battery: { percent: number; onAc: boolean; state: string; remaining: string | null } | null;
};
