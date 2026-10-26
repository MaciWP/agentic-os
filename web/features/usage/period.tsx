import { type ReactNode, useState } from "react";
import type { Coverage } from "../../../server/features/usage/types.ts";
import { ISSUE_KEY } from "../../../shared/envs.ts";
import { LOCALE } from "../../locale.ts";
import { ErrorState, SkeletonRows, StaleNotice } from "../../ui.tsx";
import { BarList, DeltaText, harnessName, PCT0, pct, share, widthOf } from "./charts.tsx";
import { Box, Label, Section, Stat, StatStrip, Table } from "./kit.tsx";
import { deltaOf } from "./ledger.ts";
import { type ChartSeries, PeriodChart, QuotaStrip } from "./period-chart.tsx";
import {
  type ColorBy,
  colorOf,
  cumulative,
  type Filters,
  filtered,
  filteredHistory,
  heatOf,
  OTHER,
  type Pace,
  paceOf,
  type Scope,
  seriesLabel,
  seriesOf,
  slotsOf,
  stackOf,
  totalsBy,
  type Unit,
  unpricedTokens,
} from "./period-view.ts";
import {
  money,
  type PeriodPick,
  tokenText,
  type UsagePeriod,
  useJiraBriefs,
  usePeriod,
} from "./queries.ts";
import { TARGETS } from "./targets.ts";

// "How we are doing": the quota week (or a month) hour by hour, coloured by where the spend comes
// from, against the period before, with the pace carried to its end, the plan's quota on the
// same clock and how much of Claude Code's own count the transcripts hold.

const SCOPES: [Scope, string][] = [
  ["all", "Total"],
  ["ticket", "With ticket"],
  ["none", "No ticket"],
];
const COLOR_BY: [ColorBy, string][] = [
  ["origin", "Origin"],
  ["project", "Project"],
  ["model", "Model"],
  ["harness", "Harness"],
];
const UNITS: [Unit, string][] = [
  ["money", "US$"],
  ["tokens", "Tokens"],
];
const SHOWN = 12;
const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

const fmtOf = (unit: Unit) => (n: number) =>
  unit === "money" ? money(n) : `${tokenText(Math.round(n))} tokens`;

function periodTitle(p: UsagePeriod): string {
  const start = new Date(p.start);
  if (p.kind === "month")
    return start.toLocaleDateString(LOCALE, { month: "long", year: "numeric" });
  const opts: Intl.DateTimeFormatOptions = {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  };
  return `${start.toLocaleString(LOCALE, opts)} → ${new Date(p.end).toLocaleString(LOCALE, opts)}`;
}

const ANCHOR: Record<UsagePeriod["anchor"], string> = {
  plan: "the week of Claude’s quota",
  sample: "the quota week, from the last saved sample",
  monday: "Monday to Monday: there is no quota reading",
  month: "the calendar month",
};

// A group of pressed-or-not buttons, the Agents "View" way.
function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: [T, string][];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <fieldset className="flex items-center gap-1">
      <legend className="sr-only">{label}</legend>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          className="nav-item"
          onClick={() => onChange(v)}
        >
          {text}
        </button>
      ))}
    </fieldset>
  );
}

// The period is the page's: the sections below read the same one.
export function PeriodPanel({
  pick,
  onPick,
  onTicket,
}: {
  pick: PeriodPick;
  onPick: (next: PeriodPick) => void;
  onTicket: (key: string) => void;
}) {
  const { kind, offset } = pick;
  const [f, setF] = useState<Filters>({
    scope: "all",
    hidden: new Set(),
    colorBy: "origin",
    unit: "money",
    focus: null,
  });
  const q = usePeriod(kind, offset);
  const p = q.data;
  const set = (patch: Partial<Filters>) => setF((old) => ({ ...old, ...patch }));
  const noun = kind === "week" ? "Week" : "Month";
  return (
    <Section
      id="usage-period"
      title={kind === "week" ? "Quota week" : "Month"}
      hint={p ? `${periodTitle(p)} · ${offset === 0 ? "in progress" : "closed"}` : undefined}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Choice
          label="Period"
          options={[
            ["week", "Week"],
            ["month", "Month"],
          ]}
          value={kind}
          onChange={(k) => onPick({ kind: k, offset: 0 })}
        />
        <span className="flex items-center gap-1">
          <button
            type="button"
            className="btn"
            aria-label={`Previous ${noun.toLowerCase()}`}
            title={`Previous ${noun.toLowerCase()}`}
            onClick={() => onPick({ kind, offset: offset + 1 })}
          >
            ‹
          </button>
          <button
            type="button"
            className="btn"
            aria-label={`Next ${noun.toLowerCase()}`}
            title={`Next ${noun.toLowerCase()}`}
            disabled={offset === 0}
            onClick={() => onPick({ kind, offset: Math.max(0, offset - 1) })}
          >
            ›
          </button>
          {offset > 0 && (
            <button
              type="button"
              className="btn-ghost px-2"
              onClick={() => onPick({ kind, offset: 0 })}
            >
              Back to current
            </button>
          )}
        </span>
        <Choice
          label="Scope"
          options={SCOPES}
          value={f.scope}
          onChange={(scope) => set({ scope })}
        />
        {p && <HarnessChips p={p} hidden={f.hidden} onChange={(hidden) => set({ hidden })} />}
        <label className="flex items-center gap-2 text-[12px] text-ink-2">
          Color by
          <select
            className="btn"
            value={f.colorBy}
            onChange={(e) => set({ colorBy: e.target.value as ColorBy, focus: null })}
          >
            {COLOR_BY.map(([v, text]) => (
              <option key={v} value={v}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <Choice label="Unit" options={UNITS} value={f.unit} onChange={(unit) => set({ unit })} />
      </div>
      {q.isPending ? (
        <SkeletonRows count={6} />
      ) : q.isError && !p ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : p ? (
        <>
          {q.isError && <StaleNotice error={q.error} onRetry={() => q.refetch()} />}
          <PeriodBody p={p} f={f} set={set} onTicket={onTicket} />
        </>
      ) : null}
    </Section>
  );
}

function HarnessChips({
  p,
  hidden,
  onChange,
}: {
  p: UsagePeriod;
  hidden: Set<string>;
  onChange: (hidden: Set<string>) => void;
}) {
  const present = [...new Set([...p.rows, ...p.previous.rows].map((r) => r.harness))].sort();
  if (present.length < 2) return null;
  return (
    <fieldset className="flex items-center gap-1">
      <legend className="sr-only">Harness</legend>
      {present.map((h) => (
        <button
          key={h}
          type="button"
          aria-pressed={!hidden.has(h)}
          className="nav-item"
          onClick={() => {
            const next = new Set(hidden);
            if (next.has(h)) next.delete(h);
            else next.add(h);
            // Never all off: the chart would say nothing.
            if (next.size < present.length) onChange(next);
          }}
        >
          <span aria-hidden className="harness-dot mr-1.5" data-harness={h} />
          {harnessName(h)}
        </button>
      ))}
    </fieldset>
  );
}

function PeriodBody({
  p,
  f,
  set,
  onTicket,
}: {
  p: UsagePeriod;
  f: Filters;
  set: (patch: Partial<Filters>) => void;
  onTicket: (key: string) => void;
}) {
  const [table, setTable] = useState(false);
  const fmt = fmtOf(f.unit);
  const rows = filtered(p.rows, f);
  const before = filtered(p.previous.rows, f);
  // Every series of the period, not only the shown ones, for the colours and "Where it comes from".
  const unfocused = filtered(p.rows, { ...f, focus: null });
  const slots = slotsOf(p.rows, f.colorBy);
  const tickets = [...new Set(p.rows.map((r) => r.ticket).filter((t) => ISSUE_KEY.test(t)))];
  const briefs = useJiraBriefs(tickets).data;
  const titles = briefs && "briefs" in briefs ? briefs.briefs : {};
  const labelOf = (key: string) => seriesLabel(key, p.goals);
  const textOf = (key: string) => {
    const t = key.startsWith("t:") ? titles[key.slice(2)]?.title : undefined;
    return t ? `${labelOf(key)} · ${t}` : labelOf(key);
  };
  const series: ChartSeries[] = stackOf(rows, p.hours, f, slots).map((s) => ({
    ...s,
    label: labelOf(s.key),
    color: colorOf(s.key, slots, f.colorBy),
  }));
  const cum = cumulative(rows, p.hours, f.unit);
  const previous = cumulative(before, p.previous.hours, f.unit);
  const history = f.focus ? null : filteredHistory(p.history?.rows ?? [], f);
  const pace = paceOf(p, cum, previous, history, f.unit);
  const unpriced = f.unit === "money" ? unpricedTokens(rows) : 0;
  const sources = totalsBy(unfocused, (r) => seriesOf(r, f.colorBy), f.unit);
  const whole = sources.reduce((n, [, v]) => n + v, 0);
  return (
    <div className="flex flex-col gap-6">
      <StatStrip label={p.kind === "week" ? "The week in figures" : "The month in figures"}>
        <Stat
          label={p.offset === 0 ? "Spent so far" : "Spent"}
          value={fmt(pace.spent)}
          sub={
            <>
              <span>
                {pace.before === null
                  ? "no data from the previous period"
                  : `${fmt(pace.before)} in the same stretch before`}{" "}
                <DeltaText
                  d={deltaOf(pace.spent, pace.before)}
                  against="Against the same stretch of the previous period"
                />
              </span>
              {unpriced > 0 && <span>no price: {tokenText(unpriced)} tokens</span>}
            </>
          }
        />
        <Stat
          label="Pace"
          value={pace.perHour === null ? "—" : `${fmt(pace.perHour)}/h`}
          sub={<RhythmText p={p} pace={pace} fmt={fmt} />}
        />
        <Stat
          label={p.offset === 0 ? "Projection at close" : "Previous period"}
          value={
            p.offset === 0
              ? pace.projected === null
                ? "—"
                : fmt(pace.projected)
              : fmt(previous.at(-1) ?? 0)
          }
          sub={
            p.offset === 0
              ? f.focus
                ? "no projection for a single series"
                : pace.projected === null
                  ? "too few hours to project"
                  : `${
                      pace.basis === "profile"
                        ? `following the shape of your previous ${pace.weeks} weeks, between ${fmt(pace.path.low.at(-1) ?? 0)} and ${fmt(pace.path.high.at(-1) ?? 0)}`
                        : "at the pace of the last 24 h: there are not yet 2 previous weeks with spend"
                    }; the previous one ended at ${fmt(previous.at(-1) ?? 0)}`
              : "whole, to compare"
          }
        />
        <CoverageStat c={p.coverage} />
      </StatStrip>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-2">
          {series.map((s) => (
            <span key={s.key} className="flex max-w-56 items-center gap-1.5">
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-[2px]"
                style={{ background: s.color }}
              />
              <span className="truncate" title={textOf(s.key)}>
                {s.label}
              </span>
            </span>
          ))}
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="inline-block w-3 border-t border-dashed border-ink-2" />
            previous period
          </span>
          {pace.projected !== null && !f.focus && (
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="inline-block w-3 border-t border-dashed border-ink" />
              projection{pace.basis === "profile" ? " and its margin" : ""}
            </span>
          )}
          <button
            type="button"
            className="btn-ghost ml-auto px-2"
            aria-pressed={table}
            onClick={() => setTable((t) => !t)}
          >
            {table ? "View as chart" : "View as table"}
          </button>
        </div>
        {series.length === 0 ? (
          <p className="rounded-md border border-dashed border-line px-4 py-6 text-[12px] text-ink-2">
            Nothing spent in this period with these filters.
          </p>
        ) : table ? (
          <Box>
            <Table
              label="Spend by series"
              rows={series}
              rowKey={(s) => s.key}
              empty=""
              cols={[
                { head: "Series", cell: (s) => s.label, title: (s) => textOf(s.key) },
                { head: "Amount", num: true, cell: (s) => fmt(s.total) },
                { head: "Share", num: true, cell: (s) => pct(share(s.total, pace.spent)) },
              ]}
            />
          </Box>
        ) : (
          <PeriodChart
            label="Cumulative spend by hour"
            series={series}
            hours={p.hours}
            elapsed={p.elapsed}
            start={Date.parse(p.start)}
            previous={previous}
            path={f.focus ? { mid: [], low: [], high: [] } : pace.path}
            fmt={fmt}
          />
        )}
        <Quota p={p} spentClaude={claudeMoney(p)} />
        <p className="text-[11px] text-ink-2">
          {ANCHOR[p.anchor]} · this Mac only
          {f.focus && (
            <>
              {" "}
              · only {labelOf(f.focus)}{" "}
              <button type="button" className="btn-ghost px-1" onClick={() => set({ focus: null })}>
                Remove
              </button>
            </>
          )}
        </p>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <Label>Where it comes from · pick one to see it alone</Label>
          <Box>
            <BarList
              label="Where it comes from"
              empty="Nothing spent with these filters."
              picked={f.focus}
              onPick={(key) => set({ focus: f.focus === key ? null : key })}
              bars={sources.slice(0, SHOWN).map(([key, v]) => ({
                key,
                label: labelOf(key),
                text: textOf(key),
                value: v,
                valueText: `${fmt(v)} · ${PCT0.format(share(v, whole))}`,
                color: colorOf(
                  slots.has(key) || f.colorBy === "harness" ? key : OTHER,
                  slots,
                  f.colorBy,
                ),
              }))}
            />
            {sources.length > SHOWN && (
              <p className="border-t border-line px-3 py-1.5 text-[12px] text-ink-2">
                And {sources.length - SHOWN} more:{" "}
                {fmt(sources.slice(SHOWN).reduce((n, [, v]) => n + v, 0))}.
              </p>
            )}
          </Box>
          {f.focus?.startsWith("t:") && ISSUE_KEY.test(f.focus.slice(2)) && (
            <button
              type="button"
              className="btn self-start"
              onClick={() => onTicket(f.focus?.slice(2) ?? "")}
            >
              See the story of {f.focus.slice(2)}
            </button>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Heatmap grid={heatOf(rows, p.start, f.unit)} fmt={fmt} />
          <Models p={p} rows={rows} unit={f.unit} fmt={fmt} />
        </div>
      </div>
    </div>
  );
}

// The last 24 hours against the same hours of the week in the weeks before.
function RhythmText({ p, pace, fmt }: { p: UsagePeriod; pace: Pace; fmt: (n: number) => string }) {
  const hours = Math.min(24, p.elapsed);
  if (pace.perHour === null || p.offset > 0) return <span>in its last {hours} h</span>;
  if (!pace.normalDay) return <span>in the last {hours} h</span>;
  const d = deltaOf(pace.perHour * hours, pace.normalDay);
  return (
    <span>
      in the last {hours} h; normal at these hours, {fmt(pace.normalDay / hours)}/h{" "}
      <DeltaText d={d} against="Against the same hours of the week in the previous weeks" />
    </span>
  );
}

// Claude's money in the period, every filter off: what one percent of its quota is set against.
const claudeMoney = (p: UsagePeriod) =>
  p.rows.reduce((n, r) => n + (r.harness === "claude" ? (r.cost ?? 0) : 0), 0);

function Quota({ p, spentClaude }: { p: UsagePeriod; spentClaude: number }) {
  const weekly = p.quota.filter((s) => s.harness === "claude" && s.minutes === 10_080).at(-1);
  if (p.quota.length === 0)
    return (
      <p className="text-[12px] text-ink-2">
        No quota samples in this period: the server stores them every 5 minutes since it restarted
        on this version.
      </p>
    );
  return (
    <div className="flex flex-col gap-1">
      <Label>
        Plan quota
        {p.kind === "week" && weekly?.percent ? (
          <span title="Spend is this Mac's; the quota is the whole account's (claude.ai, the phone, the PC)">
            {" "}
            · ≈ {money(spentClaude / weekly.percent)} on this Mac per 1 %
          </span>
        ) : null}
      </Label>
      <QuotaStrip
        samples={p.quota}
        start={Date.parse(p.start)}
        hours={p.hours}
        elapsed={p.elapsed}
      />
    </div>
  );
}

function CoverageStat({ c }: { c: Coverage | null }) {
  if (!c || c.harnessUsd <= 0)
    return (
      <Stat
        label="Coverage against Claude Code"
        value="no data"
        sub="no session in this period carries its own counter yet"
      />
    );
  const inside = c.harnessUsd - c.outsideUsd;
  return (
    <Stat
      label="Coverage against Claude Code"
      value={pct(c.oursUsd / c.harnessUsd)}
      goal={{ value: c.oursUsd / c.harnessUsd, target: TARGETS.coverage }}
      why="if it drops, ingestion loses calls and all spend falls short"
      title="Our cost for each session against the counter Claude Code writes in its transcript"
      sub={
        <>
          <span>
            {c.sessions} sessions on this Mac · outside the transcript {money(c.outsideUsd)}
          </span>
          {c.late > 0 && <span>{c.late} with a late counter, separate</span>}
        </>
      }
      chart={
        <span
          className="flex h-1.5 overflow-hidden rounded-full bg-[var(--hover)]"
          title={`In the transcript ${money(inside)} · outside ${money(c.outsideUsd)}`}
        >
          <span
            style={{ width: widthOf(share(inside, c.harnessUsd)), background: "var(--cat-1)" }}
          />
          <span
            style={{
              width: widthOf(share(c.outsideUsd, c.harnessUsd)),
              background: "var(--cat-4)",
            }}
          />
        </span>
      }
    />
  );
}

// Local weekday by hour: one hue, darker where more was spent.
function Heatmap({ grid, fmt }: { grid: number[][]; fmt: (n: number) => string }) {
  const max = Math.max(...grid.flat(), 0);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label>When you spend · local day and hour</Label>
      <div className="grid grid-cols-[1rem_repeat(24,minmax(0,1fr))] gap-[2px] text-[10px] text-ink-2">
        {grid.map((day, d) => (
          <Row key={WEEKDAYS[d]} name={WEEKDAYS[d] ?? ""}>
            {day.map((v, h) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: the hour is the cell
                key={h}
                className="aspect-square rounded-[2px]"
                title={`${WEEKDAYS[d]} ${h}:00–${h + 1}:00: ${fmt(v)}`}
                style={{
                  background:
                    v > 0
                      ? `color-mix(in oklab, var(--cat-1) ${Math.round(15 + 85 * share(v, max))}%, var(--panel))`
                      : "var(--panel)",
                }}
              />
            ))}
          </Row>
        ))}
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the hour is the label
          <span key={h} className="text-center">
            {h % 6 === 0 ? h : ""}
          </span>
        ))}
      </div>
    </div>
  );
}

const Row = ({ name, children }: { name: string; children: ReactNode }) => (
  <>
    <span className="self-center">{name}</span>
    {children}
  </>
);

// Each model's share as one bar, in the model colours the chart uses.
function Models({
  p,
  rows,
  unit,
  fmt,
}: {
  p: UsagePeriod;
  rows: UsagePeriod["rows"];
  unit: Unit;
  fmt: (n: number) => string;
}) {
  const slots = slotsOf(p.rows, "model");
  const models = totalsBy(rows, (r) => `m:${r.model}`, unit);
  const total = models.reduce((n, [, v]) => n + v, 0);
  if (total <= 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label>Models</Label>
      <span className="flex h-3 gap-[2px] overflow-hidden rounded-[4px]">
        {models.map(([key, v]) => (
          <span
            key={key}
            title={`${key.slice(2)}: ${fmt(v)} · ${pct(share(v, total))}`}
            style={{ width: widthOf(share(v, total)), background: colorOf(key, slots, "model") }}
          />
        ))}
      </span>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-2">
        {models.slice(0, 6).map(([key, v]) => (
          <li key={key} className="flex items-center gap-1.5">
            <span
              aria-hidden
              className="size-2 rounded-[2px]"
              style={{ background: colorOf(key, slots, "model") }}
            />
            <span className="font-mono">{key.slice(2)}</span> {PCT0.format(share(v, total))}
          </li>
        ))}
      </ul>
    </div>
  );
}
