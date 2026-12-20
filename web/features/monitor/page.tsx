import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { t as tx } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import {
  ErrorState,
  errorText,
  InfoTip,
  InlineError,
  KpiStat,
  Segmented,
  SkeletonRows,
} from "../../ui.tsx";
import { CoordinationPage, type CoordinationSection } from "../coordination/page.tsx";
import { useMachines } from "../machines/queries.ts";
import { places, useProjects } from "../projects/queries.ts";
import { fleetCounts, macFigures } from "../system/hosts.tsx";
import { hubSystemOptions } from "../system/queries.ts";
import { useWaiting } from "../terminals/attention.tsx";
import { activeDeck, useDecks } from "../terminals/decks.ts";
import { countKinds, shortPath, waitWords } from "../terminals/panel.tsx";
import {
  HARNESS_LABEL,
  type TerminalInfo,
  terminalLabel,
  useCloseTerminal,
  useTerminalAction,
  useTerminals,
} from "../terminals/queries.ts";
import { StopDialog } from "../terminals/stop-dialog.tsx";
import { Board } from "./board.tsx";
import { FleetMonitor } from "./fleet.tsx";
import { Lanes } from "./lanes.tsx";
import { type AgentsView, type Row, STATE_NOTE } from "./parts.tsx";
import {
  boardState,
  countAgents,
  sortAgents,
  useActivity,
  useAgents,
  waitKind,
} from "./queries.ts";

// `h` a harness kind, `p` a projects tree node; both narrow the list. `v` picks the view: by
// state (the default) or as lanes on one clock.
export type AgentsSearch = {
  h?: string;
  p?: string;
  v?: "lanes";
  s?: CoordinationSection | "machines";
  a?: string;
};

const VIEWS = [
  { value: "state", label: tx("By state") },
  { value: "lanes", label: tx("Lanes") },
] as const;

// Every agent and shell at a glance: what each is doing, where, what it costs and how busy it
// was lately. State and activity come with the terminals list; usage and Claude's own word are
// read every 5 s, the model calls every 30 s, both only while the page is visible.
export function AgentsPage({ search }: { search: AgentsSearch }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <nav
        aria-label={tx("Agents sections")}
        className="flex shrink-0 flex-wrap gap-1 border-b border-glass-line bg-[var(--glass-subnav)] px-4 py-1.5"
      >
        {(
          [
            { id: undefined, label: tx("Activity") },
            { id: "machines", label: tx("Machines") },
            { id: "consultations", label: tx("Consultations") },
            { id: "messages", label: tx("Messages") },
            { id: "reservations", label: tx("Reservations") },
          ] as const
        ).map((tab) => (
          <Link
            key={tab.label}
            to="/agents"
            search={{ ...search, s: tab.id }}
            activeOptions={{ exact: true, includeSearch: true, explicitUndefined: true }}
            className="nav-item"
            aria-current={search.s === tab.id ? "page" : undefined}
          >
            {tab.label}
          </Link>
        ))}
      </nav>
      {search.s === "machines" ? (
        <FleetMonitor />
      ) : search.s ? (
        <CoordinationPage section={search.s} agent={search.a} />
      ) : (
        <AgentsOverview search={search} />
      )}
    </div>
  );
}

function AgentsOverview({ search }: { search: AgentsSearch }) {
  const navigate = useNavigate();
  const terminals = useTerminals();
  const projects = useProjects();
  const agents = useAgents();
  const activity = useActivity();
  const sys = useQuery(hubSystemOptions);
  const machines = useMachines();
  const action = useTerminalAction();
  const close = useCloseTerminal();
  // Stop always asks first: the dialog offers keeping the terminal or closing it for good.
  const [stopAsk, setStopAsk] = useState<Row | null>(null);
  const unread = useWaiting();

  const all = terminals.data?.terminals ?? [];
  const where = projects.data ? places(all, projects.data) : new Map();
  // Without the projects no terminal has a place, so a project filter would hide them all:
  // while they load the list waits, and if they fail the filter is set aside and said.
  const placing = projects.isPending && search.p !== undefined;
  const placeless = projects.isError && search.p !== undefined;
  const byId = new Map(agents.data?.app.map((a) => [a.id, a]));
  const status = (t: TerminalInfo) => byId.get(t.id)?.status;
  const shown = sortAgents(
    all.filter(
      (t) =>
        (!search.h || t.harness === search.h) &&
        (!search.p || placeless || where.get(t.id)?.node === search.p),
    ),
    status,
    unread,
  );
  const counts = countAgents(shown, status, unread);
  const rows = shown.map((t) => ({
    t,
    a: byId.get(t.id),
    state: boardState(t, status(t), unread),
    kind: waitKind(t, status(t)),
    place: where.get(t.id),
    where: tx("{label} in {path}", { label: terminalLabel(t), path: shortPath(t.cwd) }),
  }));
  // Who waits, by why, in the words the Deck and Home use ("1 question · 2 done").
  const waits = waitWords(
    countKinds(rows.filter((r) => r.state.bucket === "waiting").map((r) => r.kind)),
  );

  // Counts of terminals not read yet (loading, or a failed read) would say "0 working".
  const countsText =
    !terminals.data || placing
      ? ""
      : [
          tx("{n} working", { n: counts.working }),
          waits || tx("0 waiting"),
          ...(counts.idle > 0 ? [tx("{n} idle", { n: counts.idle })] : []),
          counts.ended === 1
            ? tx("{count} closed", { count: "1", ctx: "one" })
            : tx("{count} closed", { count: counts.ended.toLocaleString(LOCALE) }),
          counts.failed === 1
            ? tx("{count} failed", { count: "1", ctx: "one" })
            : tx("{count} failed", { count: counts.failed.toLocaleString(LOCALE) }),
          ...(counts.unknown > 0 ? [tx("{n} no data", { n: counts.unknown })] : []),
          ...(shown.length < all.length
            ? [tx("{n} of {total}", { n: shown.length, total: all.length })]
            : []),
        ].join(" · ");
  const projectOptions = [
    ...new Map([...where.values()].map((p) => [p.node, p.label])).entries(),
  ].sort((a, b) => a[1].localeCompare(b[1]));
  if (search.p && !projectOptions.some(([node]) => node === search.p))
    projectOptions.push([search.p, search.p]);
  const go = (next: AgentsSearch) =>
    void navigate({ to: "/agents", search: { ...search, ...next } });

  const workspace = useDecks().workspace;
  const view: AgentsView = {
    rows,
    outside: (agents.data?.outside ?? []).filter((s) => !search.h || s.harness === search.h),
    snapshot: { pending: agents.isPending, data: agents.data },
    calls: (key) => activity.data?.calls[key],
    now: Date.now(),
    grid: activeDeck(workspace).ids,
    act: (r, a) => {
      if (a === "stop") {
        setStopAsk(r);
        return;
      }
      action.mutate({ id: r.t.id, action: a });
    },
  };
  const View = search.v === "lanes" ? Lanes : Board;
  const totalCalls = shown.reduce(
    (sum, t) => sum + (activity.data?.calls[t.id]?.reduce((n, c) => n + c, 0) ?? 0),
    0,
  );
  const mac = sys.data?.machine ?? null;
  const macFigs = mac ? macFigures(mac) : null;
  const fleet = fleetCounts(machines.data?.machines);
  // Every source that failed, on one line: what is missing and why.
  const failures = [
    ...(action.isError
      ? [
          tx("{action} ({error})", {
            action: action.variables?.action === "remove" ? tx("Remove") : tx("Stop"),
            error: errorText(action.error),
          }),
        ]
      : []),
    ...(close.isError
      ? [tx("{action} ({error})", { action: tx("Close"), error: errorText(close.error) })]
      : []),
    ...(agents.isError
      ? [tx("usage and last state ({error})", { error: errorText(agents.error) })]
      : []),
    ...(placeless
      ? [
          tx("projects, so the project filter is off ({error})", {
            error: errorText(projects.error),
          }),
        ]
      : []),
    ...(machines.isError
      ? [tx("the machines ({error})", { error: errorText(machines.error) })]
      : []),
    ...(activity.isError
      ? [
          tx("model calls, so each strip shows only when it wrote ({error})", {
            error: errorText(activity.error),
          }),
        ]
      : []),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <PageTitle>{tx("Agents")}</PageTitle>
        <InfoTip>{STATE_NOTE}</InfoTip>
        {/* It gives way before the bar wraps: a second row would push the page down. */}
        <p
          className="min-w-0 flex-1 basis-0 truncate text-xs text-ink-2 tabular-nums"
          title={countsText}
        >
          {countsText}
        </p>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <Segmented
            label={tx("View")}
            value={search.v === "lanes" ? "lanes" : "state"}
            options={VIEWS}
            onChange={(next) => go({ v: next === "lanes" ? "lanes" : undefined })}
          />
          <select
            aria-label={tx("Harness")}
            className="bar-btn cursor-pointer text-xs text-ink"
            value={search.h ?? ""}
            onChange={(e) => go({ h: e.target.value || undefined })}
          >
            <option value="">{tx("All", { ctx: "harnesses" })}</option>
            {Object.entries(HARNESS_LABEL).map(([kind, label]) => (
              <option key={kind} value={kind}>
                {label}
              </option>
            ))}
          </select>
          <select
            aria-label={tx("Project")}
            className="bar-btn max-w-[160px] cursor-pointer text-xs text-ink"
            value={search.p ?? ""}
            onChange={(e) => go({ p: e.target.value || undefined })}
          >
            <option value="">{tx("All projects")}</option>
            {projectOptions.map(([node, label]) => (
              <option key={node} value={node}>
                {label}
              </option>
            ))}
          </select>
        </span>
      </PageBar>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {terminals.data && !placing && (
          <div className="surface-card grid grid-cols-2 divide-y divide-white/[0.06] overflow-hidden sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            <KpiStat
              className="px-4 py-3.5"
              label={tx("Active sessions")}
              value={counts.working + counts.waiting + counts.idle}
              sub={
                counts.working > 0 ? tx("{n} working", { n: counts.working }) : tx("None working")
              }
            />
            <KpiStat
              className="px-4 py-3.5"
              label={tx("Waiting")}
              value={counts.waiting}
              tone={counts.waiting > 0 ? "warn" : undefined}
              sub={waits || tx("0 waiting")}
            />
            <KpiStat
              className="px-4 py-3.5"
              label={tx("Calls · 2 h")}
              value={activity.data ? totalCalls.toLocaleString(LOCALE) : "—"}
              sub={tx("{n} terminals shown", { n: shown.length })}
            />
            <KpiStat
              className="px-4 py-3.5"
              label={tx("Machines")}
              value={fleet ? `${fleet.online}/${fleet.total}` : "—"}
              tone={fleet ? (fleet.online < fleet.total ? "warn" : "ok") : undefined}
              sub={
                macFigs?.[0]?.share != null
                  ? tx("Mac CPU {n} %", { n: Math.round(macFigs[0].share) })
                  : undefined
              }
            />
          </div>
        )}
        {failures.length > 0 && (
          <InlineError className="text-xs">
            {tx("Failed: {list}", { list: failures.join(" · ") })}
          </InlineError>
        )}
        {terminals.isPending || placing ? (
          <SkeletonRows count={4} />
        ) : terminals.isError ? (
          <ErrorState error={terminals.error} onRetry={() => terminals.refetch()} />
        ) : (
          <>
            {shown.length === 0 && (
              <p className="text-xs text-ink-2">
                {all.length === 0
                  ? tx("No terminal open in the app. Launch one from Projects or the Deck.")
                  : tx("No terminal matches the filter.")}
              </p>
            )}
            <View v={view} />
          </>
        )}
      </div>
      {stopAsk && (
        <StopDialog
          name={terminalLabel(stopAsk.t)}
          onChoose={(mode) => {
            const r = stopAsk;
            setStopAsk(null);
            if (mode === "stop") action.mutate({ id: r.t.id, action: "stop" });
            else close.mutate({ id: r.t.id, running: r.t.state === "running" });
          }}
          onClose={() => setStopAsk(null)}
        />
      )}
    </div>
  );
}
