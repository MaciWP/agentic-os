import { type ReactNode, useEffect, useRef, useState } from "react";
import type { HealthSince, TelemetryHealthOn } from "../../../shared/telemetry-health.ts";
import { copyText } from "../../clipboard.ts";
import { byteSize, clockTime, msText, plural, relativeTime } from "../../format.ts";
import { Icon } from "../../icons.tsx";
import { LOCALE } from "../../locale.ts";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import { pollEvery } from "../../poll.ts";
import { ErrorState, errorText, SkeletonRows, StaleNotice } from "../../ui.tsx";
import { useMachines } from "../machines/queries.ts";
import { useSystem } from "../system/queries.ts";
import { useConnections } from "../tickets/queries.ts";
import { Spark } from "../usage/charts.tsx";
import { Box, Label, Note, Section, Stat, StatStrip, Table } from "../usage/kit.tsx";
import { Choice } from "../usage/period.tsx";
import { HEALTH_POLL_MS, useHealth } from "./queries.ts";
import {
  downCount,
  loopTone,
  type ProviderRow,
  providerRows,
  spaceTone,
  totalsOf,
} from "./view.ts";

const WINDOWS: [HealthSince, string][] = [
  ["1h", "1 hour"],
  ["24h", "24 hours"],
  ["7d", "7 days"],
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
export function HealthPage() {
  // ponytail: the window lives in this page, so a reload goes back to 24 hours; move it to the
  // URL when a link to one window is wanted.
  const [since, setSince] = useState<HealthSince>("24h");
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
      ["Connections", connections.error],
      ["Machines", machines.error],
      ["System", system.error],
    ] as const
  ).filter(([, error]) => error);
  const data = q.data;
  const now = Date.now();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <PageTitle>Health</PageTitle>
        <Choice label="Window" options={WINDOWS} value={since} onChange={setSince} />
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-8 px-4 pt-5 pb-16 md:px-8 xl:px-10">
          {q.isPending ? (
            <SkeletonRows count={6} />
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
                <Note title="Telemetry is off">
                  TELEMETRY=off in the server's environment: nothing is stored, so there is nothing
                  to judge.
                </Note>
              )}
            </>
          ) : null}
          <Section
            id="health-providers"
            title="Providers"
            hint="what the app reads from"
            why="a provider that fails shows as an empty or stale screen elsewhere, so it is named here"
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
      <StatStrip label="Health at a glance" cols={5}>
        <Stat
          label="New errors"
          value={String(h.newErrors.length)}
          tone={h.newErrors.length > 0 ? "bad" : undefined}
          sub={
            h.errorBase === 0
              ? "nothing earlier to compare"
              : h.errorBase < 1
                ? `not seen in the ${plural(Math.max(1, Math.round(h.errorBase * 24)), "hour", "hours")} before`
                : `not seen in the ${plural(Math.round(h.errorBase), "day", "days")} before`
          }
          why="a failure that is new is the one to read first"
        />
        {h.base.enough ? (
          <Stat
            label="Slower than before"
            value={String(h.regressions.length)}
            tone={h.regressions.length > 0 ? "warn" : undefined}
            sub={`p95 against the ${plural(Math.round(h.base.days), "day", "days")} before`}
            why="a call whose p95 grew 30 % and 100 ms or more"
          />
        ) : (
          <Stat label="Slower than before" value="Not judged" sub="baseline under a day" />
        )}
        <Stat
          label="Event loop p99"
          value={h.loop ? msText(h.loop.p99) : "No data"}
          tone={h.loop ? loopTone(h.loop.p99) : undefined}
          sub={h.loop ? `worst ${msText(h.loop.worst)}` : "no reading in this window"}
          why="how late the server answers when it is busy"
        />
        <Stat
          label="Telemetry space"
          value={byteSize(h.space.bytes)}
          tone={spaceTone(h.space)}
          sub={
            h.space.steady === null
              ? `budget ${byteSize(h.space.budget)}`
              : `settles near ${byteSize(h.space.steady)} · budget ${byteSize(h.space.budget)}`
          }
          why="past the budget the oldest evidence is cut first"
        />
        {unread > 0 ? (
          <Stat
            label="Providers down"
            value="Unknown"
            tone="bad"
            sub={`${plural(unread, "source", "sources")} not read`}
          />
        ) : (
          <Stat
            label="Providers down"
            value={rows.length === 0 ? "No data" : String(down)}
            tone={down > 0 ? "bad" : undefined}
            sub={
              rows.length === 0 ? "not read yet" : `of ${plural(rows.length, "source", "sources")}`
            }
          />
        )}
      </StatStrip>

      <Section
        id="health-traffic"
        title="Traffic"
        why="the p95 leaves out the long polls (coordination and terminal waits): their time is the wait they ask for"
        hint={
          // Before the oldest minute stored there is no telemetry, which is not a stop.
          first && first.at > h.from
            ? `${h.stepMin} min per step · stored since ${stepTime(first.at, h.since)}`
            : `${h.stepMin} min per step`
        }
      >
        {first && last ? (
          <div className="grid gap-4 md:grid-cols-3">
            <Trend
              label="Requests"
              figure={plural(totals.requests, "request", "requests")}
              values={h.series.map((p) => p.requests)}
              from={first.at}
              to={last.at + h.stepMin * 60_000}
              since={h.since}
            />
            <Trend
              label="Errors"
              figure={plural(totals.errors, "error", "errors")}
              values={h.series.map((p) => p.errors)}
              color="var(--bad)"
              from={first.at}
              to={last.at + h.stepMin * 60_000}
              since={h.since}
            />
            <Trend
              label="p95 latency"
              figure={totals.peak === null ? "No requests" : `peak ${msText(totals.peak)}`}
              values={h.series.map((p) => p.p95)}
              from={first.at}
              to={last.at + h.stepMin * 60_000}
              since={h.since}
            />
          </div>
        ) : (
          <Note title="No traffic stored yet">
            The telemetry holds no minute in this window; the charts start with the first one.
          </Note>
        )}
        {totals.down > 0 && (
          <Note title="The server was not running">
            {`${plural(totals.down, "step", "steps")} of ${steps} have no reading; the charts leave them blank.`}
          </Note>
        )}
      </Section>

      <Section id="health-errors" title="Errors" hint="new in this window">
        <Box>
          <Table
            label="New error groups"
            rows={h.newErrors}
            rowKey={(g) => `${g.name}\n${g.cause}`}
            empty="No new errors in this window."
            cols={[
              { head: "Trace", cell: (g) => <CopyTrace id={g.trace} /> },
              { head: "Call", cell: (g) => g.name },
              {
                head: "Cause",
                cell: (g) => g.cause,
                title: (g) => g.error,
                className: "max-w-[28rem] truncate",
              },
              { head: "Count", cell: (g) => g.count.toLocaleString(LOCALE), num: true },
              {
                head: "Last seen",
                cell: (g) => relativeTime(new Date(g.last).toISOString(), now),
                num: true,
              },
            ]}
          />
        </Box>
      </Section>

      {h.base.enough ? (
        <Section id="health-regressions" title="Slower than before" hint="p95 against the base">
          <Box>
            <Table
              label="Calls slower than before"
              rows={h.regressions}
              rowKey={(r) => `${r.metric}\n${r.key}`}
              empty="No call got slower."
              cols={[
                { head: "Call", cell: (r) => r.key },
                { head: "Before", cell: (r) => msText(r.base), num: true },
                { head: "Now", cell: (r) => msText(r.now), num: true },
                {
                  head: "Change",
                  cell: (r) => (
                    <span className="text-warn">{`▲ ${Math.round((r.now / r.base - 1) * 100)} %`}</span>
                  ),
                  num: true,
                },
                { head: "Calls", cell: (r) => r.nNow.toLocaleString(LOCALE), num: true },
              ]}
            />
          </Box>
        </Section>
      ) : (
        <Note title="Not judged: baseline under a day">
          {`The telemetry holds ${NUM.format(h.base.days)} days before this window; slowdowns need a day to compare with.`}
        </Note>
      )}

      <Section id="health-heaviest" title="Most time spent" hint="by total time in this window">
        <Box>
          <Table
            label="Most time spent"
            rows={h.heaviest}
            rowKey={(r) => `${r.metric}\n${r.key}`}
            empty="No calls in this window."
            cols={[
              { head: "Call", cell: (r) => r.key, title: (r) => r.metric },
              { head: "Calls", cell: (r) => r.n.toLocaleString(LOCALE), num: true },
              { head: "Total", cell: (r) => msText(r.total), num: true },
            ]}
          />
        </Box>
      </Section>

      <Section
        id="health-slowest"
        title="Slowest calls"
        why="the long polls are left out, as in the traffic p95"
        hint="by p95 in this window"
      >
        <Box>
          <Table
            label="Slowest calls"
            rows={h.slowest}
            rowKey={(r) => `${r.metric}\n${r.key}`}
            empty="No calls in this window."
            cols={[
              { head: "Trace", cell: (r) => (r.trace ? <CopyTrace id={r.trace} /> : "") },
              { head: "Call", cell: (r) => r.key, title: (r) => r.metric },
              { head: "Calls", cell: (r) => r.n.toLocaleString(LOCALE), num: true },
              { head: "p50", cell: (r) => msText(r.p50), num: true },
              { head: "p95", cell: (r) => msText(r.p95), num: true },
              { head: "Total", cell: (r) => msText(r.total), num: true },
              {
                head: "Errors",
                cell: (r) => (r.errors > 0 ? <span className="text-bad">{r.errors}</span> : "0"),
                num: true,
              },
            ]}
          />
        </Box>
      </Section>

      <Section
        id="health-blind"
        title="Time under no span"
        hint="waits the telemetry cannot see into"
        why="a trace that waits half a second or more with nothing recorded hides what it waits for"
      >
        <Box>
          <Table
            label="Time under no span"
            rows={h.blind}
            rowKey={(b) => b.name}
            empty="No trace waits on something unrecorded."
            cols={[
              { head: "Trace", cell: (b) => <CopyTrace id={b.trace} /> },
              { head: "Call", cell: (b) => b.name },
              { head: "Blind", cell: (b) => msText(b.blind), num: true },
              { head: "Trace took", cell: (b) => msText(b.dur), num: true },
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
        <Label>{label}</Label>
        <span className="text-[12px] tabular-nums">{figure}</span>
      </div>
      <Spark values={values} color={color} />
      <div className="flex justify-between text-[11px] text-ink-2 tabular-nums">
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
      className="btn gap-1.5 px-2 font-mono text-[11px]"
      aria-label={`Copy the command for trace ${id}`}
      title={state.kind === "failed" ? `Not copied: ${state.why}` : `bin/aos trace ${id}`}
      onClick={() => void copy()}
    >
      <Icon name={state.kind === "copied" ? "check" : "copy"} size={12} />
      {state.kind === "copied" ? "Copied" : state.kind === "failed" ? "Not copied" : id.slice(0, 8)}
    </button>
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
        <Note tone="bad" title="Some sources could not be read">
          <ul>
            {failed.map(([name, error]) => (
              <li key={name}>{`${name}: ${errorText(error)}`}</li>
            ))}
          </ul>
        </Note>
      ) : null}
      <Box>
        <Table
          label="Providers"
          rows={rows}
          rowKey={(r) => r.id}
          empty="Nothing read yet."
          cols={[
            { head: "Provider", cell: (r) => r.name },
            {
              head: "State",
              cell: (r) => <span className={STATE_TEXT[r.state]}>{r.word}</span>,
            },
            { head: "Detail", cell: (r) => r.detail, className: "text-ink-2" },
          ]}
        />
      </Box>
    </>
  );
}
