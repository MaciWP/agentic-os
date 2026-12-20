import type { MachineView, MemoryPart, UserGroup } from "../../../shared/machine-view.ts";
import { t as tx } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import type { SystemSnapshot } from "./queries.ts";

// The PC's figures as the status bar and the PC dialog say them, each with how worrying it is.
// Thresholds: swap past 80 % of its file, under 20 GB of free disk (10 GB: macOS starts failing
// updates and builds), the 1-minute load past the cores, the CPU from 70 % (red from 90 %), a
// battery under 20 % off the charger.

export type Tone = "ok" | "warn" | "bad";

// Said in the bar and in the PC dialog; resting agents are hibernated sooner while it lasts.
export const MEMORY_SHORT = {
  warn: tx("The Mac is short of memory"),
  critical: tx("The Mac is out of memory"),
} as const;

// null while the Mac has room. A server from before this field sends none: no alarm then.
export const memoryShort = (s: SystemSnapshot): keyof typeof MEMORY_SHORT | null =>
  s.memory === "warn" || s.memory === "critical" ? s.memory : null;
export type Figure = { key: string; label: string; value: string; sub: string; tone: Tone };

const GB = 1024 ** 3;
const one = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
export const gb = (bytes: number) => `${one.format(bytes / GB)} GB`;
export const gbOfKb = (kb: number) => gb(kb * 1024);
// Used of total, in bytes: "12,4/32 GB".
export const gbOfTotal = (used: number, total: number) =>
  `${one.format(used / GB)}/${whole.format(total / GB)} GB`;
// A share as a tone: amber from `warn` percent, red from `bad`.
export const byShare = (share: number, warn: number, bad: number): Tone =>
  share >= bad ? "bad" : share >= warn ? "warn" : "ok";
// The CPU's percent, the same on the Mac and on a worker.
export const cpuShareTone = (percent: number) => byShare(percent, 70, 90);

export const TONE_TEXT: Record<Tone, string> = { ok: "", warn: "text-warn", bad: "text-bad" };
const worse = (a: Tone, b: Tone): Tone =>
  a === "bad" || b === "bad" ? "bad" : a === "warn" || b === "warn" ? "warn" : "ok";

export const PRESSURE: Record<number, { word: string; tone: Tone }> = {
  1: { word: tx("Normal", { ctx: "memory pressure" }), tone: "ok" },
  2: { word: tx("High", { ctx: "memory pressure" }), tone: "warn" },
  4: { word: tx("Critical", { ctx: "memory pressure" }), tone: "bad" },
};
export const pressureOf = (m: MachineView) =>
  PRESSURE[m.pressure] ?? { word: tx("unknown"), tone: "ok" as Tone };

const part = (m: MachineView, p: MemoryPart) => m.memory.parts.find((x) => x.part === p)?.kb ?? 0;
// In use: everything but the file cache macOS frees on demand and the free pages, as Activity
// Monitor's "Memory used". null when the tick had no split.
export const usedKb = (m: MachineView) =>
  m.memory.parts.length === 0 ? null : m.memory.totalKb - part(m, "cache") - part(m, "free");

export const cpuPercent = (m: MachineView) =>
  m.cpu.cores > 0 ? Math.round((m.cpu.busyCores / m.cpu.cores) * 100) : 0;

function swapTone(m: MachineView): Tone {
  if (!m.swap || m.swap.totalBytes === 0) return "ok";
  const share = m.swap.usedBytes / m.swap.totalBytes;
  return share >= 0.95 ? "bad" : share >= 0.8 ? "warn" : "ok";
}
const diskTone = (m: MachineView): Tone =>
  m.disk.freeBytes < 10e9 ? "bad" : m.disk.freeBytes < 20e9 ? "warn" : "ok";
function loadTone(m: MachineView): Tone {
  const load = m.cpu.load[0];
  if (load === undefined || m.cpu.cores === 0) return "ok";
  return load > 2 * m.cpu.cores ? "bad" : load > m.cpu.cores ? "warn" : "ok";
}
const cpuTone = (m: MachineView): Tone => cpuShareTone(cpuPercent(m));

function uptimeText(s: number): string {
  const days = Math.floor(s / 86_400);
  if (days >= 1) return tx("{n} d", { n: days });
  const hours = Math.floor(s / 3600);
  return hours >= 1 ? `${hours} h` : `${Math.max(1, Math.floor(s / 60))} min`;
}

// The dialog's strip: one figure per thing worth a glance, in the order they go wrong.
export function pcFigures(m: MachineView): Figure[] {
  const pressure = pressureOf(m);
  const compressed = part(m, "compressed");
  const out: Figure[] = [
    {
      key: "pressure",
      label: tx("Memory pressure"),
      value: pressure.word,
      sub: compressed ? tx("{gb} compressed", { gb: gbOfKb(compressed) }) : "",
      tone: pressure.tone,
    },
  ];
  if (m.swap)
    out.push({
      key: "swap",
      label: tx("Swap"),
      value: gb(m.swap.usedBytes),
      sub:
        m.swapins > 0
          ? tx("of {total} · paging in", { total: gb(m.swap.totalBytes) })
          : tx("of {total}", { total: gb(m.swap.totalBytes) }),
      tone: worse(swapTone(m), m.swapins > 0 ? "warn" : "ok"),
    });
  out.push(
    {
      key: "cpu",
      label: "CPU",
      value: `${cpuPercent(m)} %`,
      sub: tx("{busy} of {cores} cores busy", {
        busy: one.format(m.cpu.busyCores),
        cores: m.cpu.cores,
      }),
      tone: cpuTone(m),
    },
    {
      key: "load",
      label: tx("Load"),
      value: m.cpu.load[0] === undefined ? "—" : one.format(m.cpu.load[0]),
      sub:
        m.cpu.load.length === 3
          ? tx("5/15 min: {five} · {fifteen}", {
              five: one.format(m.cpu.load[1] ?? 0),
              fifteen: one.format(m.cpu.load[2] ?? 0),
            })
          : "",
      tone: loadTone(m),
    },
    {
      key: "disk",
      label: tx("Free disk"),
      value: gb(m.disk.freeBytes),
      sub: m.disk.totalBytes
        ? tx("{n} % used", {
            n: whole.format(100 - (m.disk.freeBytes / m.disk.totalBytes) * 100),
          })
        : "",
      tone: diskTone(m),
    },
  );
  if (m.procs)
    out.push({
      key: "procs",
      label: tx("Processes"),
      value: whole.format(m.procs.total),
      sub: tx("{n} node or bun", { n: m.procs.runtimes }),
      tone: "ok",
    });
  if (m.battery)
    out.push({
      key: "battery",
      label: tx("Battery"),
      value: `${m.battery.percent} %`,
      sub: [m.battery.onAc ? tx("on the charger") : m.battery.state, m.battery.remaining]
        .filter(Boolean)
        .join(" · "),
      tone: !m.battery.onAc && m.battery.percent < 20 ? "warn" : "ok",
    });
  if (m.uptimeS !== null)
    out.push({
      key: "uptime",
      label: tx("On for"),
      value: uptimeText(m.uptimeS),
      sub: tx("since it started"),
      tone: "ok",
    });
  return out;
}

// The bar's PC group: CPU, memory in use, swap and free disk, each with its tone.
export function barFigures(m: MachineView): Figure[] {
  const used = usedKb(m);
  const pressure = pressureOf(m);
  return [
    { key: "cpu", label: "CPU", value: `${cpuPercent(m)} %`, sub: "", tone: cpuTone(m) },
    {
      key: "ram",
      label: "RAM",
      value: used === null ? "—" : gbOfTotal(used * 1024, m.memory.totalKb * 1024),
      sub: pressure.word,
      tone: pressure.tone,
    },
    ...(m.swap
      ? [
          {
            key: "swap",
            label: tx("swap"),
            value: gb(m.swap.usedBytes),
            sub: "",
            tone: swapTone(m),
          },
        ]
      : []),
    { key: "disk", label: tx("disk"), value: gb(m.disk.freeBytes), sub: "", tone: diskTone(m) },
  ];
}

// The one figure the bar keeps below 1700 px: the worst, or the CPU when all are fine.
export function worstFigure(m: MachineView): Figure {
  const all = barFigures(m);
  return (
    all.find((f) => f.tone === "bad") ?? all.find((f) => f.tone === "warn") ?? (all[0] as Figure)
  );
}

export const MEMORY_PART: Record<MemoryPart, string> = {
  app: tx("Apps"),
  kernel: tx("Kernel"),
  gpu: "GPU",
  compressed: tx("Compressed"),
  cache: tx("File cache"),
  free: tx("Free", { ctx: "memory" }),
};

export const USER_GROUP: Record<UserGroup, string> = {
  agents: tx("Agents"),
  terminals: tx("Terminals"),
  "agentic-os": "Agentic OS",
  "dev-stacks": tx("Dev servers"),
  browsers: tx("Browsers"),
  corporate: tx("Company software"),
  system: tx("System"),
  apps: tx("Other apps"),
};
