// The whole Mac at one moment, grouped by who uses it (plan 010, pain C6): every process with
// its physical footprint and CPU time, attributed by its parent chain to an agent terminal,
// Agentic OS itself, a dev stack, a browser, corporate tooling or an app by name. Pure: the
// readers (ps, vm_stat, sysctl) live in the sampler. Only names leave here: an app's bundle
// name or a binary's basename, and for a runtime started by launchd the name of its working folder and
// of its script (`nameRuntimes`), never a path or an option's value.

export type ProcRow = {
  pid: number;
  ppid: number;
  // Cumulative CPU time, seconds.
  cpuS: number;
  // Physical footprint: read in-process for the user's own processes, from top for the others
  // (root's, WindowServer's); RSS only for a process neither could read.
  kb: number;
  // Owned by the user (footprint read in-process): what tells an app from a system daemon.
  footprint: boolean;
  name: string;
  // What a runtime launchd started runs: "bun" alone named nobody on 2026-12-07.
  detail?: string;
};

// `ps -A -o pid=,ppid=,time=,rss=,comm=`; `kbOf` gives the user's own footprints, `otherKb` the
// footprints top read for everyone else.
export function parseProcs(
  text: string,
  kbOf: (pid: number) => number | null,
  otherKb: (pid: number) => number | undefined = () => undefined,
): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const cpuS = cpuSeconds(m[3] as string);
    if (cpuS === null) continue;
    const pid = Number(m[1]);
    const fp = kbOf(pid);
    rows.push({
      pid,
      ppid: Number(m[2]),
      cpuS,
      kb: fp ?? otherKb(pid) ?? Number(m[4]),
      footprint: fp !== null,
      name: nameOf(m[5] as string),
    });
  }
  return rows;
}

// `top -l 1 -stats pid,mem`: each process's footprint in KB, root's and other users' included
// (top is setuid root). WindowServer reads 774 MB there against 38 MB of RSS.
const UNIT_KB: Record<string, number> = { B: 1 / 1024, K: 1, M: 1024, G: 1024 * 1024 };
export function parseTopMem(text: string): Map<number, number> {
  const kb = new Map<number, number>();
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+(?:\.\d+)?)([BKMG])[+-]?\s*$/.exec(line);
    if (m) kb.set(Number(m[1]), Math.round(Number(m[2]) * (UNIT_KB[m[3] as string] as number)));
  }
  return kb;
}

// ps's TIME: [[dd-]hh:]mm:ss.cc.
export function cpuSeconds(t: string): number | null {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(t);
  if (!m) return null;
  return Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3_600 + Number(m[3]) * 60 + Number(m[4]);
}

// The outermost app bundle's name ("Brave Browser"), else the binary's basename. A path, an
// argument or a user folder never comes out.
export function nameOf(comm: string): string {
  const app = /\/([^/]+)\.app(?:\/|$)/.exec(comm);
  if (app) return app[1] as string;
  return comm.trim().split("/").pop()?.slice(0, 64) || "unknown";
}

export type Group =
  | "agents"
  | "terminals"
  | "agentic-os"
  | "dev-stacks"
  | "browsers"
  | "corporate"
  | "system"
  | "apps";

// A root the app knows: an agent terminal (harness, location, id), the server or the PTY host.
export type Root = { pid: number; group: "agents" | "terminals" | "agentic-os"; label: string };

const BROWSERS = new Set([
  "Brave Browser",
  "Google Chrome",
  "Safari",
  "Firefox",
  "Arc",
  "Microsoft Edge",
]);
const DEV = [
  "com\\.apple\\.Virtualization\\.VirtualMachine",
  "limactl",
  "colima",
  "qemu-system-.*",
  "vfkit",
  "docker.*",
  "com\\.docker\\..*",
  "Docker.*",
  "OrbStack.*",
];

// Process names (regular expressions over the whole name) that only the owner's config knows,
// so the repo never names them: `corporate` is shown as a fixed cost and never proposed for
// change (the owner's company runs them); `devStacks` adds to the dev tools above.
export type ProcessNames = { corporate: readonly string[]; devStacks: readonly string[] };
export const NO_PROCESS_NAMES: ProcessNames = { corporate: [], devStacks: [] };
// Each pattern compiled on its own: joined, two valid ones could clash (a repeated group name).
const anyOf = (patterns: readonly string[]) => {
  const res = patterns.map((p) => new RegExp(`^(?:${p})$`));
  return res.length ? { test: (s: string) => res.some((r) => r.test(s)) } : null;
};

type Owner = { group: Group; label: string };
// Where a process's footprint and CPU go: the nearest known root above it, else the kind of the
// process launchd started it under (the app, daemon or VM that spawned it).
export type Usage = { kb: number; cpuS: number };
export type Attributed = Owner & Usage;

const kinds = (names: ProcessNames) => {
  const corporate = anyOf(names.corporate);
  const dev = anyOf([...DEV, ...names.devStacks]);
  return (r: ProcRow): Owner => {
    if (corporate?.test(r.name)) return { group: "corporate", label: r.name };
    if (dev?.test(r.name)) return { group: "dev-stacks", label: r.name };
    if (BROWSERS.has(r.name)) return { group: "browsers", label: r.name };
    if (!r.footprint) return { group: "system", label: r.name };
    return { group: "apps", label: r.detail ? `${r.name} ${r.detail}` : r.name };
  };
};

// Binaries whose name says nothing of the app they run.
export const RUNTIMES = /^(?:bun|node|deno|python[\d.]*|ruby|java|php|perl)$/;

// Options after which the next arguments are code or a module, never a script.
const INLINE = new Set(["-c", "-e", "--eval", "-p", "--print", "-m"]);
// Options whose value is a module loaded before the script.
const PRELOAD = new Set(["-r", "--require", "--preload", "--import"]);
const SOURCE = /\.(?:[cm]?[jt]sx?|py|rb|jar|php|pl)$/;
const last = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) || null;

// The script of a runtime's `ps -o args=` line, by its file name only: the first argument after
// the binary that is a source file. An option's value is never one (it has no source extension);
// inline code or a module (-e, -c, -m) gives none.
export function scriptOf(args: string): string | null {
  const [, ...rest] = args.trim().split(/\s+/);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (INLINE.has(a)) return null;
    if (PRELOAD.has(a))
      i++; // its value is a module loaded first, not the script
    else if (!a.startsWith("-") && SOURCE.test(a)) return last(a);
  }
  return null;
}

// The folder of an `lsof -Fn` cwd answer, by its name only; none for the home folder or the
// root, whose name says nothing (and the first is the user's name).
export function cwdName(lsof: string, home: string): string | null {
  const n = lsof.split("\n").find((l) => l.startsWith("n/"));
  const dir = n?.slice(1).replace(/\/+$/, "");
  return !dir || dir === home.replace(/\/+$/, "") ? null : last(dir);
}

export function attribute(
  rows: ProcRow[],
  roots: Root[],
  names: ProcessNames = NO_PROCESS_NAMES,
): Attributed[] {
  const kindOf = kinds(names);
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const rootOf = new Map(roots.map((r) => [r.pid, r]));
  const known = new Map<number, Owner>();
  const owner = (r: ProcRow, seen: Set<number>): Owner => {
    const cached = known.get(r.pid);
    if (cached) return cached;
    const root = rootOf.get(r.pid);
    const parent = byPid.get(r.ppid);
    seen.add(r.pid);
    // launchd's children, an orphan and a parent loop stop the walk at this process.
    const o = root
      ? { group: root.group, label: root.label }
      : r.ppid <= 1 || !parent || seen.has(parent.pid)
        ? kindOf(r)
        : owner(parent, seen);
    known.set(r.pid, o);
    return o;
  };
  const acc = new Map<string, Attributed>();
  for (const r of rows) {
    const o = owner(r, new Set());
    const k = `${o.group}\0${o.label}`;
    const a = acc.get(k) ?? { ...o, kb: 0, cpuS: 0 };
    a.kb += r.kb;
    a.cpuS += r.cpuS;
    acc.set(k, a);
  }
  return [...acc.values()];
}

// Per-process CPU seconds between two reads; a pid new since the last read counts from 0 (it
// started inside the interval), a reused pid with less time counts its whole time.
export function cpuDelta(now: ProcRow[], before: Map<number, number>): ProcRow[] {
  return now.map((r) => {
    const was = before.get(r.pid);
    return { ...r, cpuS: was === undefined || was > r.cpuS ? r.cpuS : r.cpuS - was };
  });
}

// vm_stat's counters, in bytes: what the footprints are checked against and what pressure reads.
export type VmStat = {
  pageBytes: number;
  anonymous: number;
  storedInCompressor: number;
  occupiedByCompressor: number;
  wired: number;
  fileBacked: number;
  free: number;
  swapins: number;
  swapouts: number;
};

export function parseVmStat(text: string): VmStat | null {
  const size = /page size of (\d+) bytes/.exec(text);
  if (!size) return null;
  const pageBytes = Number(size[1]);
  const pages = (label: string) => {
    const m = new RegExp(`^"?${label}"?:\\s+(\\d+)\\.`, "m").exec(text);
    return m ? Number(m[1]) : null;
  };
  const fields = {
    anonymous: pages("Anonymous pages"),
    storedInCompressor: pages("Pages stored in compressor"),
    occupiedByCompressor: pages("Pages occupied by compressor"),
    wired: pages("Pages wired down"),
    fileBacked: pages("File-backed pages"),
    free: pages("Pages free"),
    swapins: pages("Swapins"),
    swapouts: pages("Swapouts"),
  };
  if (Object.values(fields).some((v) => v === null)) return null;
  const f = fields as Record<keyof typeof fields, number>;
  return {
    pageBytes,
    anonymous: f.anonymous * pageBytes,
    storedInCompressor: f.storedInCompressor * pageBytes,
    occupiedByCompressor: f.occupiedByCompressor * pageBytes,
    wired: f.wired * pageBytes,
    fileBacked: f.fileBacked * pageBytes,
    free: f.free * pageBytes,
    // Counts of pages, kept as counts: their deltas say how hard the Mac swapped.
    swapins: f.swapins,
    swapouts: f.swapouts,
  };
}

// The GPU's share of system memory, in bytes (Apple silicon shares RAM): IOKit maps it into the
// footprints of whoever drew it (WindowServer, the VM, browsers) while vm_stat counts it as wired.
// `ioreg -r -d 1 -c IOAccelerator -w0`; null when no accelerator reports it.
export function parseGpuInUse(text: string): number | null {
  const all = [...text.matchAll(/"In use system memory"=(\d+)/g)];
  return all.length ? all.reduce((s, m) => s + Number(m[1]), 0) : null;
}

// What the groups add up to (every footprint) against anonymous + stored-in-compressor pages + the
// GPU's memory: footprints count compressed pages at full size, so "memory used" is the wrong
// total, and they include the IOKit pages a process mapped. On 2026-12-06 RSS for root's
// processes fell 7-13 % short (WindowServer: 38 MB of RSS, 774 MB of footprint); top's
// footprints came 5-6 % over without the GPU (0.60 GiB) and 0.4-0.85 % apart with it. An
// approximation: a GPU surface several processes map counts in each footprint; the live test
// (sampler.test.ts, under 5 %) is the guard.
export function footprintCheck(rows: ProcRow[], vm: VmStat, gpuBytes = 0) {
  const attributed = rows.reduce((s, r) => s + r.kb * 1024, 0);
  const system = vm.anonymous + vm.storedInCompressor + gpuBytes;
  return { attributed, system, gap: system > 0 ? Math.abs(attributed - system) / system : null };
}

// `sysctl -n vm.swapusage`: "total = 5120.00M  used = 4425.75M  free = 694.25M  (encrypted)".
export type Swap = { usedBytes: number; totalBytes: number };
const UNIT: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 };
export function parseSwapUsage(text: string): Swap | null {
  const size = (name: string) => {
    const m = new RegExp(`${name} = ([\\d.]+)([KMG])`).exec(text);
    return m ? Math.round(Number(m[1]) * (UNIT[m[2] as string] ?? 1)) : null;
  };
  const totalBytes = size("total");
  const usedBytes = size("used");
  return totalBytes === null || usedBytes === null ? null : { usedBytes, totalBytes };
}

// `pmset -g batt`; null on a Mac with no battery. `state` as pmset says it (charging,
// discharging, charged, "AC attached"…); `remaining` only while pmset has an estimate.
export type Battery = { percent: number; onAc: boolean; state: string; remaining: string | null };
export function parseBattery(text: string): Battery | null {
  const line = /InternalBattery[^\t]*\t(\d+)%; ([^;]+);\s*(\d+:\d+)? ?(?:remaining)?/.exec(text);
  if (!line) return null;
  const remaining = line[3] && line[3] !== "0:00" ? line[3] : null;
  return {
    percent: Number(line[1]),
    onAc: text.includes("'AC Power'"),
    state: (line[2] as string).trim(),
    remaining,
  };
}
