import type { Fit, JudgeReport } from "../../../server/features/usage/judge.ts";
import type { LogPoseReport } from "../../../server/features/usage/logpose.ts";
import { useAccess } from "../../access.ts";
import { LOCALE } from "../../locale.ts";
import { errorText } from "../../ui.tsx";
import { pct, share, widthOf } from "./charts.tsx";
import { Box, Label, Note, Table } from "./kit.tsx";
import { useJudge } from "./queries.ts";

// Does Log Pose set the right effort, advisor gauge and dictation fixes? Two readings: leads
// from the turns themselves, with no model, and the verdicts of a weekly judge (Sonnet) that
// reads each prompt without the level or gauge the mod set. The judge only says what it would
// have set; the page compares.

const FIT = [
  { key: "under", name: "falls short", color: "var(--cat-1)" },
  { key: "ok", name: "on target", color: "var(--cat-other)" },
  { key: "over", name: "overshoots", color: "var(--cat-2)" },
] as const;

export const fitTotal = (f: Fit) => f.under + f.ok + f.over;
export const fitShare = (f: Fit) => (fitTotal(f) > 0 ? f.ok / fitTotal(f) : null);

const USD = new Intl.NumberFormat(LOCALE, { style: "currency", currency: "USD" });
const usd = (n: number) => USD.format(n);
const when = (iso: string) =>
  new Date(iso).toLocaleString(LOCALE, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const day = (iso: string) =>
  new Date(iso).toLocaleDateString(LOCALE, { day: "numeric", month: "short" });

// The judge's last pass and the button that runs one over this period, with its price.
export function JudgeNote({ j }: { j: JudgeReport }) {
  const judge = useJudge();
  // A pass spends on a model run, so the server takes it from the Mac only.
  const remote = useAccess().data?.desktop === false;
  const last = j.last;
  const busy = j.running || judge.isPending;
  const price = j.estimate.usd === null ? "" : ` · ≈${usd(j.estimate.usd)}`;
  const failed = last?.state === "failed" || judge.isError;
  return (
    <Note
      tone={failed ? "bad" : "info"}
      title="Weekly judge: Sonnet reads each prompt without seeing the level or gauge the mod set"
      action={
        <button
          type="button"
          className="btn"
          disabled={busy || remote || !j.available || j.turns === 0}
          title={
            remote
              ? "Run it from the Mac: it spends on a Sonnet call"
              : j.available
                ? undefined
                : "This server cannot call Claude"
          }
          onClick={() => judge.mutate(j.span)}
        >
          {busy ? "Judging…" : `${j.judged > 0 ? "Repeat" : "Judge this period"}${price}`}
        </button>
      }
    >
      <span className="flex flex-col gap-0.5">
        <span>
          {j.judged} of {j.turns} turns in this period have a verdict.{" "}
          {j.auto
            ? "Each Monday it judges only the previous week; the button judges this period."
            : "The Monday pass is off; the button judges this period."}
        </span>
        {last && (
          <span>
            {last.state === "running"
              ? `Judging ${day(last.from)} to ${day(last.to)}: ${last.judged} of ${last.turns} turns.`
              : `Last pass on ${when(last.startedAt)} (${last.trigger === "auto" ? "automatic" : "manual"}), ${day(last.from)} to ${day(last.to)}: ${last.judged} of ${last.turns} turns, ${usd(last.usd)}.`}
            {last.state === "capped" && " Stopped at the $5 cap."}
            {last.state === "failed" && ` Failed: ${last.error ?? "no reason given"}.`}
            {last.unmatched > 0 &&
              ` ${last.unmatched} turns not judged: their transcript has no prompt.`}
          </span>
        )}
        {judge.isError && <span>{errorText(judge.error)}</span>}
      </span>
    </Note>
  );
}

function FitLegend() {
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-2">
      {FIT.map((f) => (
        <span key={f.key} className="flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-[2px]" style={{ background: f.color }} />
          {f.name}
        </span>
      ))}
    </p>
  );
}

// One stacked bar per row: the turns short of the judge's level, on it and past it.
function FitBars({ rows }: { rows: { name: string; fit: Fit }[] }) {
  return (
    <ul className="flex flex-col gap-1.5 text-[12px]">
      {rows.map(({ name, fit }) => {
        const total = fitTotal(fit);
        return (
          <li key={name} className="flex items-center gap-2">
            <span className="w-16 shrink-0 font-mono">{name}</span>
            <span className="flex h-2.5 min-w-0 flex-1 gap-[2px]">
              {FIT.map((f) =>
                fit[f.key] > 0 ? (
                  <span
                    key={f.key}
                    className="h-full first:rounded-l-[2px] last:rounded-r-[4px]"
                    style={{ width: widthOf(share(fit[f.key], total)), background: f.color }}
                    title={`${name} · ${f.name}: ${fit[f.key]} of ${total}`}
                  />
                ) : null,
              )}
            </span>
            <span className="min-w-24 shrink-0 text-right font-mono whitespace-nowrap tabular-nums">
              {fit.ok} of {total} · {pct(share(fit.ok, total))}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

// The mod's level against the judge's, by the level it chose; then the level that ran, which
// your own floor may have lifted.
export function EffortFit({ j, floor }: { j: JudgeReport; floor: string | null }) {
  const applied = fitShare(j.effort.applied);
  return (
    <section aria-label="Does it pick the effort well?" className="flex min-w-0 flex-col gap-2">
      <Label>
        Does it pick the effort well? · the mod's level against the one the judge would set
      </Label>
      {j.judged === 0 ? (
        <p className="text-[12px] text-ink-2">No judge verdicts in this period.</p>
      ) : (
        <>
          <FitLegend />
          <FitBars rows={j.byChosen.map((r) => ({ name: r.effort, fit: r }))} />
          {applied !== null && (
            <p className="max-w-[90ch] text-[12px] text-ink-2">
              {floor ? `With your level fixed (${floor}), the level` : "The level"} that ran is on
              target {pct(applied)}: it falls short in {j.effort.applied.under} turns and overshoots
              in {j.effort.applied.over}.
            </p>
          )}
          <Worst rows={j.worst} />
        </>
      )}
    </section>
  );
}

function Worst({ rows }: { rows: JudgeReport["worst"] }) {
  if (rows.length === 0) return null;
  return (
    <details className="text-[12px]">
      <summary className="cursor-pointer text-ink-2">
        {rows.length === 1
          ? "The turn furthest from the judge"
          : `The ${rows.length} turns furthest from the judge`}
      </summary>
      <ul className="mt-2 flex flex-col gap-2.5">
        {rows.map((w) => (
          <li key={w.at} className="flex min-w-0 flex-col gap-0.5">
            <span className="font-mono">
              {when(w.at)} · mod {w.chosen || "—"} · ran {w.applied || "—"} · judge {w.judged}
            </span>
            <span className="text-ink-2">{w.why}</span>
            {w.prompt && (
              <span className="truncate text-ink-2 italic" title={w.prompt}>
                “{w.prompt}”
              </span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

// Per level that ran, what the turns did and the leads for too little or too much: no model
// reads them, so they are leads only, and the judge decides.
export function LevelSignals({ r }: { r: LogPoseReport }) {
  const { underSteps, overSteps, overTools } = r.leads;
  return (
    <section aria-label="Signals by level" className="flex min-w-0 flex-col gap-2">
      <Label>Signals by level that ran · leads with no AI, the judge decides</Label>
      <Box>
        <Table
          label="Signals by level"
          rows={r.byLevel}
          rowKey={(l) => l.effort}
          empty="No turns in this period."
          cols={[
            {
              head: "Level",
              cell: (l) => <span className="font-mono">{l.effort || "no level"}</span>,
            },
            { head: "Turns", num: true, cell: (l) => l.turns },
            {
              head: "Steps",
              num: true,
              cell: (l) => l.stepsP50 ?? "—",
              title: () => "median model calls per turn",
            },
            {
              head: "Average cost",
              num: true,
              cell: (l) => (l.priced > 0 ? usd(l.usd / l.priced) : "—"),
            },
            { head: "Short?", num: true, cell: (l) => l.under },
            { head: "Over?", num: true, cell: (l) => l.over },
          ]}
        />
      </Box>
      <p className="max-w-[90ch] text-[11px] text-ink-2">
        Short?: low or medium with {underSteps} steps or more, or Opus raised the level. Over?: high
        or above with {overSteps} steps or fewer and {overTools} tool at most. Cost at Opus price,
        with no advisor or subagents.
      </p>
    </section>
  );
}

// What each gauge asks, in the words of the mod's note.
const ASKS = [
  "do not call it",
  "only when stuck or before a risky step",
  "once before calling it done",
  "before the plan, when stuck and before finishing",
];
// A gauge with no floor cannot fall short; one with no ceiling cannot go over.
const CANNOT: Record<number, "under" | "over"> = { 0: "under", 1: "under", 3: "over" };

// Per gauge, whether the turns called the advisor as many times as it asks; then whether the
// judge would have set the same gauge.
export function AdvisorFit({ r, j }: { r: LogPoseReport; j: JudgeReport }) {
  const count = (g: (typeof r.gauges)[number], key: "under" | "over") =>
    CANNOT[g.gauge] === key ? "—" : g[key];
  const judged = fitTotal(j.gauge);
  return (
    <section aria-label="Does it ask for the advisor well?" className="flex min-w-0 flex-col gap-2">
      <Label>Does it ask for the advisor well? · calls per turn against what the gauge asks</Label>
      <Box>
        <Table
          label="Gauge against the advisor"
          rows={r.gauges}
          rowKey={(g) => String(g.gauge)}
          empty="No turns with a gauge in this period."
          cols={[
            {
              head: "Gauge",
              cell: (g) => (
                <span className="flex flex-col">
                  <span>gauge {g.gauge}</span>
                  <span className="text-[11px] text-ink-2">{ASKS[g.gauge]}</span>
                </span>
              ),
            },
            { head: "Turns", num: true, cell: (g) => g.turns },
            {
              head: "Meets",
              num: true,
              className: "whitespace-nowrap",
              cell: (g) => `${g.ok} · ${pct(share(g.ok, g.turns))}`,
            },
            { head: "Short", num: true, cell: (g) => count(g, "under") },
            {
              head: "Over",
              num: true,
              className: "whitespace-nowrap",
              cell: (g) => count(g, "over"),
            },
            {
              head: "Advisor",
              num: true,
              className: "whitespace-nowrap",
              cell: (g) => usd(g.advisorUsd),
            },
          ]}
        />
      </Box>
      <p className="max-w-[90ch] text-[12px] text-ink-2">
        {judged === 0
          ? "Gauge well set: no judge verdicts in this period."
          : `The judge would set the same gauge in ${j.gauge.ok} of ${judged} turns; a higher one in ${j.gauge.under} and a lower one in ${j.gauge.over}.`}
      </p>
    </section>
  );
}

// The words the dictation got wrong: what the mod fixed, and what the judge says of it.
export function Dictation({ r, j }: { r: LogPoseReport; j: JudgeReport }) {
  const d = r.dictation;
  const judged = j.fixes.ok + j.fixes.wrong;
  return (
    <section aria-label="Dictation" className="flex min-w-0 flex-col gap-2">
      <Label>Dictation · does it fix what the microphone mishears?</Label>
      <p className="text-[12px]">
        {d.total} fixes in {d.prompts} of {r.classified} classified prompts.
      </p>
      {d.logged === 0 ? (
        <p className="max-w-[90ch] text-[12px] text-ink-2">
          No prompt in this period carries the heard → fixed pairs: the mod stores them since its
          version 0.3.2.
        </p>
      ) : d.pairs.length === 0 ? (
        <p className="max-w-[90ch] text-[12px] text-ink-2">
          {d.logged} prompts carry the pairs, and none with a fix.
        </p>
      ) : (
        <ul aria-label="Most repeated fixes" className="flex flex-col gap-1 text-[12px]">
          {d.pairs.map((p) => (
            <li key={`${p.heard}\0${p.meant}`} className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 truncate font-mono" title={`${p.heard} → ${p.meant}`}>
                {p.heard} → {p.meant}
              </span>
              <span className="ml-auto shrink-0 font-mono text-ink-2 tabular-nums">×{p.count}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="max-w-[90ch] text-[12px] text-ink-2">
        {judged === 0
          ? "The judge has not seen any fixes in this period yet."
          : `The judge accepts ${j.fixes.ok} of ${judged} fixes.`}
        {j.fixes.missed > 0 &&
          ` ${j.fixes.missed} words were left unfixed: ${j.fixes.missedTop
            .map((m) => (m.count > 1 ? `${m.word} ×${m.count}` : m.word))
            .join(", ")}.`}
      </p>
    </section>
  );
}
