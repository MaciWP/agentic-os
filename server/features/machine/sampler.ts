import { statfsSync } from "node:fs";
import { cpus, homedir, loadavg, totalmem, uptime } from "node:os";
import { isAgentHarness } from "../../../shared/harness-capabilities.ts";
import { footprintKb } from "../../footprint.ts";
import { run } from "../../run.ts";
import type { HostInfo } from "../system/system.ts";
import type { Terminals } from "../terminals/contract.ts";
import {
  appendEpisode,
  type Episode,
  episodes,
  HOLD_MS,
  MAX_GAP_MS,
  recoverOpen,
  SWAPIN_PAGES,
  type Tick,
  top,
  weight,
  writeOpen,
} from "./episodes.ts";
import {
  type Attributed,
  attribute,
  type Battery,
  cpuDelta,
  cwdName,
  footprintCheck,
  type Group,
  NO_PROCESS_NAMES,
  type ProcessNames,
  type ProcRow,
  parseBattery,
  parseGpuInUse,
  parseProcs,
  parseSwapUsage,
  parseTopMem,
  parseVmStat,
  type Root,
  RUNTIMES,
  type Swap,
  scriptOf,
  type VmStat,
} from "./sample.ts";

// C6's sampler (plan 010): every 30 s the whole Mac, grouped by who uses it. It runs in a worker
// of its own, so a frozen server thread (2026-12-05, 8 min 48 s) does not blind it; the server
// keeps the last tick, two hours of them in memory, and the episodes in a capped file (L12).

export const TICK_MS = 30_000;
// A tick older than this is no reading: the worker or the Mac stopped, and nothing stale is
// served as now.
export const STALE_MS = 3 * TICK_MS;
const KEEP_TICKS = (2 * 3_600_000) / TICK_MS;

export type MachineTick = Tick & {
  freeDiskBytes: number;
  totalDiskBytes?: number;
  // Seconds since the previous read, which the groups' CPU seconds cover; null on the first read,
  // whose CPU seconds are each process's whole life.
  intervalS: number | null;
  // Σ every footprint against anonymous + compressed pages + the GPU's: the attribution's own
  // check (sample.ts footprintCheck).
  gap: number | null;
  // Memory outside the groups' sum, in KB: the kernel's wired pages less the GPU's, the GPU's
  // (inside the footprints of whoever drew it, said apart), the compressor's own pages (what the
  // compressed footprints really take) and the file cache macOS frees on demand.
  outside: {
    kernelKb: number;
    gpuKb: number;
    compressorKb: number;
    cacheKb: number;
    // Pages nobody holds: what the PC panel's memory bar shows as free.
    freeKb?: number;
  } | null;
  // ponytail: no thermal state (pmset -g therm shows no warnings on this Mac); add it when an
  // episode lines up with a hot Mac.
  // What the sample itself cost, so the sampler's budget (0.5 % of a core) is measured.
  costMs: number;
  // For the PC panel: the Mac's whole memory, its swap, the 1, 5 and 15 min load, how long since
  // it booted, how many processes run and how many of them are node or bun (where leaked tooling
  // shows first), and the battery (read with top, every two minutes; null with none). Optional
  // like totalDiskBytes and freeKb, so the guard's and the episodes' fixtures need not carry them.
  totalKb?: number;
  swap?: Swap | null;
  load?: number[];
  uptimeS?: number;
  procs?: { total: number; runtimes: number };
  battery?: Battery | null;
};

type CpuTimes = { idle: number; total: number }[];
const cpuTimes = (): CpuTimes =>
  cpus().map((c) => {
    const t = c.times;
    return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq };
  });

// Busy cores between two reads: each core's non-idle share of the interval, summed.
export function busyCores(before: CpuTimes, now: CpuTimes): number {
  let busy = 0;
  now.forEach((c, i) => {
    const b = before[i];
    const total = c.total - (b?.total ?? 0);
    if (b && total > 0) busy += 1 - (c.idle - b.idle) / total;
  });
  return Math.round(busy * 100) / 100;
}

// Inside a tick: a hung ps must not hold the next one.
const READ_TIMEOUT_MS = 10_000;
const text = async (argv: string[]) => {
  const r = await run(argv, { timeoutMs: READ_TIMEOUT_MS, maxBytes: 4 * 1024 * 1024 });
  if (r.code !== 0)
    throw new Error(`${argv[0]} exited ${r.code}${r.timedOut ? " (timed out)" : ""}`);
  return r.stdout;
};

// top costs 0.16 s of CPU however few pids it reads, so its footprints of root's and other
// users' processes are refreshed every two minutes, not every tick: 0.13 % of a core. Those
// daemons change slowly; a pid newer than the last top read counts its RSS until the next. The
// GPU's memory (ioreg, 0.03 s) is read with it, as WindowServer's footprint holds most of it.
export const TOP_EVERY_MS = 120_000;

// Each runtime launchd started, named by its working folder and its script ("bun sideapp
// index.ts"): "bun" alone named nobody on 2026-12-07. Read once per process (pid and name, so a
// reused pid is asked again) and forgotten when it ends; a read that failed or timed out is asked
// again next tick, and until then the process keeps its bare name. That rename moves its footprint
// to a new label, which `grewBefore` may count once as growth: accepted, it needs a failed read.
export async function nameRuntimes(
  rows: ProcRow[],
  details: Map<string, string>,
  exec: typeof run = run,
  home = homedir(),
): Promise<void> {
  const keyOf = (r: ProcRow) => `${r.pid}:${r.name}`;
  const live = new Set(rows.map(keyOf));
  for (const k of details.keys()) if (!live.has(k)) details.delete(k);
  const runtimes = rows.filter((r) => r.ppid <= 1 && r.footprint && RUNTIMES.test(r.name));
  const ask = runtimes.filter((r) => !details.has(keyOf(r)));
  if (ask.length) {
    const opts = { timeoutMs: READ_TIMEOUT_MS, maxBytes: 1024 * 1024 };
    // ps exits 1 when any pid has ended since the read: the rest are still printed.
    const ps = await exec(["ps", "-o", "pid=,args=", "-p", ask.map((r) => r.pid).join(",")], opts)
      .then((r) => (r.timedOut ? null : r.stdout))
      .catch(() => null);
    const args = new Map<number, string>();
    for (const line of ps?.split("\n") ?? []) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (m) args.set(Number(m[1]), m[2] as string);
    }
    await Promise.all(
      ask
        .filter((r) => args.has(r.pid))
        .map(async (r) => {
          const cwd = await exec(["lsof", "-a", "-d", "cwd", "-Fn", "-p", String(r.pid)], opts)
            .then((l) => (l.code === 0 ? l.stdout : null))
            .catch(() => null);
          if (cwd === null) return; // asked again next tick
          const parts = [cwdName(cwd, home), scriptOf(args.get(r.pid) as string)];
          details.set(keyOf(r), parts.filter(Boolean).join(" ").slice(0, 64));
        }),
    );
  }
  for (const r of runtimes) r.detail = details.get(keyOf(r)) || undefined;
}

// One worker-side reader: keeps the previous read for the CPU and swap deltas.
export function reader(names: ProcessNames = NO_PROCESS_NAMES) {
  let cpu = cpuTimes();
  let topKb = new Map<number, number>();
  let topAt = Number.NEGATIVE_INFINITY;
  let gpuBytes = 0;
  let procCpu = new Map<number, number>();
  let vmBefore: VmStat | null = null;
  let lastAt: number | null = null;
  let battery: Battery | null = null;
  const details = new Map<string, string>();
  return async (roots: Root[], at = Date.now()): Promise<MachineTick> => {
    const t0 = performance.now();
    const [ps, vmText, level, swapText] = await Promise.all([
      text(["ps", "-A", "-o", "pid=,ppid=,time=,rss=,comm="]),
      text(["vm_stat"]),
      text(["sysctl", "-n", "kern.memorystatus_vm_pressure_level"]),
      // A failed read is no swap figure, never a lost tick.
      text(["sysctl", "-n", "vm.swapusage"]).catch(() => ""),
      at - topAt >= TOP_EVERY_MS
        ? Promise.all([
            text(["top", "-l", "1", "-stats", "pid,mem"]),
            text(["ioreg", "-r", "-d", "1", "-c", "IOAccelerator", "-w0"]),
            text(["pmset", "-g", "batt"]).catch(() => ""),
          ]).then(
            ([t, io, batt]) => {
              topKb = parseTopMem(t);
              gpuBytes = parseGpuInUse(io) ?? 0;
              battery = parseBattery(batt);
              topAt = at;
            },
            // A failed read keeps the last footprints (RSS for a new pid, no lost tick) and waits
            // the same two minutes: a top that keeps failing must not run every tick.
            () => {
              topAt = at;
            },
          )
        : undefined,
    ]);
    const rows = parseProcs(ps, footprintKb, (pid) => topKb.get(pid));
    await nameRuntimes(rows, details);
    const delta = cpuDelta(rows, procCpu);
    procCpu = new Map(rows.map((r) => [r.pid, r.cpuS]));
    const vm = parseVmStat(vmText);
    const nowCpu = cpuTimes();
    const disk = statfsSync("/");
    const tick: MachineTick = {
      at,
      pressure: Number(level.trim()) || 0,
      swapins: vm && vmBefore ? Math.max(0, vm.swapins - vmBefore.swapins) : 0,
      busyCores: busyCores(cpu, nowCpu),
      cores: nowCpu.length,
      groups: attribute(delta, roots, names),
      freeDiskBytes: disk.bavail * disk.bsize,
      totalDiskBytes: disk.blocks * disk.bsize,
      intervalS: lastAt === null ? null : (at - lastAt) / 1000,
      gap: vm ? footprintCheck(rows, vm, gpuBytes).gap : null,
      outside: vm
        ? {
            kernelKb: Math.round(Math.max(0, vm.wired - gpuBytes) / 1024),
            gpuKb: Math.round(gpuBytes / 1024),
            compressorKb: Math.round(vm.occupiedByCompressor / 1024),
            cacheKb: Math.round(vm.fileBacked / 1024),
            freeKb: Math.round(vm.free / 1024),
          }
        : null,
      costMs: 0,
      totalKb: Math.round(totalmem() / 1024),
      swap: parseSwapUsage(swapText),
      load: loadavg().map((n) => Math.round(n * 100) / 100),
      uptimeS: Math.round(uptime()),
      procs: {
        total: rows.length,
        runtimes: rows.filter((r) => /^(?:node|bun)$/.test(r.name)).length,
      },
      battery,
    };
    cpu = nowCpu;
    vmBefore = vm;
    lastAt = at;
    tick.costMs = Math.round(performance.now() - t0);
    return tick;
  };
}

// History keeps each tick's groups of SMALL_KB or more and one "other" per kind: 571 labels a
// tick over two hours of ticks would pass the sampler's 20 MB budget on their own.
const SMALL_KB = 20 * 1024;
export function compact(t: MachineTick): MachineTick {
  const kept: Attributed[] = [];
  const rest = new Map<Group, Attributed>();
  for (const g of t.groups) {
    if (g.kb >= SMALL_KB) {
      kept.push(g);
      continue;
    }
    const o = rest.get(g.group) ?? { group: g.group, label: "other", kb: 0, cpuS: 0 };
    o.kb += g.kb;
    o.cpuS += g.cpuS;
    rest.set(g.group, o);
  }
  return { ...t, groups: [...kept, ...rest.values()] };
}

// The pids the app knows, as roots for the attribution: the supervisor and the server, the PTY
// host, and each running terminal labelled by harness, project and id (our ids, never a path).
export async function machineRoots(
  terminals: Pick<Terminals, "list">,
  hostInfo?: () => Promise<HostInfo | null>,
  // The app's own pids: the server and its supervisor when the server asks; the CLI passes the
  // supervisor's, whose children are the server and the host.
  appPids: number[] = [process.pid, ...(process.ppid > 1 ? [process.ppid] : [])],
): Promise<Root[]> {
  const [list, host] = await Promise.all([terminals.list(), hostInfo?.() ?? null]);
  const app = (pid: number): Root => ({ pid, group: "agentic-os", label: "Agentic OS" });
  return [
    ...appPids.map(app),
    ...(host ? [app(host.pid)] : []),
    ...list.flatMap((t): Root[] =>
      t.state === "running" && t.pid !== null
        ? [
            {
              pid: t.pid,
              group: isAgentHarness(t.harness) ? "agents" : "terminals",
              label: `${t.harness} ${t.location} ${t.id.slice(0, 8)}`,
            },
          ]
        : [],
    ),
  ];
}

// W1 (plan 010): C6's history survives a restart as process gauges in telemetry.db's
// histo_minute, no new table: per group its memory (MB) and CPU (cores), and the pressure level,
// two readings a minute (avg = sum / n, peak = max). Prefixed "machine " so the event-loop
// readers skip them; a group with nothing running reads 0, not "no data".
const GROUPS: Group[] = [
  "agents",
  "terminals",
  "agentic-os",
  "dev-stacks",
  "browsers",
  "corporate",
  "system",
  "apps",
];
export const MACHINE_KEY = {
  prefix: "machine ",
  mb: (g: Group) => `machine ${g} MB`,
  cores: (g: Group) => `machine ${g} cores`,
  pressure: "machine pressure",
} as const;
export function recordTick(t: MachineTick, gauge: (key: string, value: number) => void): void {
  gauge(MACHINE_KEY.pressure, t.pressure);
  for (const g of GROUPS) {
    const mine = t.groups.filter((x) => x.group === g);
    gauge(MACHINE_KEY.mb(g), mine.reduce((s, x) => s + x.kb, 0) / 1024);
    if (t.intervalS)
      gauge(MACHINE_KEY.cores(g), mine.reduce((s, x) => s + x.cpuS, 0) / t.intervalS);
  }
}

export type SamplerOptions = {
  roots: () => Root[] | Promise<Root[]>;
  // The owner's corporate and dev process names, from config.
  names?: ProcessNames;
  episodesPath: string;
  intervalMs?: number;
  // Where each tick's gauges go; start() points it at the server's telemetry when unset.
  gauge?: (key: string, value: number) => void;
  // A system notification; unset, the sampler only records.
  notify?: (title: string, body: string) => void;
};

// Memory pressure or swap held this long sends one notification per episode, naming who holds
// the most, while there is still time to close it by hand (2026-12-07: 7 h of warning pressure
// ended in a freeze and a forced restart).
export const ALERT_AFTER_MS = 15 * 60_000;

// A macOS notification: title and body go to osascript as arguments, never into the script.
export function macNotification(title: string, body: string): void {
  // Not awaited, and no notification is not a sampler failure.
  run(
    [
      "/usr/bin/osascript",
      "-e",
      "on run argv",
      "-e",
      "display notification (item 2 of argv) with title (item 1 of argv)",
      "-e",
      "end run",
      title,
      body,
    ],
    { timeoutMs: 10_000, maxBytes: 4096 },
  ).catch(() => {});
}

// Named from the tick that sends it: who holds the memory now, not at the episode's peak.
export function alertText(
  largest: Episode["atPeak"],
  from: number,
): { title: string; body: string } {
  const since = new Date(from).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const who = largest.map((g) => `${g.label} ${(g.mb / 1024).toFixed(1)} GB`).join(", ");
  return { title: "The Mac is short of memory", body: `Since ${since}. Largest: ${who}` };
}

type Pinned = Pick<Episode, "start" | "atStart" | "grewBefore" | "peakAt" | "atPeak"> & {
  reasons: Set<Episode["reasons"][number]>;
  peakWeight: number;
};

// The server side: starts the worker, hands it the roots each tick, keeps the history.
export class MachineSampler {
  private worker: Worker | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly ticks: MachineTick[] = [];
  private readonly saved = new Set<string>();
  private readonly listeners = new Set<(t: MachineTick) => void>();
  open: Episode | null = null;
  // What the open episode showed first, and its worst tick so far: the tick window holds two
  // hours, so a longer episode would otherwise lose its start, who grew before it and its peak as
  // those ticks drop out, which are the facts that name the culprit.
  private pinned: Pinned | null = null;
  // The current run of memory ticks (pressure or swap), apart from CPU: only memory is alerted.
  private memory: { since: number; last: number } | null = null;
  private alerted = false;

  constructor(private readonly opts: SamplerOptions) {}

  start(): void {
    if (this.worker) return;
    // A graceful restart splits an episode in two (the recovered half and the one the new
    // process opens): accepted, both halves keep their names and nothing is lost.
    try {
      recoverOpen(this.opts.episodesPath);
    } catch {
      // An unreadable leftover is lost, never the sampler.
    }
    // Loaded here, on the server's thread: the worker never pays for the telemetry SDK.
    if (!this.opts.gauge)
      void import("../../telemetry/index.ts").then(
        ({ activeTelemetry }) => {
          this.opts.gauge ??= (key, value) => activeTelemetry()?.processor.gauge(key, value);
        },
        () => undefined,
      ); // no telemetry, no stored history: the sampler still runs
    const worker = new Worker(new URL(import.meta.url).href);
    worker.onmessage = ({ data }: MessageEvent<MachineTick | { error: string }>) => {
      if ("error" in data) return; // a failed read is a missed tick: "no data"
      this.add(data);
    };
    this.worker = worker;
    const ask = async () => {
      try {
        worker.postMessage({ roots: await this.opts.roots(), names: this.opts.names });
      } catch {
        worker.postMessage({ roots: [], names: this.opts.names });
      }
    };
    void ask();
    this.timer = setInterval(ask, this.opts.intervalMs ?? TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.worker?.terminate();
    this.worker = null;
    this.timer = null;
  }

  onTick(listener: (t: MachineTick) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // The last tick, or null when it is older than STALE_MS.
  current(now = Date.now()): MachineTick | null {
    const last = this.ticks.at(-1);
    return last && now - last.at <= STALE_MS ? last : null;
  }

  history(): readonly MachineTick[] {
    return this.ticks;
  }

  add(t: MachineTick): void {
    this.ticks.push(compact(t));
    if (this.ticks.length > KEEP_TICKS) this.ticks.shift();
    const { closed, open } = episodes(this.ticks);
    // `closed` repeats every episode still in the window; only the new ones are written. Keyed by
    // the end: an episode longer than the window has a start that slides with it.
    const fresh = closed.filter((e) => !this.saved.has(e.end));
    fresh.forEach((e, i) => {
      this.saved.add(e.end);
      // The last one closed is the episode that was open: it keeps what was pinned.
      const whole = i === fresh.length - 1 ? this.merge(e) : e;
      try {
        appendEpisode(this.opts.episodesPath, whole);
      } catch {
        // A full disk loses the episode, never the sampler.
      }
    });
    // An episode kept open by bad ticks that come and go is gone from the window once the run
    // that opened it drops out: it is written as it last stood, never lost with its file.
    const was = this.open;
    if (was && !open && !fresh.length) {
      try {
        appendEpisode(this.opts.episodesPath, was);
      } catch {
        // Same: the disk, never the sampler.
      }
    }
    // Only ends still in the window can come back from `episodes`.
    for (const end of this.saved) if (!closed.some((e) => e.end === end)) this.saved.delete(end);
    // A new episode after one that just closed starts from its own first tick.
    if (fresh.length || !open) {
      this.pinned = null;
      this.alerted = false;
    }
    this.open = open ? this.merge(open) : null;
    try {
      writeOpen(this.opts.episodesPath, this.open);
    } catch {
      // Same as above: the disk, never the sampler.
    }
    this.trackMemory(t);
    if (this.open && this.memory && !this.alerted && t.at - this.memory.since >= ALERT_AFTER_MS) {
      this.alerted = true;
      const { title, body } = alertText(top(t), this.memory.since);
      this.opts.notify?.(title, body);
    }
    if (this.opts.gauge) recordTick(t, this.opts.gauge);
    for (const l of this.listeners) l(t);
  }

  // Folds an episode of the window into what is pinned, and returns it with the pinned facts.
  private merge(e: Episode): Episode {
    const peak = this.ticks.find((t) => t.at === Date.parse(e.peakAt));
    const w = peak ? weight(peak) : -1;
    const p = this.pinned;
    if (!p || e.start < p.start) {
      this.pinned = { ...e, reasons: new Set(e.reasons), peakWeight: w };
    } else {
      for (const r of e.reasons) p.reasons.add(r);
      if (w > p.peakWeight) Object.assign(p, { peakAt: e.peakAt, atPeak: e.atPeak, peakWeight: w });
    }
    const { reasons, peakWeight: _, ...kept } = this.pinned as Pinned;
    return { ...e, ...kept, reasons: [...reasons] };
  }

  // A run of memory ticks, held like an episode: it ends after HOLD_MS without one, or at a gap.
  private trackMemory(t: MachineTick): void {
    const m = this.memory;
    if (m && t.at - m.last > MAX_GAP_MS) this.memory = null;
    if (t.pressure >= 2 || t.swapins >= SWAPIN_PAGES) {
      if (this.memory) this.memory.last = t.at;
      else this.memory = { since: t.at, last: t.at };
    } else if (this.memory && t.at - this.memory.last >= HOLD_MS) this.memory = null;
  }
}

// The worker: one read per message, never two at once (a slow ps skips a tick, as "no data").
if (!Bun.isMainThread) {
  let read: ReturnType<typeof reader> | null = null;
  let busy = false;
  self.onmessage = async ({ data }: MessageEvent<{ roots: Root[]; names?: ProcessNames }>) => {
    if (busy) return;
    busy = true;
    try {
      // The names never change while the server runs: the first message sets them.
      read ??= reader(data.names);
      postMessage(await read(data.roots));
    } catch (err) {
      postMessage({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      busy = false;
    }
  };
}
