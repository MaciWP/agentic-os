import type { ReactNode } from "react";
import type { Load } from "../../../server/features/system/load.ts";
import type { MachineView } from "../../../shared/machine-view.ts";
import { t as tx } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { currentMachine, switchMachine } from "../../machine.ts";
import { ErrorState, SkeletonRows } from "../../ui.tsx";
import { useMachines } from "../machines/queries.ts";
import { barFigures, cpuPercent, TONE_TEXT, type Tone, usedKb } from "./pc-text.ts";

// The machines as the status bar and the System dialog's machine tab show them (round 10): the
// Mac from the hub's own snapshot, every worker from the hub's probe of its health (CPU and
// RAM, no process scan). Inspecting a machine opens the dialog; switching the tab to it is the
// machine switch's job, and says so.

export type HostFigure = {
  key: string;
  label: string;
  value: string;
  share: number | null;
  tone: Tone;
};

const GB = 1024 ** 3;
const one = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const CPU = "CPU";
const RAM = "RAM";
const byShare = (share: number, warn: number, bad: number): Tone =>
  share >= bad ? "bad" : share >= warn ? "warn" : "ok";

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
      tone: load.cpu === null ? "ok" : byShare(load.cpu, 70, 90),
    },
    {
      key: "ram",
      label: RAM,
      value: `${one.format(load.ramUsed / GB)}/${whole.format(load.ramTotal / GB)} GB`,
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

// A figure as the bar reads it (round 12): how full it is, in percent, one grammar for CPU and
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

const CARD = "rounded-lg border border-line bg-bg p-4 shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]";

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
              <p className="text-sm text-ink-2">
                {m.version === hub
                  ? tx("No figures yet: they arrive with the next reading.")
                  : tx("No figures: update it to this Mac’s code to see its CPU and RAM.")}
              </p>
            )}
            {m.online && m.id !== currentMachine && (
              <footer className="flex flex-wrap items-center gap-3 text-xs text-ink-2">
                <span>{tx("Its processes and settings show once this tab works on it.")}</span>
                <button
                  type="button"
                  className="bar-btn h-7 text-xs"
                  onClick={() => switchMachine(m.id)}
                >
                  {tx("Switch this tab to {machine}", { machine: m.label })}
                </button>
              </footer>
            )}
          </section>
        );
      })}
      <p className="text-xs text-ink-2">
        {tx("Read from each machine’s health every 15 s, with no process scan.")}
      </p>
    </div>
  );
}
