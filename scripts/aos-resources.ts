import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { z } from "zod";
import { ProcessesConfig } from "../server/config.ts";
import { DATA_DIR, readConfig } from "../server/config-host.ts";
import { EPISODES_FILE, type Episode, readEpisodes } from "../server/features/machine/episodes.ts";
import type { Attributed } from "../server/features/machine/sample.ts";
import {
  MACHINE_KEY,
  type MachineTick,
  machineRoots,
  reader,
} from "../server/features/machine/sampler.ts";
import { MACHINE_ROLLUP, openTelemetry, telemetryPath } from "../server/telemetry/store.ts";
import { parseSince } from "./aos-trace.ts";

// `aos resources` (pain C6): the Mac now, grouped by who uses it, and the last episodes
// when it ran short. It reads the Mac itself (two reads 2 s apart for CPU, as `top -l 2`), so it
// answers with the server down; the episodes come from the sampler's file.

export type ResourcesArgs = { since?: string; json?: boolean };

// What the CLI needs of each terminal to tell agents apart; [] when the server is down.
const TerminalRow = z.object({
  id: z.string(),
  harness: z.string(),
  location: z.string(),
  state: z.string(),
  pid: z.number().nullable(),
});
export type TerminalRow = z.infer<typeof TerminalRow>;
export const parseTerminals = (raw: unknown) => z.array(TerminalRow).parse(raw);

const PRESSURE: Record<number, string> = { 1: "ok", 2: "warning", 4: "critical" };
const GiB = 1024 * 1024;
const gib = (kb: number) => `${(kb / GiB).toFixed(1)} GiB`;
const DAY = 86_400_000;

// --since: a span as every aos command reads it (parseSince), or here also an ISO time.
function sinceMs(since: string | undefined, now: number): number {
  if (since === undefined || /^\d+[smhd]$/.test(since)) return now - parseSince(since, 7 * DAY);
  const at = Date.parse(since);
  if (Number.isNaN(at))
    throw new Error(`--since takes a span like 24h or 7d, or an ISO time, not ${since}`);
  return at;
}

const sum = (gs: Attributed[]) => gs.reduce((s, g) => s + g.kb, 0);
const byGroup = (gs: Attributed[]) => {
  const m = new Map<string, number>();
  for (const g of gs) m.set(g.group, (m.get(g.group) ?? 0) + g.kb);
  return [...m].sort((a, b) => b[1] - a[1]);
};

// The sampler's stored minutes since the cut: per group its average and peak memory and its
// average CPU, and the minutes under memory pressure. Past 7 days the rows are 3-hour folds
// (MACHINE_ROLLUP), so pressure there counts 3-hour rows, and the line says so.
export function historyLine(db: Database, since: number, now = Date.now()): string {
  const from = Math.floor(since / 60_000);
  const rows = db
    .query<{ key: string; n: number; sum: number; max: number; first: number }, [number]>(
      `SELECT key, sum(n) AS n, sum(sum) AS sum, max(max) AS max, min(minute) AS first
       FROM histo_minute WHERE metric = 'process' AND key LIKE 'machine %' AND minute >= ?
       GROUP BY key`,
    )
    .all(from);
  if (!rows.length)
    return `Stored history: no sampler minutes since ${new Date(since).toISOString()}`;
  const by = new Map(rows.map((r) => [r.key, r]));
  const first = Math.min(...rows.map((r) => r.first));
  const groups = rows
    .filter((r) => r.key.endsWith(" MB"))
    .sort((a, b) => b.sum / b.n - a.sum / a.n)
    .map((r) => {
      const g = r.key.slice(MACHINE_KEY.prefix.length, -" MB".length);
      const cores = by.get(`${MACHINE_KEY.prefix}${g} cores`);
      return `${g} ${gib((r.sum / r.n) * 1024)} avg, ${gib(r.max * 1024)} peak${cores ? `, ${(cores.sum / cores.n).toFixed(2)} cores` : ""}`;
    });
  const pressed = (level: number) =>
    db
      .query<{ n: number }, [string, number, number]>(
        "SELECT count(*) AS n FROM histo_minute WHERE metric = 'process' AND key = ? AND minute >= ? AND max >= ?",
      )
      .get(MACHINE_KEY.pressure, from, level)?.n ?? 0;
  return [
    `Stored history since ${new Date(first * 60_000).toISOString()}: ${groups.join(" · ")}`,
    `Minutes under memory pressure: warning or worse ${pressed(2)}, critical ${pressed(4)}${since < now - MACHINE_ROLLUP.after ? ` (3-hour rows before ${new Date(now - MACHINE_ROLLUP.after).toISOString()})` : ""}`,
  ].join("\n");
}

export function render(
  t: MachineTick,
  seconds: number,
  eps: Episode[],
  since: number,
  // Why the agents are not told apart (no terminal list), or null when they are.
  noList: string | null,
): string {
  const cores = (g: Attributed) => g.cpuS / seconds;
  const agents = t.groups.filter((g) => g.group === "agents");
  const harness = new Map<string, { kb: number; n: number }>();
  for (const a of agents) {
    const h = a.label.split(" ")[0] ?? "agent";
    const x = harness.get(h) ?? { kb: 0, n: 0 };
    harness.set(h, { kb: x.kb + a.kb, n: x.n + 1 });
  }
  const top = [...t.groups].sort((a, b) => b.kb - a.kb).slice(0, 8);
  const busiest = [...t.groups].sort((a, b) => cores(b) - cores(a)).slice(0, 5);
  const lines = [
    `Now ${new Date(t.at).toISOString()}: memory pressure ${PRESSURE[t.pressure] ?? t.pressure} · busy ${t.busyCores}/${t.cores} cores · free disk ${(t.freeDiskBytes / 1e9).toFixed(0)} GB · groups add up to the system total within ${t.gap === null ? "?" : `${(t.gap * 100).toFixed(1)} %`}`,
    `Memory by group (${gib(sum(t.groups))}): ${byGroup(t.groups)
      .map(([g, kb]) => `${g} ${gib(kb)}`)
      .join(" · ")}`,
    t.outside
      ? `Outside the groups: kernel (wired) ${gib(t.outside.kernelKb)} · compressor ${gib(t.outside.compressorKb)} · file cache ${gib(t.outside.cacheKb)} · GPU ${gib(t.outside.gpuKb)}, already inside the footprints of whoever drew it`
      : "Outside the groups: vm_stat unreadable",
    noList === null
      ? `Agents by harness: ${[...harness].map(([h, x]) => `${h} ${gib(x.kb)} (${x.n})`).join(" · ") || "none running"}`
      : `Agents by harness: ${noList}, so terminals are not told apart from other processes`,
    `Largest: ${top.map((g) => `${g.label} ${gib(g.kb)}`).join(", ")}`,
    `Busiest over ${seconds} s: ${busiest.map((g) => `${g.label} ${cores(g).toFixed(2)} cores`).join(", ")}`,
  ];
  const recent = eps.filter((e) => Date.parse(e.start) >= since);
  lines.push(`Episodes since ${new Date(since).toISOString()}: ${recent.length}`);
  for (const e of recent.slice(0, 10))
    lines.push(
      `  ${e.start} → ${e.end} ${e.reasons.join(",")} · peak: ${e.atPeak.map((p) => `${p.label} ${p.mb} MB`).join(", ")}${e.grewBefore ? ` · grew before: ${e.grewBefore.label} +${e.grewBefore.mb} MB` : ""}`,
    );
  return lines.join("\n");
}

function history(dataDir: string, since: number, now: number): string {
  let db: Database | null = null;
  try {
    db = openTelemetry(telemetryPath(dataDir, "server"), true);
    return historyLine(db, since, now);
  } catch (err) {
    return `Stored history: telemetry.db unreadable (${err instanceof Error ? err.message : String(err)})`;
  } finally {
    db?.close();
  }
}

export async function runResources(
  a: ResourcesArgs,
  out: (s: string) => void,
  terminals: () => Promise<TerminalRow[]>,
  dataDir = DATA_DIR,
  now = Date.now(),
): Promise<number> {
  const since = sinceMs(a.since, now);
  let list: TerminalRow[] | null = null;
  let noList: string | null = null;
  try {
    list = await terminals();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // aos.ts's Unreachable says "cannot reach <origin>": the server is down. A 5xx, a 401, a
    // timeout or a zod failure is a list the server failed to give, and says so.
    noList = /^cannot reach /.test(message)
      ? "server down"
      : `terminal list unavailable (${message})`;
  }
  // Without the terminal list the app's own pids would swallow every agent: no roots then.
  const supervisor = Number(
    (
      await Bun.file(join(dataDir, "supervisor.pid"))
        .text()
        .catch(() => "")
    ).trim(),
  );
  const roots = list
    ? await machineRoots(
        { list: async () => list as never },
        undefined,
        supervisor > 1 ? [supervisor] : [],
      )
    : [];
  // The owner's corporate and dev process names, as the server groups them.
  const names = readConfig(
    join(dataDir, "config.json"),
    z.object({ processes: ProcessesConfig }),
    () => [],
  ).processes;
  const read = reader(names);
  await read(roots);
  const t0 = Date.now();
  await Bun.sleep(2000);
  const tick = await read(roots);
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  const { episodes, skipped } = readEpisodes(join(dataDir, EPISODES_FILE));
  if (a.json) out(JSON.stringify({ now: tick, seconds, episodes, skipped }, null, 2));
  else out(`${render(tick, seconds, episodes, since, noList)}\n${history(dataDir, since, now)}`);
  return 0;
}
