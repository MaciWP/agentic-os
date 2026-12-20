import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { HealthSince, TelemetryHealthOn } from "../../../shared/telemetry-health.ts";
import { copyText } from "../../clipboard.ts";
import { byteSize, clockTime, msText, plural, relativeTime } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { LOCALE } from "../../locale.ts";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import { pollEvery } from "../../poll.ts";
import {
  Box,
  Label,
  Loading,
  Note,
  Section,
  ReportStat as Stat,
  StatStrip,
  Table,
} from "../../ui/report-kit.tsx";
import { ErrorState, errorText, StaleNotice } from "../../ui.tsx";
import { useMachines } from "../machines/queries.ts";
import { useSystem } from "../system/queries.ts";
import { useConnections } from "../tickets/queries.ts";
import { Spark } from "../usage/charts.tsx";
import { Choice } from "../usage/period.tsx";
import { HEALTH_POLL_MS, useHealth } from "./queries.ts";
import {
  downCount,
  loopTone,
  loudChange,
  type ProviderRow,
  providerRows,
  spaceTone,
  totalsOf,
} from "./view.ts";

const WINDOWS: [HealthSince, string][] = [
  ["1h", tx("1 hour")],
  ["24h", tx("24 hours")],
  ["7d", tx("7 days")],
];

const NUM = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });

const DATE_TIME = new Intl.DateTimeFormat(LOCALE, {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
// A step's time of day, with its date when the window spans a day or more: the two ends of a
// 24-hour or 7-day window share the clock time, and those of 7 days the weekday too.
const stepTime = (at: number, since: HealthSince) =>
  since === "1h" ? clockTime(at) : DATE_TIME.format(new Date(at));

const STATE_TEXT: Record<ProviderRow["state"], string> = {
  ok: "text-ok",
  warn: "text-warn",
  bad: "text-bad",
  idle: "text-ink-2",
};

// How the server and the providers it talks to are doing: what `bin/aos trace health` prints,
// plus the calls the app depends on. Read from the telemetry store (ADR 0012), a minute old at
// most.
export function HealthPage({ search }: { search?: { w?: HealthSince } } = {}) {
  const navigate = useNavigate();
  const [local, setLocal] = useState<HealthSince>("24h");
  const since: HealthSince = search ? (search.w ?? "24h") : local;
  const setSince = (next: HealthSince) => {
    if (!search) return setLocal(next);
    void navigate({
      to: "/health",
      replace: true,
      search: next === "24h" ? {} : { w: next },
    });
  };
  const q = useHealth(since);
  const connections = useConnections({ refetchInterval: pollEvery(HEALTH_POLL_MS) });
  const machines = useMachines();
  const system = useSystem();
  const rows = providerRows({
    connections: connections.data?.connections,
    machines: machines.data?.machines,
    hostStale: system.data?.app.hostStale,
  });
  // Each source by name: one that failed is unknown, never counted as fine.
  const failed = (
    [
      [tx("Connections"), connections.error],
      [tx("Machines"), machines.error],
      [tx("System"), system.error],
    ] as const
  ).filter(([, error]) => error);
  const data = q.data;
  const now = Date.now();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <PageTitle>{tx("Health")}</PageTitle>
        <Choice label={tx("Window")} options={WINDOWS} value={since} onChange={setSince} />
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[90rem] flex-col gap-8 px-4 pt-5 pb-16 md:px-8 xl:px-10">
          {q.isPending ? (
            <Loading count={6} source={tx("the telemetry for this window")} />
          ) : q.isError && !data ? (
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          ) : data ? (
            <>
              {q.isError && <StaleNotice error={q.error} onRetry={() => q.refetch()} />}
              {data.on ? (
                // The next window's figures are on their way: the old ones stay, dimmed.
                <div
                  className={
                    q.isPlaceholderData ? "flex flex-col gap-8 opacity-60" : "flex flex-col gap-8"
                  }
                >
                  <Server h={data} rows={rows} unread={failed.length} now={now} />
                </div>
              ) : (
                <Note title={tx("Telemetry is off")}>
                  {tx(
                    "TELEMETRY=off in the server's environment: nothing is stored, so there is nothing to judge.",
                  )}
                </Note>
              )}
            </>
          ) : null}
          <Section
            id="health-providers"
            title={tx("Providers")}
            hint={tx("what the app reads from")}
            why={tx(
              "a provider that fails shows as an empty or stale screen elsewhere, so it is named here",
            )}
          >
            <Providers rows={rows} failed={failed} />
          </Section>
        </div>
      </div>
    </div>
  );
}

function Server({
  h,
  rows,
  unread,
  now,
}: {
  h: TelemetryHealthOn;
  rows: ProviderRow[];
  unread: number;
  now: number;
}) {
  const totals = totalsOf(h.series);
  const down = downCount(rows);
  const steps = h.series.length;
  const first = h.series[0];
  const last = h.series.at(-1);
  return (
    <>
      <StatStrip label={tx("Health at a glance")} cols={5}>
        <Stat
          label={tx("New errors")}
          value={String(h.newErrors.length)}
          tone={h.newErrors.length > 0 ? "bad" : undefined}
          sub={
            h.errorBase === 0
              ? tx("nothing earlier to compare")
              : tx("not seen in the {span} before", {
                  span:
                    h.errorBase < 1
                      ? plural(Math.max(1, Math.round(h.errorBase * 24)), tx("hour"), tx("hours"))
                      : plural(Math.round(h.errorBase), tx("day"), tx("days")),
                })
          }
          why={tx("a failure that is new is the one to read first")}
        />
        {h.base.enough ? (
          <Stat
            label={tx("Slower than before")}
            value={String(h.regressions.length)}
            tone={h.regressions.some((r) => loudChange(r.base, r.now)) ? "warn" : undefined}
            sub={tx("p95 against the {span} before", {
              span: plural(Math.round(h.base.days), tx("day"), tx("days")),
            })}
            why={tx("a call whose p95 grew 30 % and 100 ms or more")}
          />
        ) : (
          <Stat
            label={tx("Slower than before")}
            value={tx("Not judged")}
            sub={tx("baseline under a day")}
          />
        )}
        <Stat
          label={tx("Event loop p99")}
          value={h.loop ? msText(h.loop.p99) : tx("No data")}
          tone={h.loop ? loopTone(h.loop.p99) : undefined}
          sub={
            h.loop
              ? tx("worst {time}", { time: msText(h.loop.worst) })
              : tx("no reading in this window")
          }
          why={tx("how late the server answers when it is busy")}
        />
        <Stat
          label={tx("Telemetry space")}
          value={byteSize(h.space.bytes)}
          tone={spaceTone(h.space)}
          sub={
            h.space.steady === null
              ? tx("budget {size}", { size: byteSize(h.space.budget) })
              : tx("settles near {steady} · budget {size}", {
                  steady: byteSize(h.space.steady),
                  size: byteSize(h.space.budget),
                })
          }
          why={tx("past the budget the oldest evidence is cut first")}
        />
        {unread > 0 ? (
          <Stat
            label={tx("Providers down")}
            value={tx("Unknown")}
            tone="bad"
            sub={tx("{sources} not read", { sources: plural(unread, tx("source"), tx("sources")) })}
          />
        ) : (
          <Stat
            label={tx("Providers down")}
            value={rows.length === 0 ? tx("No data") : String(down)}
            tone={down > 0 ? "bad" : undefined}
            sub={
              rows.length === 0
                ? tx("not read yet")
                : tx("of {sources}", { sources: plural(rows.length, tx("source"), tx("sources")) })
            }
          />
        )}
      </StatStrip>

      <Section
        id="health-traffic"
        title={tx("Traffic")}
        why={tx(
          "the p95 leaves out the long polls (coordination and terminal waits): their time is the wait they ask for",
        )}
        hint={
          // Before the oldest minute stored there is no telemetry, which is not a stop.
          first && first.at > h.from
            ? tx("{n} min per step · stored since {time}", {
                n: h.stepMin,
                time: stepTime(first.at, h.since),
              })
            : tx("{n} min per step", { n: h.stepMin })
        }
      >
        {first && last ? (
          <div className="grid gap-4 md:grid-cols-3">
            <Trend
              label={tx("Requests")}
              figure={plural(totals.requests, tx("request"), tx("requests"))}
              values={h.series.map((p) => p.requests)}
              from={first.at}
              to={last.at + h.stepMin * 60_000}
              since={h.since}
            />
            <Trend
              label={tx("Errors")}
              figure={plural(totals.errors, tx("error"), tx("errors"))}
              values={h.series.map((p) => p.errors)}
              color="var(--bad)"
              from={first.at}
              to={last.at + h.stepMin * 60_000}
              since={h.since}
            />
            <Trend
              label={tx("p95 latency")}
              figure={
                totals.peak === null
                  ? tx("No requests")
                  : tx("peak {time}", { time: msText(totals.peak) })
              }
              values={h.series.map((p) => p.p95)}
              from={first.at}
              to={last.at + h.stepMin * 60_000}
              since={h.since}
            />
          </div>
        ) : (
          <Note title={tx("No traffic stored yet")}>
            {tx(
              "The telemetry holds no minute in this window; the charts start with the first one.",
            )}
          </Note>
        )}
        {totals.down > 0 && (
          <Note title={tx("The server was not running")}>
            {tx("{steps} of {total} have no reading; the charts leave them blank.", {
              steps: plural(totals.down, tx("step"), tx("steps")),
              total: steps,
            })}
          </Note>
        )}
      </Section>

      <Section id="health-errors" title={tx("Errors")} hint={tx("new in this window")}>
        <Box>
          <Table
            label={tx("New error groups")}
            rows={h.newErrors}
            rowKey={(g) => `${g.name}\n${g.cause}`}
            empty={tx("No new errors in this window.")}
            cols={[
              { head: tx("Trace"), cell: (g) => <CopyTrace id={g.trace} /> },
              { head: tx("Call"), cell: (g) => <span data-i18n="server">{g.name}</span> },
              {
                head: tx("Cause"),
                cell: (g) => (
                  <span data-i18n="server" title={g.error}>
                    {g.cause}
                  </span>
                ),
                className: "max-w-[28rem] truncate",
              },
              { head: tx("Count"), cell: (g) => g.count.toLocaleString(LOCALE), num: true },
              {
                head: tx("Last seen"),
                cell: (g) => relativeTime(new Date(g.last).toISOString(), now),
                num: true,
              },
            ]}
          />
        </Box>
      </Section>

      {h.base.enough ? (
        <Section
          id="health-regressions"
          title={tx("Slower than before")}
          hint={tx("p95 against the base")}
        >
          <Box>
            <Table
              label={tx("Calls slower than before")}
              rows={h.regressions}
              rowKey={(r) => `${r.metric}\n${r.key}`}
              empty={tx("No call got slower.")}
              cols={[
                { head: tx("Call"), cell: (r) => <span data-i18n="server">{r.key}</span> },
                { head: tx("Before"), cell: (r) => msText(r.base), num: true },
                { head: tx("Now"), cell: (r) => msText(r.now), num: true },
                {
                  head: tx("Change"),
                  cell: (r) => (
                    <span className={loudChange(r.base, r.now) ? "text-warn" : "text-ink-2"}>
                      {`▲ ${Math.round((r.now / r.base - 1) * 100)} %`}
                    </span>
                  ),
                  num: true,
                },
                { head: tx("Calls"), cell: (r) => r.nNow.toLocaleString(LOCALE), num: true },
              ]}
            />
          </Box>
        </Section>
      ) : (
        <Note title={tx("Not judged: baseline under a day")}>
          {tx(
            "The telemetry holds {days} days before this window; slowdowns need a day to compare with.",
            { days: NUM.format(h.base.days) },
          )}
        </Note>
      )}

      <Section
        id="health-heaviest"
        title={tx("Most time spent")}
        hint={tx("by total time in this window")}
      >
        <Box>
          <Table
            label={tx("Most time spent")}
            rows={h.heaviest}
            rowKey={(r) => `${r.metric}\n${r.key}`}
            empty={tx("No calls in this window.")}
            cols={[
              { head: tx("Call"), cell: (r) => <CallKey k={r.key} metric={r.metric} /> },
              { head: tx("Calls"), cell: (r) => r.n.toLocaleString(LOCALE), num: true },
              { head: tx("Total"), cell: (r) => msText(r.total), num: true },
            ]}
          />
        </Box>
      </Section>

      <Section
        id="health-slowest"
        title={tx("Slowest calls")}
        why={tx("the long polls are left out, as in the traffic p95")}
        hint={tx("by p95 in this window")}
      >
        <Box>
          <Table
            label={tx("Slowest calls")}
            rows={h.slowest}
            rowKey={(r) => `${r.metric}\n${r.key}`}
            empty={tx("No calls in this window.")}
            cols={[
              { head: tx("Trace"), cell: (r) => (r.trace ? <CopyTrace id={r.trace} /> : "") },
              { head: tx("Call"), cell: (r) => <CallKey k={r.key} metric={r.metric} /> },
              { head: tx("Calls"), cell: (r) => r.n.toLocaleString(LOCALE), num: true },
              { head: tx("p50"), cell: (r) => msText(r.p50), num: true },
              { head: tx("p95"), cell: (r) => msText(r.p95), num: true },
              { head: tx("Total"), cell: (r) => msText(r.total), num: true },
              {
                head: tx("Errors"),
                cell: (r) => (r.errors > 0 ? <span className="text-bad">{r.errors}</span> : "0"),
                num: true,
              },
            ]}
          />
        </Box>
      </Section>

      <Section
        id="health-blind"
        title={tx("Time under no span")}
        hint={tx("waits the telemetry cannot see into")}
        why={tx(
          "a trace that waits half a second or more with nothing recorded hides what it waits for",
        )}
      >
        <Box>
          <Table
            label={tx("Time under no span")}
            rows={h.blind}
            rowKey={(b) => b.name}
            empty={tx("No trace waits on something unrecorded.")}
            cols={[
              { head: tx("Trace"), cell: (b) => <CopyTrace id={b.trace} /> },
              { head: tx("Call"), cell: (b) => <span data-i18n="server">{b.name}</span> },
              { head: tx("Blind"), cell: (b) => msText(b.blind), num: true },
              { head: tx("Trace took"), cell: (b) => msText(b.dur), num: true },
            ]}
          />
        </Box>
      </Section>
    </>
  );
}

// The chart has no axis, so the step times it spans are written under it.
function Trend({
  label,
  figure,
  values,
  color,
  from,
  to,
  since,
}: {
  label: string;
  figure: string;
  values: (number | null)[];
  color?: string;
  from: number;
  to: number;
  since: HealthSince;
}) {
  return (
    <Box className="flex flex-col gap-2 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <Label className="text-caps font-semibold uppercase tracking-[0.07em]">{label}</Label>
        <span className="font-mono text-xs tabular-nums">{figure}</span>
      </div>
      <Spark values={values} color={color} />
      <div className="flex justify-between text-2xs text-ink-2 tabular-nums">
        <span>{stepTime(from, since)}</span>
        <span>{stepTime(to, since)}</span>
      </div>
    </Box>
  );
}

// How long "Copied" or "Not copied" stays before the button shows the trace again.
const COPY_NOTE_MS = 3_000;

// The command that opens the trace's waterfall, ready to paste into a terminal.
function CopyTrace({ id }: { id: string }) {
  const [state, setState] = useState<
    { kind: "idle" } | { kind: "copied" } | { kind: "failed"; why: string }
  >({ kind: "idle" });
  // One timer at a time: a second click starts the note over, and leaving the page clears it.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () =>
    copyText(`bin/aos trace ${id}`)
      .then(
        () => setState({ kind: "copied" }),
        (err) => setState({ kind: "failed", why: errorText(err) }),
      )
      .then(() => {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setState({ kind: "idle" }), COPY_NOTE_MS);
      });
  return (
    <button
      type="button"
      className="btn gap-1.5 px-2 font-mono text-2xs"
      aria-label={tx("Copy the command for trace {id}", { id })}
      title={state.kind === "failed" ? tx("Not copied: {why}", { why: state.why }) : undefined}
      onClick={() => void copy()}
    >
      <Icon name={state.kind === "copied" ? "check" : "copy"} size={12} />
      {state.kind === "copied" ? (
        tx("Copied")
      ) : state.kind === "failed" ? (
        tx("Not copied")
      ) : (
        // The trace id and the command are data, the same in every language.
        <span data-i18n="server" title={`bin/aos trace ${id}`}>
          {id.slice(0, 8)}
        </span>
      )}
    </button>
  );
}

// A call's key with its metric on hover: both come from the telemetry as they are.
function CallKey({ k, metric }: { k: string; metric: string }) {
  return (
    <span data-i18n="server" title={metric}>
      {k}
    </span>
  );
}

function Providers({
  rows,
  failed,
}: {
  rows: ProviderRow[];
  failed: readonly (readonly [string, unknown])[];
}): ReactNode {
  return (
    <>
      {failed.length > 0 ? (
        <Note tone="bad" title={tx("Some sources could not be read")}>
          <ul>
            {failed.map(([name, error]) => (
              <li key={name}>
                {`${name}: `}
                <span data-i18n="server">{errorText(error)}</span>
              </li>
            ))}
          </ul>
        </Note>
      ) : null}
      <Box>
        <Table
          label={tx("Providers")}
          rows={rows}
          rowKey={(r) => r.id}
          empty={tx("Nothing read yet.")}
          cols={[
            {
              head: tx("Provider"),
              cell: (r) => <span data-i18n={r.data ? "server" : undefined}>{r.name}</span>,
            },
            {
              head: tx("State"),
              cell: (r) => <span className={STATE_TEXT[r.state]}>{r.word}</span>,
            },
            {
              head: tx("Detail"),
              cell: (r) => <span data-i18n={r.data ? "server" : undefined}>{r.detail}</span>,
              className: "text-ink-2",
            },
          ]}
        />
      </Box>
    </>
  );
}
