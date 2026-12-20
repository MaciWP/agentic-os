import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { LOCALE } from "../../locale.ts";
import { Loading } from "../../ui/report-kit.tsx";
import { ErrorState, StaleNotice } from "../../ui.tsx";
import { PCT0, pct } from "./charts.tsx";
import { Section, VERDICTS } from "./kit.tsx";
import { useUsageWeeks } from "./queries.ts";
import type { Verdict } from "./targets.ts";
import {
  type Figure,
  type Lane,
  type Line,
  type Point,
  type WeeksView,
  weeksView,
} from "./weeks-view.ts";

// The foot of General: how the AI is used, week by week, in four lanes on one time axis: the
// decisions the owner makes, Log Pose's calibration, the advisor's spend they share, and Log Pose's
// skill routing against the hook it replaced. Each lane says in one line how it is doing; the
// dated changes are drawn on every chart, to see what each one did.

const dayText = (ms: number) =>
  new Date(ms).toLocaleDateString(LOCALE, { day: "numeric", month: "short" });
const NUM = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
// A figure's value as text: a share, or a plain number.
const valueText = (f: Figure, n: number) => (f.unit === "number" ? NUM.format(n) : pct(n));
const NONE = { icon: "minus", text: tx("no verdict"), className: "text-ink-2" } as const;
const lookOf = (v: Verdict | null) => (v ? VERDICTS[v] : NONE);

// `note`: what the bar's filters cannot cut, when one is on.
export function WeeklyUse({ note }: { note: string | null }) {
  const q = useUsageWeeks();
  return (
    <Section
      id="usage-weeks"
      title={tx("How you use AI, week by week")}
      hint={tx(
        "last 7 quota weeks · hollow point: week in progress or too little to judge · dashed line: a change",
      )}
    >
      {q.isPending ? (
        <Loading
          count={4}
          source={tx(
            "the agent transcripts, router logs and Log Pose logs of the last 7 quota weeks",
          )}
        />
      ) : q.isError && !q.data ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data ? (
        <>
          {q.isError && <StaleNotice error={q.error} onRetry={() => q.refetch()} />}
          {note && <p className="text-xs text-ink-2">{note}</p>}
          <WeeksBody v={weeksView(q.data, Date.now())} />
        </>
      ) : null}
    </Section>
  );
}

export function WeeksBody({ v }: { v: WeeksView }) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1 text-2xs text-ink-2">
        {v.marks.length > 0 && (
          <ol aria-label={tx("Changes")} className="flex flex-wrap gap-x-4 gap-y-1">
            {v.marks.map((m) => (
              <li key={m.n}>
                <span className="mr-1 font-semibold text-[var(--accent)] tabular-nums">{m.n}</span>
                {dayText(m.at)} · <span data-i18n="server">{m.label}</span>
              </li>
            ))}
          </ol>
        )}
        <p>{tx("Each figure and verdict reads the latest week with data.")}</p>
      </div>
      {v.lanes.map((lane) => (
        <LaneView key={lane.key} lane={lane} v={v} />
      ))}
    </div>
  );
}

function LaneView({ lane, v }: { lane: Lane; v: WeeksView }) {
  const look = lookOf(lane.verdict);
  return (
    <section
      aria-labelledby={`usage-lane-${lane.key}`}
      className="flex min-w-0 flex-col gap-3 border-t border-line pt-3 pb-4"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id={`usage-lane-${lane.key}`} className="text-xs font-semibold text-ink-2">
          {lane.title}
        </h3>
        <span className="text-2xs text-ink-2">{lane.who}</span>
      </header>
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-ui">
        <span
          className={cn(
            "inline-flex items-center gap-1.5 self-center font-semibold",
            look.className,
          )}
        >
          <Icon name={look.icon} size={13} />
          {look.text}
        </span>
        <span>{lane.text}</span>
      </p>
      {lane.figures.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,380px),1fr))] gap-x-8 gap-y-6">
          {lane.figures.map((f) => (
            <FigureView key={f.key} f={f} v={v} />
          ))}
        </div>
      )}
      {lane.missing && lane.missing.length > 0 && (
        <ul
          aria-label={tx("Not measurable")}
          className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,380px),1fr))] gap-x-8 gap-y-2"
        >
          {lane.missing.map((m) => (
            <li key={m.label} className="flex min-w-0 flex-col gap-0.5">
              <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
                <span className="text-ink-2">{m.label}</span>
                <span className="inline-flex items-center gap-1 text-2xs text-ink-2">
                  <Icon name="minus" size={12} />
                  {tx("not measurable")}
                </span>
              </span>
              <span className="text-2xs text-ink-2">{m.why}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function FigureView({ f, v }: { f: Figure; v: WeeksView }) {
  const look = lookOf(f.verdict);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 text-xs text-ink-2">{f.label}</span>
        <span className="flex items-baseline gap-2 tabular-nums">
          <span className="text-ui font-semibold">{f.now ? valueText(f, f.now.value) : "—"}</span>
          {f.now && f.counts && (
            <span className="text-2xs text-ink-2">
              {tx("{part} of {whole}", { part: f.now.k, whole: f.now.n })}
            </span>
          )}
          <span
            className={cn("inline-flex items-center gap-1 self-center text-2xs", look.className)}
          >
            <Icon name={look.icon} size={12} />
            {look.text}
          </span>
        </span>
      </div>
      <WeekChart f={f} v={v} />
      {(f.lines.length > 1 || f.counts) && <Legend f={f} />}
      <p className="text-2xs text-ink-2">{f.sub}</p>
    </div>
  );
}

function Legend({ f }: { f: Figure }) {
  // A line named as its figure would only repeat the name above the chart.
  return (
    <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-2xs text-ink-2">
      {f.lines
        .filter((l) => l.label !== f.label)
        .map((l) => (
          <span key={l.key} className="flex items-center gap-1.5">
            <span
              aria-hidden
              className={cn("inline-block w-3.5 border-t-2", l.dash && "border-dashed")}
              style={{ borderColor: l.color }}
            />
            {l.label}
          </span>
        ))}
      {f.counts && (
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-2 w-3.5 rounded-sm bg-ink opacity-20" />
          {tx("95 % band")}
        </span>
      )}
    </p>
  );
}

// A scale that leaves room above the highest point, band or goal, in steps of 10 %.
const ceiling = (n: number) => Math.min(1, Math.max(0.1, Math.ceil((n * 1.05) / 0.1) * 0.1));
// The same for plain numbers: a round top whose half is round too.
const numberCeiling = (n: number) => {
  const step = 10 ** Math.floor(Math.log10(Math.max(1, n)));
  const top = Math.max(2 * step, Math.ceil((n * 1.05) / step) * step);
  return (top / step) % 2 ? top + step : top;
};
// Marks closer than this share of the axis put their numbers on either side of the rule.
const NEAR = 3;

// Points of consecutive weeks, so a week with no data breaks the line and its band.
function runsOf(points: Point[]): Point[][] {
  const runs: Point[][] = [];
  for (const p of points) {
    const last = runs.at(-1);
    const prev = last?.at(-1);
    if (last && prev && p.week === prev.week + 1) last.push(p);
    else runs.push([p]);
  }
  return runs;
}

function WeekChart({ f, v }: { f: Figure; v: WeeksView }) {
  const x = (t: number) => ((t - v.from) / (v.to - v.from)) * 100;
  const zone = f.target && "ok" in f.target ? f.target : null;
  const top = (f.unit === "number" ? numberCeiling : ceiling)(
    Math.max(
      ...f.lines.flatMap((l) => l.points.map((p) => p.band?.[1] ?? p.value)),
      f.base?.value ?? 0,
      zone ? Math.max(zone.ok, zone.warn) : 0,
    ),
  );
  const y = (n: number) => 100 - (Math.min(n, top) / top) * 100;
  const now = f.now ? valueText(f, f.now.value) : tx("no data");
  const span = (lo: number, hi: number) => ({ top: `${y(hi)}%`, height: `${y(lo) - y(hi)}%` });
  return (
    <figure
      aria-label={tx("{figure} by week: {value} in the latest week", {
        figure: f.label,
        value: now,
      })}
      // The scale sits in a margin of its own, so no point of the last week hides under it.
      className="mt-4 mr-10 flex flex-col gap-1"
    >
      <div className="relative h-[88px] border-b border-line">
        {v.weeks.map(
          (w, i) =>
            i % 2 === 1 && (
              <div
                key={w.from}
                aria-hidden
                className="absolute inset-y-0 bg-[var(--hover)] opacity-40"
                style={{
                  left: `${x(w.from)}%`,
                  width: `${x(v.weeks[i + 1]?.from ?? v.to) - x(w.from)}%`,
                }}
              />
            ),
        )}
        {zone && (
          <>
            <div
              aria-hidden
              className="absolute inset-x-0 bg-[var(--ok)] opacity-10"
              style={zone.better === "down" ? span(0, zone.ok) : span(zone.ok, top)}
            />
            <div
              aria-hidden
              className="absolute inset-x-0 bg-[var(--warn)] opacity-10"
              style={zone.better === "down" ? span(zone.ok, zone.warn) : span(zone.warn, zone.ok)}
            />
          </>
        )}
        {[top / 2, top].map((g) => (
          <div
            key={g}
            aria-hidden
            className="absolute inset-x-0 border-t border-dashed border-line"
            style={{ top: `${y(g)}%` }}
          >
            <span className="absolute -top-2 left-full pl-1.5 text-2xs text-ink-2 tabular-nums">
              {f.unit === "number" ? NUM.format(g) : PCT0.format(g)}
            </span>
          </div>
        ))}
        {f.base && (
          <div
            aria-hidden
            className="absolute inset-x-0 border-t border-dashed border-ink-2"
            style={{ top: `${y(f.base.value)}%` }}
          >
            <span className="absolute -top-4 left-1 text-2xs text-ink-2">{f.base.label}</span>
          </div>
        )}
        {v.marks.map((m, i) => {
          const before = v.marks[i - 1];
          const after = v.marks[i + 1];
          const side =
            after && x(after.at) - x(m.at) < NEAR
              ? "-translate-x-full pr-0.5"
              : before && x(m.at) - x(before.at) < NEAR
                ? "pl-0.5"
                : "-translate-x-1/2";
          return (
            <div
              key={m.n}
              aria-hidden
              className="absolute inset-y-0 border-l border-dashed border-[var(--accent)] opacity-70"
              style={{ left: `${x(m.at)}%` }}
            >
              <span
                className={cn(
                  "absolute -top-4 text-2xs font-semibold text-[var(--accent)] tabular-nums",
                  side,
                )}
              >
                {m.n}
              </span>
            </div>
          );
        })}
        <svg
          aria-hidden
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 size-full overflow-visible"
        >
          {f.lines.map((l) => (
            <LinePath key={l.key} l={l} x={x} y={y} />
          ))}
        </svg>
        {f.lines.map((l) =>
          l.points.map((p) => (
            <span
              key={`${l.key}-${p.week}`}
              className={cn(
                "absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px]",
                l.thin ? "size-[5px]" : "size-[7px]",
              )}
              style={{
                left: `${x(p.at)}%`,
                top: `${y(p.value)}%`,
                borderColor: l.color,
                background: p.open ? "var(--bg)" : l.color,
              }}
              title={tx("{week} week · {series}: {value}{counts}", {
                week: dayText(v.weeks[p.week]?.from ?? p.at),
                series: l.label,
                value: valueText(f, p.value),
                counts: f.counts ? tx(" ({part} of {whole})", { part: p.k, whole: p.n }) : "",
              })}
            />
          )),
        )}
      </div>
      <div aria-hidden className="relative h-4 text-2xs text-ink-2">
        {v.weeks.map((w) => (
          <span
            key={w.from}
            className="absolute -translate-x-1/2 whitespace-nowrap"
            style={{ left: `${x(w.at)}%` }}
          >
            {dayText(w.from)}
          </span>
        ))}
      </div>
    </figure>
  );
}

function LinePath({ l, x, y }: { l: Line; x: (t: number) => number; y: (n: number) => number }) {
  return (
    <>
      {runsOf(l.points).map((run) => {
        const first = run[0];
        if (!first) return null;
        const band = run.every((p) => p.band)
          ? [
              ...run.map((p) => `${x(p.at)},${y(p.band?.[1] ?? p.value)}`),
              ...run.toReversed().map((p) => `${x(p.at)},${y(p.band?.[0] ?? p.value)}`),
            ]
          : null;
        return (
          <g key={first.week}>
            {band && run.length > 1 && (
              <polygon points={band.join(" ")} fill={l.color} fillOpacity={0.14} />
            )}
            {band && run.length === 1 && (
              <rect
                x={x(first.at) - 0.8}
                width={1.6}
                y={y(first.band?.[1] ?? first.value)}
                height={y(first.band?.[0] ?? first.value) - y(first.band?.[1] ?? first.value)}
                fill={l.color}
                fillOpacity={0.18}
              />
            )}
            {run.length > 1 && (
              <polyline
                points={run.map((p) => `${x(p.at)},${y(p.value)}`).join(" ")}
                fill="none"
                stroke={l.color}
                strokeWidth={l.thin ? 1.2 : 1.8}
                strokeDasharray={l.dash}
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
              />
            )}
          </g>
        );
      })}
    </>
  );
}
