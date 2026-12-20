import type { ReactNode } from "react";
import type { Load } from "../../../server/features/system/load.ts";
import type { MachineView } from "../../../shared/machine-view.ts";
import { t as tx } from "../../i18n.ts";
import { currentMachine, switchMachine } from "../../machine.ts";
import { ErrorState, SkeletonRows } from "../../ui.tsx";
import { useMachines } from "../machines/queries.ts";
import {
  barFigures,
  byShare,
  cpuPercent,
  cpuShareTone,
  gbOfTotal,
  TONE_TEXT,
  type Tone,
  usedKb,
} from "./pc-text.ts";

// The machines as the status bar and the System dialog's machine tab show them: the
// Mac from the hub's own snapshot, every worker from the hub's probe of its health (CPU and
// RAM, no process scan). Inspecting a machine opens the dialog; switching the tab to it is the
// machine switch's job, and says so.

type HostFigure = {
  key: string;
  label: string;
  value: string;
  share: number | null;
  tone: Tone;
};

const CPU = "CPU";
const RAM = "RAM";

// The Mac's CPU and RAM with how full each is, from the figures the dialog shows.
export function macFigures(m: MachineView): HostFigure[] {
  const [cpu, ram] = barFigures(m);
  const used = usedKb(m);
  return [
    {
      key: "cpu",
      label: CPU,
      value: cpu?.value ?? "—",
      share: cpuPercent(m),
      tone: cpu?.tone ?? "ok",
    },
    {
      key: "ram",
      label: RAM,
      value: ram?.value ?? "—",
      share: used === null || m.memory.totalKb === 0 ? null : (100 * used) / m.memory.totalKb,
      tone: ram?.tone ?? "ok",
    },
  ];
}

// A worker's CPU and RAM from its health; null when it sends none (older code, or a figure
// the hub refused). An unknown CPU (its first sample) reads "—" and draws no fill.
export function workerFigures(load: Load | null): HostFigure[] | null {
  if (!load) return null;
  const ram = (100 * load.ramUsed) / load.ramTotal;
  return [
    {
      key: "cpu",
      label: CPU,
      value: load.cpu === null ? "—" : `${Math.round(load.cpu)} %`,
      share: load.cpu,
      tone: load.cpu === null ? "ok" : cpuShareTone(load.cpu),
    },
    {
      key: "ram",
      label: RAM,
      value: gbOfTotal(load.ramUsed, load.ramTotal),
      share: ram,
      tone: byShare(ram, 80, 90),
    },
  ];
}

type Worker = {
  online: boolean;
  error: string | null;
  load: Load | null;
  waitingSignIn?: boolean;
};

// What the dot and the words say of a worker. A probe cannot tell an off machine from a silent
// one, so it never says "off": the dialog and the title carry the hub's whole reason.
export function workerState(m: Worker): { dot: string; words: string | null; tone: string } {
  if (!m.online && m.waitingSignIn)
    return { dot: "bg-warn", words: tx("waiting for sign-in"), tone: "text-warn" };
  if (!m.online) return { dot: "bg-bad", words: tx("no answer"), tone: "text-bad" };
  if (!m.load) return { dot: "bg-ok", words: tx("no figures"), tone: "text-ink-2" };
  return { dot: "bg-ok", words: null, tone: "" };
}

// The dialog's track under each figure, in the figure's tone.
const FILL: Record<Tone, string> = { ok: "bg-ink-2/70", warn: "bg-warn", bad: "bg-bad" };

// A figure as the bar reads it: how full it is, in percent, one grammar for CPU and
// RAM alike; no track. The exact value ("12/32 GB") stays in the block's title and the dialog,
// and the tone keeps its own source (the Mac's RAM goes by memory pressure, not by the share).
export function Meter({ f, className = "" }: { f: HostFigure; className?: string }) {
  return (
    <span className={`whitespace-nowrap tabular-nums ${TONE_TEXT[f.tone]} ${className}`}>
      <span className="text-ink-2">{f.label}</span>{" "}
      {f.share === null ? "—" : `${Math.round(f.share)} %`}
    </span>
  );
}

// One machine in the status bar: its name, a dot that says whether it answers, then its
// figures. A button when it opens the dialog, plain text when it cannot (the Mac's detail from
// a tab that works on a worker would show the worker).
export function HostBlock({
  name,
  dot,
  label,
  onOpen,
  children,
}: {
  name: string;
  dot: string;
  label: string;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const body = (
    <>
      <span className="flex items-center gap-1.5">
        <span aria-hidden className={`size-1.5 rounded-full ${dot}`} />
        <span className="max-w-[9rem] truncate font-medium text-ink">{name}</span>
      </span>
      {children}
    </>
  );
  const cls = "bar-btn gap-2.5 px-2 text-xs tabular-nums";
  return onOpen ? (
    <button type="button" aria-label={label} title={label} onClick={onOpen} className={cls}>
      {body}
    </button>
  ) : (
    <span title={label} className={cls}>
      {body}
    </span>
  );
}

// The Mac and the workers that answer, out of all; null until the machine list is read, so a
// failed read never shows as a fleet all online.
export function fleetCounts(
  machines: { online: boolean }[] | undefined,
): { online: number; total: number } | null {
  if (!machines) return null;
  return { online: 1 + machines.filter((m) => m.online).length, total: 1 + machines.length };
}

// Why a worker that answers shows no CPU or RAM.
export const noFigures = (version: string | null, hub: string | null | undefined) =>
  version === hub
    ? tx("No figures yet: they arrive with the next reading.")
    : tx("No figures: update it to this Mac’s code to see its CPU and RAM.");

// The door from a worker's card to switching this tab to it; none for the tab's own machine.
export function SwitchFooter({
  m,
  className,
}: {
  m: { id: string; label: string; online: boolean };
  className: string;
}) {
  if (!m.online || m.id === currentMachine) return null;
  return (
    <footer className={className}>
      <span className="min-w-0 truncate">
        {tx("Its processes and settings show once this tab works on it.")}
      </span>
      <button
        type="button"
        className="bar-btn h-7 shrink-0 text-xs"
        onClick={() => switchMachine(m.id)}
      >
        {tx("Switch this tab to {machine}", { machine: m.label })}
      </button>
    </footer>
  );
}

export const fleetNote = () =>
  tx("Read from each machine’s health every 15 s, with no process scan.");

const CARD = "rounded-xl border border-[var(--border-subtle)] bg-[var(--glass-surface-subtle)] p-4";

// The dialog's tab for the workers: each one's state, latency, CPU and RAM, read from the probe
// the hub already runs, and the door to switch this tab to it for its processes and settings.
export function MachinesView({ focus }: { focus: string | null }) {
  const q = useMachines();
  if (q.isError)
    return (
      <div className="p-4">
        <ErrorState
          error={q.error}
          title={tx("Could not read the machines")}
          onRetry={() => void q.refetch()}
        />
      </div>
    );
  if (!q.data)
    return (
      <div className="p-4">
        <SkeletonRows count={3} />
      </div>
    );
  const hub = q.data.version;
  return (
    <div className="flex flex-col gap-3 p-4">
      {q.data.machines.map((m) => {
        const state = workerState(m);
        const figures = workerFigures(m.load);
        return (
          <section
            key={m.id}
            aria-label={m.label}
            className={`${CARD} flex flex-col gap-3 ${focus === m.id ? "bg-white/[0.05]" : ""}`}
          >
            <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <span aria-hidden className={`size-2 rounded-full ${state.dot}`} />
              <h3 className="min-w-0 break-words font-medium text-ink">{m.label}</h3>
              <span className={`text-sm ${state.tone}`}>{state.words ?? tx("answers")}</span>
              {m.online && m.ms !== null && (
                <span className="ml-auto text-xs text-ink-2 tabular-nums">
                  {tx("{ms} ms to answer", { ms: m.ms })}
                </span>
              )}
            </header>
            {!m.online ? (
              <p className="text-sm text-ink-2">{m.error}</p>
            ) : figures ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {figures.map((f) => (
                  <div key={f.key} className="flex flex-col gap-1.5">
                    <span className="text-xs text-ink-2">{f.label}</span>
                    <span className={`text-lg tabular-nums ${TONE_TEXT[f.tone] || "text-ink"}`}>
                      {f.value}
                    </span>
                    <span
                      aria-hidden
                      className="block h-1.5 overflow-hidden rounded-full bg-white/8"
                    >
                      {f.share !== null && f.share > 0 && (
                        <span
                          className={`block h-full rounded-full ${FILL[f.tone]}`}
                          style={{ width: `${Math.min(100, f.share)}%` }}
                        />
                      )}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-ink-2">{noFigures(m.version, hub)}</p>
            )}
            <SwitchFooter m={m} className="flex flex-wrap items-center gap-3 text-xs text-ink-2" />
          </section>
        );
      })}
      <p className="text-xs text-ink-2">{fleetNote()}</p>
    </div>
  );
}
