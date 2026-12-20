import { useQuery } from "@tanstack/react-query";
import { t as tx } from "../../i18n.ts";
import { currentMachine } from "../../machine.ts";
import { ErrorState, InlineError, KpiStat, SkeletonRows } from "../../ui.tsx";
import { useMachines } from "../machines/queries.ts";
import {
  fleetCounts,
  fleetNote,
  macFigures,
  noFigures,
  SwitchFooter,
  workerFigures,
  workerState,
} from "../system/hosts.tsx";
import { openSystem } from "../system/open.ts";
import { gbOfKb, pressureOf, TONE_TEXT } from "../system/pc-text.ts";
import { hubSystemOptions } from "../system/queries.ts";
import { useWaiting } from "../terminals/attention.tsx";
import { HARNESS_LABEL, hubTerminalsOptions } from "../terminals/queries.ts";
import { countAgents } from "./queries.ts";

// Fleet Monitor: parallel hardware cards for the Mac hub and
// configured workers, reusing the hub's existing snapshots with zero extra Windows CIM scans.
export function FleetMonitor() {
  const sys = useQuery(hubSystemOptions);
  const machines = useMachines();
  // The Mac's own terminals, also from a tab that works on a worker.
  const terminals = useQuery(hubTerminalsOptions);

  // Unknown ("—") until read, and while a read fails: never a 0 that only means "no answer".
  const liveTerminals = terminals.data?.terminals.filter((t) => t.state === "running") ?? null;
  const live = liveTerminals?.length ?? "—";
  // The same rule as Activity's "Waiting": a question, or a finished turn not yet seen.
  const unread = useWaiting();
  const waitingCount = liveTerminals
    ? countAgents(liveTerminals, () => undefined, unread).waiting
    : null;
  const harnessCounts = new Map<string, number>();
  for (const t of liveTerminals ?? []) {
    harnessCounts.set(t.harness, (harnessCounts.get(t.harness) ?? 0) + 1);
  }

  const mac = sys.data?.machine ?? null;
  const macFigs = mac ? macFigures(mac) : null;
  const macCpu = macFigs?.[0] ?? null;
  const macRam = macFigs?.[1] ?? null;
  const pressure = mac ? pressureOf(mac) : null;

  const workers = machines.data?.machines ?? [];
  const counts = fleetCounts(machines.data?.machines);
  const hubVersion = machines.data?.version;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      {/* Left Fleet rail */}
      <aside
        aria-label={tx("Fleet summary")}
        className="flex shrink-0 flex-col gap-3 border-b border-glass-line bg-glass p-3 backdrop-blur-md lg:w-72 lg:border-r lg:border-b-0 lg:overflow-y-auto"
      >
        <div className="rounded-xl border border-[color-mix(in_oklab,var(--block,var(--blk-blue))_45%,transparent)] bg-[color-mix(in_oklab,var(--block,var(--blk-blue))_14%,var(--surface-card))] p-3 shadow-[var(--border-specular)]">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-semibold text-sm text-ink">{tx("Fleet")}</h2>
            {counts && (
              <span className="text-2xs text-ink-2 tabular-nums">
                {tx("{online} of {total}", { online: counts.online, total: counts.total })}
              </span>
            )}
          </div>
          <div className="mt-3 flex items-start justify-between gap-2">
            <KpiStat
              compact
              label={tx("Online")}
              value={counts ? `${counts.online}/${counts.total}` : "—"}
            />
            <KpiStat compact label={tx("Live")} value={live} />
            <KpiStat
              compact
              label={tx("Waiting")}
              value={waitingCount ?? "—"}
              tone={waitingCount ? "warn" : undefined}
            />
          </div>
        </div>

        <div className="flex flex-col divide-y divide-white/[0.06]">
          <div className="flex flex-col gap-1.5 py-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-ink">Mac</span>
              <span className="flex items-center gap-1.5 text-2xs text-ok">
                <span aria-hidden className="size-1.5 rounded-full bg-ok" />
                {tx("online")}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-2xs tabular-nums">
              <div>
                <span className="block text-caps text-ink-2 uppercase">CPU</span>
                <span className="font-medium text-ink">
                  {macCpu?.share != null ? `${Math.round(macCpu.share)} %` : "—"}
                </span>
              </div>
              <div>
                <span className="block text-caps text-ink-2 uppercase">RAM</span>
                <span className="font-medium text-ink">
                  {macRam?.share != null ? `${Math.round(macRam.share)} %` : "—"}
                </span>
              </div>
              <div>
                <span className="block text-caps text-ink-2 uppercase">{tx("Live")}</span>
                <span className="font-medium text-ink">{live}</span>
              </div>
            </div>
          </div>

          {workers.map((w) => {
            const st = workerState(w);
            const figs = workerFigures(w.load);
            return (
              <div key={w.id} className="flex flex-col gap-1.5 py-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-medium text-ink">{w.label}</span>
                  <span
                    className={`flex shrink-0 items-center gap-1.5 text-2xs ${st.tone || "text-ok"}`}
                  >
                    <span aria-hidden className={`size-1.5 rounded-full ${st.dot}`} />
                    {st.words ?? tx("online")}
                  </span>
                </div>
                {figs && (
                  <div className="grid grid-cols-2 gap-2 text-2xs tabular-nums">
                    <div>
                      <span className="block text-caps text-ink-2 uppercase">CPU</span>
                      <span className="font-medium text-ink">
                        {figs[0]?.share != null ? `${Math.round(figs[0].share)} %` : "—"}
                      </span>
                    </div>
                    <div>
                      <span className="block text-caps text-ink-2 uppercase">RAM</span>
                      <span className="font-medium text-ink">
                        {figs[1]?.share != null ? `${Math.round(figs[1].share)} %` : "—"}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </aside>

      {/* Main Fleet cards */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-4 lg:p-6">
        <div className="grid grid-cols-2 gap-4 border-b border-white/[0.08] pb-4 sm:grid-cols-4">
          <KpiStat
            label={tx("Machines online")}
            value={counts?.online ?? "—"}
            unit={counts ? `/ ${counts.total}` : undefined}
            tone={counts ? (counts.online < counts.total ? "warn" : "ok") : undefined}
          />
          <KpiStat
            label="Mac CPU"
            value={macCpu?.share != null ? Math.round(macCpu.share) : "—"}
            unit={macCpu?.share != null ? "%" : undefined}
            progress={macCpu?.share ?? undefined}
            tone={macCpu?.tone}
            sub={mac ? tx("{n} cores", { n: mac.cpu.cores }) : undefined}
          />
          <KpiStat
            label="Mac RAM"
            value={macRam?.share != null ? Math.round(macRam.share) : "—"}
            unit={macRam?.share != null ? "%" : undefined}
            progress={macRam?.share ?? undefined}
            tone={macRam?.tone}
            sub={mac ? gbOfKb(mac.memory.totalKb) : undefined}
          />
          <KpiStat
            label={tx("Live terminals")}
            value={live}
            sub={
              waitingCount === null
                ? undefined
                : waitingCount > 0
                  ? tx("{n} waiting", { n: waitingCount })
                  : tx("None waiting")
            }
          />
        </div>

        {machines.isError && (
          <ErrorState
            error={machines.error}
            title={tx("Could not read the machines")}
            onRetry={() => void machines.refetch()}
          />
        )}

        <div className="grid gap-4 xl:grid-cols-2">
          {/* Hub (Mac) card */}
          <section aria-label="Mac" className="surface-card flex flex-col gap-4 p-5">
            <header className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-semibold text-base text-ink">Mac (Hub)</h3>
                <p className="mt-0.5 text-xs text-ink-2">
                  {mac
                    ? `${mac.cpu.cores} CPU · ${gbOfKb(mac.memory.totalKb)} RAM · ${tx("Disk free {size}", { size: gbOfKb(mac.disk.freeBytes / 1024) })}`
                    : tx("Local host")}
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-ok/35 bg-ok/12 px-2.5 py-0.5 text-xs text-ok">
                <span aria-hidden className="size-1.5 rounded-full bg-ok" />
                {tx("online")}
              </span>
            </header>

            {sys.isError ? (
              <ErrorState
                error={sys.error}
                title={tx("Could not read the Mac")}
                onRetry={() => void sys.refetch()}
              />
            ) : sys.isPending ? (
              <SkeletonRows count={2} />
            ) : mac ? (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <KpiStat
                  compact
                  label="CPU"
                  value={macCpu?.value ?? "—"}
                  progress={macCpu?.share ?? undefined}
                  tone={macCpu?.tone}
                />
                <KpiStat
                  compact
                  label="RAM"
                  value={macRam?.value ?? "—"}
                  progress={macRam?.share ?? undefined}
                  tone={macRam?.tone}
                />
                <KpiStat
                  compact
                  label={tx("Pressure")}
                  value={pressure?.word ?? "—"}
                  tone={pressure?.tone}
                />
                <KpiStat
                  compact
                  label={tx("Disk free")}
                  value={gbOfKb(mac.disk.freeBytes / 1024)}
                />
              </div>
            ) : (
              <p className="text-xs text-ink-2">
                {tx("No reading of the Mac yet: it is read every 30 seconds, on macOS only.")}
              </p>
            )}

            <div className="flex flex-col gap-2 border-t border-white/[0.06] pt-3">
              <span className="text-caps font-semibold uppercase tracking-[0.07em] text-ink-2">
                {tx("Active harnesses")}
              </span>
              {terminals.isError ? (
                <InlineError className="text-xs">
                  {tx("Could not read the Mac's terminals.")}
                </InlineError>
              ) : !liveTerminals ? (
                <SkeletonRows count={1} />
              ) : harnessCounts.size > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {[...harnessCounts.entries()].map(([h, n]) => (
                    <span
                      key={h}
                      className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-xs text-ink-2 tabular-nums"
                    >
                      {HARNESS_LABEL[h as keyof typeof HARNESS_LABEL] ?? h} · {n}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-ink-2">{tx("No active sessions.")}</p>
              )}
            </div>

            {currentMachine === "" && (
              <footer className="mt-auto flex justify-end border-t border-white/[0.06] pt-3">
                <button
                  type="button"
                  className="bar-btn h-7 text-xs"
                  onClick={() => openSystem("pc")}
                >
                  {tx("Inspect Mac details")}
                </button>
              </footer>
            )}
          </section>

          {/* Worker cards */}
          {workers.map((w) => {
            const st = workerState(w);
            const figs = workerFigures(w.load);
            return (
              <section
                key={w.id}
                aria-label={w.label}
                className={`surface-card flex flex-col gap-4 p-5 ${!w.online ? "border-bad/30" : ""}`}
              >
                <header className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold text-base text-ink">{w.label}</h3>
                    <p className="mt-0.5 text-xs text-ink-2">
                      {w.online && w.ms !== null
                        ? tx("{ms} ms to answer", { ms: w.ms })
                        : tx("Remote worker")}
                    </p>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs ${
                      w.online
                        ? "border-ok/35 bg-ok/12 text-ok"
                        : "border-bad/35 bg-bad/12 text-bad"
                    }`}
                  >
                    <span aria-hidden className={`size-1.5 rounded-full ${st.dot}`} />
                    {st.words ?? tx("answers")}
                  </span>
                </header>

                {!w.online ? (
                  <p className="break-words text-xs text-ink-2">{w.error}</p>
                ) : figs ? (
                  <div className="grid grid-cols-2 gap-4">
                    {figs.map((f) => (
                      <KpiStat
                        key={f.key}
                        compact
                        label={f.label}
                        value={f.value}
                        progress={f.share ?? undefined}
                        tone={f.tone}
                        className={TONE_TEXT[f.tone]}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-ink-2">{noFigures(w.version, hubVersion)}</p>
                )}

                <SwitchFooter
                  m={w}
                  className="mt-auto flex items-center justify-between gap-3 border-t border-white/[0.06] pt-3 text-xs text-ink-2"
                />
              </section>
            );
          })}
        </div>

        <p className="text-xs text-ink-2">{fleetNote()}</p>
      </div>
    </div>
  );
}
