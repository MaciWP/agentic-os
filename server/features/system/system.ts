import type { Database } from "bun:sqlite";
import type { MachineView } from "../../../shared/machine-view.ts";
import { agentDefault } from "../../config-host.ts";
import { type ProcRow, psTree, treeUsage, type Usage } from "../monitor/monitor.ts";
import type { Terminals } from "../terminals/contract.ts";
import type { AwakeState, KeepAwake } from "./keep-awake.ts";
import { withPace } from "./pace.ts";
import { type PlanUsage, readAgyUsage, readCodexUsage, readPlanUsage } from "./plan-usage.ts";

// What the app costs right now, for the top bar: the server, the PTY host, each running
// terminal, whether the Mac is kept awake, and each harness's subscription use.

export type Plans = { claude: PlanUsage; codex: PlanUsage; grok: PlanUsage; agy: PlanUsage };

// The PTY host while connected: its pid, and whether it runs older code than the server's
// (kept while its terminals run, so new terminals still get the old launch flags).
export type HostInfo = { pid: number; stale: boolean };

// The terminal's own id; the client names it from the terminals list it already has.
export type SystemTerminal = { id: string; cpu: number | null; rssKb: number | null };

export type MemoryLevel = "ok" | "warn" | "critical";

export type SystemSnapshot = {
  // The server with its helpers (ps, git, caffeinate). The PTY host alone: its children are
  // the terminals, counted apart. null when the process was not found.
  app: { server: Usage | null; host: Usage | null; hostStale: boolean };
  terminals: SystemTerminal[];
  awake: AwakeState;
  plans: Plans;
  // How short of memory the Mac is; "ok" also when nothing has measured it yet.
  memory: MemoryLevel;
  // What the memory guard holds paused (machine/guard.ts); empty where it does not run.
  paused: { key: string; label: string; mb: number; pausedAt: string }[];
  // The Mac as the machine sampler last read it; null off macOS or before its first tick.
  machine: MachineView | null;
};

// ponytail: Grok keeps no plan limits on disk (only each session's context use), and `grok
// usage --json` (1.0.112) refuses outside its own /usage, even with a Grok session open
// (checked 2026-12-14); read it when that command answers.
const GROK: PlanUsage = { error: "no_source" };

// Each harness's plan, and with the app's database each window's pace (pace.ts).
export const readPlans = async (
  bins: { codex?: string; agy?: string } = {},
  db?: Database,
): Promise<Plans> => {
  const [claude, codex, agy] = await Promise.all([
    readPlanUsage(),
    readCodexUsage(bins.codex ?? agentDefault("codex")),
    readAgyUsage(bins.agy ?? agentDefault("agy")),
  ]);
  const pace = (harness: string, plan: PlanUsage) => (db ? withPace(db, harness, plan) : plan);
  return {
    claude: pace("claude", claude),
    codex: pace("codex", codex),
    grok: GROK,
    agy: pace("agy", agy),
  };
};

export type SystemDeps = {
  terminals: Terminals;
  // The PTY host while connected (HostClient.hostInfo). It is the server's child when the server
  // started it, so it is passed as a root of its own: the server's cost stops at it.
  hostInfo?: () => Promise<HostInfo | null>;
  keepAwake?: KeepAwake;
  memory?: () => MemoryLevel;
  paused?: () => readonly { key: string; label: string; mb: number; pausedAt: string }[];
  ps?: () => Promise<ProcRow[]>;
  plans?: () => Promise<Plans>;
  machine?: () => MachineView | null;
  serverPid?: number;
};

export async function systemSnapshot(deps: SystemDeps): Promise<SystemSnapshot> {
  const serverPid = deps.serverPid ?? process.pid;
  const [list, rows, host, plans] = await Promise.all([
    deps.terminals.list(),
    (deps.ps ?? psTree)(),
    deps.hostInfo?.() ?? Promise.resolve(null),
    (deps.plans ?? (() => readPlans()))(),
  ]);
  const running = list.filter((t) => t.state === "running");
  const pids = running.flatMap((t) => (t.pid === null ? [] : [t.pid]));
  const usage = treeUsage(rows, [serverPid, ...(host ? [host.pid] : []), ...pids]);
  const hostRow = host === null ? undefined : rows.find((r) => r.pid === host.pid);
  return {
    app: {
      server: usage.get(serverPid) ?? null,
      host: hostRow ? { cpu: hostRow.cpu, rssKb: hostRow.rssKb } : null,
      hostStale: host?.stale ?? false,
    },
    terminals: running.map((t) => {
      const u = t.pid === null ? undefined : usage.get(t.pid);
      return { id: t.id, cpu: u?.cpu ?? null, rssKb: u?.rssKb ?? null };
    }),
    awake: deps.keepAwake?.state() ?? { held: false, since: null, screen: null },
    plans,
    memory: deps.memory?.() ?? "ok",
    paused: (deps.paused?.() ?? []).map(({ key, label, mb, pausedAt }) => ({
      key,
      label,
      mb,
      pausedAt,
    })),
    machine: deps.machine?.() ?? null,
  };
}
