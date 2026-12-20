import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { relativeTime } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { LOCALE } from "../../locale.ts";
import { sessionLabel } from "../sessions/panel.tsx";
import { deckSearch } from "../terminals/decks.ts";
import { HarnessChip } from "../terminals/harness.tsx";
import { useMedia } from "../terminals/mobile.tsx";
import { shortPath } from "../terminals/panel.tsx";
import { HARNESS_LABEL, kindLabel, nodeKey, terminalLabel } from "../terminals/queries.ts";
import { ConversationReader, canRead } from "../terminals/reader.tsx";
import { ReaderComposer } from "../terminals/reader-controls.tsx";
import {
  ActivityStrip,
  AgentActions,
  type AgentsView,
  costFacts,
  OUTSIDE_FIRST,
  OutsideState,
  outsideNote,
  placeText,
  QUIET_MS,
  type Row,
  spanOf,
  usageText,
} from "./parts.tsx";

// "By state": one flat table of what needs the user or works now, in that order: the ones
// that ask, then the ones at work, then the turns that ended unread. What is over or says
// nothing (closed; idle, failed, no data; the sessions outside the app) folds below into a row
// with its count, closed until clicked (Enter or Space on its summary). Wide rows scroll
// sideways rather than wrap.

const ORDER = (r: Row) =>
  r.state.bucket === "waiting" ? (r.kind === "turn" ? 2 : 0) : r.state.bucket === "working" ? 1 : 3;

const STATE_TEXT: Partial<Record<Row["state"]["bucket"], string>> = {
  waiting: "text-warn",
  working: "text-ok",
  failed: "text-bad",
};

const TH = "px-2 py-1.5 text-left text-2xs font-medium whitespace-nowrap text-ink-2";
const TD = "px-2 py-2 align-top";
// The actions stay in sight while a narrow screen scrolls the row sideways under them.
const STICK =
  "sticky right-0 bg-[var(--glass-sticky)] group-hover/row:bg-[var(--glass-sticky-hover)]";

// The columns' names, for a screen reader: the rows say what each cell is by its look.
function Head() {
  return (
    <thead className="sr-only">
      <tr className="border-b border-white/[0.06]">
        <th scope="col" className={TH}>
          {tx("State")}
        </th>
        <th scope="col" className={TH}>
          {tx("Harness")}
        </th>
        <th scope="col" className={TH}>
          {tx("Where")}
        </th>
        <th scope="col" className={TH}>
          {tx("Activity · 2 h")}
        </th>
        <th scope="col" className={cn(TH, "text-right")}>
          {tx("Calls")}
        </th>
        <th scope="col" className={TH}>
          {tx("Last output")}
        </th>
        <th scope="col" className={TH}>
          {tx("Process")}
        </th>
        <th scope="col" className={cn(TH, STICK)}>
          <span className="sr-only">{tx("Actions")}</span>
        </th>
      </tr>
    </thead>
  );
}

function AgentRow({ r, v }: { r: Row; v: AgentsView }) {
  const calls = v.calls(r.t.id);
  const span = spanOf(r, v.now);
  const quiet = r.state.bucket === "waiting" && span.last !== null && v.now - span.last > QUIET_MS;
  const process = costFacts(r, v.now).join(" · ");
  return (
    <tr className="group/row border-b border-white/[0.06] hover:bg-[var(--glass-hover)]">
      <td className={TD}>
        <span
          className={cn(
            "flex items-center gap-1.5 text-xs whitespace-nowrap",
            STATE_TEXT[r.state.bucket] ?? "text-ink-2",
          )}
        >
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", r.state.dot)} />
          {r.state.label}
        </span>
        {r.t.error && (
          <span
            data-i18n="server"
            className="mt-1 block max-w-[220px] truncate text-xs text-bad"
            title={r.t.error}
          >
            {r.t.error}
          </span>
        )}
      </td>
      <td className={TD}>
        <span className="flex items-center gap-1.5">
          <HarnessChip t={r.t} />
          {r.t.ticket && (
            <span data-i18n="server" className="pill shrink-0 font-mono">
              {r.t.ticket}
            </span>
          )}
        </span>
      </td>
      <td className={TD}>
        <span
          data-i18n="server"
          className="block max-w-[260px] truncate font-mono text-xs"
          title={r.t.cwd}
        >
          {placeText(r)}
        </span>
      </td>
      <td className={cn(TD, "w-32 min-w-32")}>
        <ActivityStrip calls={calls} harness={r.t.harness} span={span} now={v.now} compact />
      </td>
      <td className={cn(TD, "text-right text-xs tabular-nums")}>
        {calls ? calls.reduce((n, c) => n + c, 0).toLocaleString(LOCALE) : "—"}
      </td>
      <td className={TD}>
        <span
          className={cn(
            "block text-xs whitespace-nowrap tabular-nums",
            quiet ? "text-warn" : "text-ink-2",
          )}
        >
          {span.last === null
            ? tx("no output")
            : relativeTime(new Date(span.last).toISOString(), v.now)}
        </span>
        {r.a?.lastLine && (
          <span
            data-i18n="server"
            className="mt-0.5 block max-w-[260px] truncate font-mono text-2xs text-ink-2"
            title={r.a.lastLine}
          >
            {r.a.lastLine}
          </span>
        )}
      </td>
      <td className={TD}>
        <span
          className="block max-w-[220px] truncate text-xs text-ink-2 tabular-nums"
          title={process}
        >
          {process}
        </span>
      </td>
      <td className={cn(TD, STICK, "py-1")}>
        <AgentActions r={r} grid={v.grid} onAction={(a) => v.act(r, a)} fold />
      </td>
    </tr>
  );
}

function AgentTable({ rows, v, label }: { rows: Row[]; v: AgentsView; label: string }) {
  return (
    <div className="relative overflow-x-auto">
      <table aria-label={label} className="w-full border-collapse">
        <Head />
        <tbody>
          {rows.map((r) => (
            <AgentRow key={r.t.id} r={r} v={v} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

// A folded group: a summary row with its title and count, the rows inside once opened.
function FoldRow({
  title,
  count,
  hint,
  children,
}: {
  title: string;
  count?: ReactNode;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <details aria-label={title} className="group border-b border-line">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2 py-2 text-xs text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
        <span className="grid transition-transform group-open:rotate-90">
          <Icon name="chevron" size={14} />
        </span>
        <span className="text-ink">{title}</span>
        {count !== undefined && <span className="tabular-nums">{count}</span>}
        {hint && <span className="ml-2">{hint}</span>}
      </summary>
      <div className="pb-2">{children}</div>
    </details>
  );
}

function PerformanceCard({
  r,
  index,
  v,
  selected,
  onSelect,
}: {
  r: Row;
  index: number;
  v: AgentsView;
  selected: boolean;
  onSelect: () => void;
}) {
  const calls = v.calls(r.t.id);
  const totalCalls = calls ? calls.reduce((n, c) => n + c, 0) : null;
  const span = spanOf(r, v.now);
  const quiet = r.state.bucket === "waiting" && span.last !== null && v.now - span.last > QUIET_MS;
  const process = costFacts(r, v.now).join(" · ");
  const preview = r.t.agent?.question ?? r.t.agent?.lastMessage ?? r.a?.lastLine ?? null;
  const readable = canRead(r.t);
  const asking = r.state.bucket === "waiting" && r.kind !== "turn";
  return (
    <li
      className={cn(
        "surface-card group/row grid grid-cols-1 items-center gap-3 px-4 py-3 transition-[border-color,background-color] duration-150 lg:grid-cols-[24px_minmax(170px,220px)_1fr_minmax(170px,230px)]",
        asking &&
          "border-warn/45 shadow-[0_0_24px_-8px_color-mix(in_oklab,var(--warn)_28%,transparent)]",
        selected &&
          "border-[color-mix(in_oklab,var(--block,var(--accent))_55%,transparent)] bg-[color-mix(in_oklab,var(--block,var(--accent))_10%,var(--surface-card))]",
      )}
    >
      <span
        aria-hidden
        className="hidden text-center font-medium text-base text-ink-2 tabular-nums lg:block"
      >
        {index + 1}
      </span>

      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <HarnessChip t={r.t} />
          {r.t.ticket && (
            <span data-i18n="server" className="pill shrink-0 font-mono">
              {r.t.ticket}
            </span>
          )}
        </div>
        <span data-i18n="server" className="truncate font-mono text-xs text-ink-2" title={r.t.cwd}>
          {placeText(r)}
        </span>
        <span
          className={cn(
            "flex items-center gap-1.5 text-xs whitespace-nowrap",
            STATE_TEXT[r.state.bucket] ?? "text-ink-2",
          )}
        >
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", r.state.dot)} />
          {r.state.label}
        </span>
        {r.t.error && (
          <span data-i18n="server" className="truncate text-xs text-bad" title={r.t.error}>
            {r.t.error}
          </span>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <ActivityStrip
          calls={calls}
          harness={r.t.harness}
          span={span}
          now={v.now}
          waiting={r.state.bucket === "waiting"}
          variant="performance"
          state={r.state.bucket}
        />
        {preview && (
          <p
            data-i18n="server"
            className="line-clamp-2 font-mono text-2xs text-ink-2"
            title={preview}
          >
            {preview}
          </p>
        )}
      </div>

      <div className="flex min-w-0 flex-col items-start gap-1.5 lg:items-end">
        <div className="flex w-full items-baseline justify-between gap-2 lg:justify-end">
          <span className="font-medium text-lg leading-none text-ink tabular-nums">
            {totalCalls !== null ? totalCalls.toLocaleString(LOCALE) : "—"}
          </span>
          <span className="text-caps font-semibold uppercase tracking-[0.06em] text-ink-2">
            {tx("Calls")}
          </span>
          <span
            className={cn(
              "ml-auto text-xs whitespace-nowrap tabular-nums lg:ml-2",
              quiet ? "text-warn" : "text-ink-2",
            )}
          >
            {span.last === null
              ? tx("no output")
              : relativeTime(new Date(span.last).toISOString(), v.now)}
          </span>
        </div>
        <span className="max-w-full truncate text-2xs text-ink-2 tabular-nums" title={process}>
          {process}
        </span>
        <div className="flex flex-wrap items-center gap-1">
          {readable && (
            <button
              type="button"
              className="btn-ghost text-xs"
              aria-pressed={selected}
              onClick={onSelect}
            >
              {selected ? tx("Hide") : tx("Inspect")}
            </button>
          )}
          <AgentActions r={r} grid={v.grid} onAction={(a) => v.act(r, a)} fold />
        </div>
      </div>
    </li>
  );
}

const NO_DICTATION = {
  phase: "idle" as const,
  live: false,
  level: 0,
  seconds: 0,
  start: () => {},
  stop: async () => {},
  cancel: () => {},
};

// Live split-pane session inspector: reuses ConversationReader and the
// unified ReaderComposer so you can read and answer waiting sessions without leaving /agents.
function SessionInspector({ row, onClose }: { row: Row; onClose: () => void }) {
  const navigate = useNavigate();
  const openInDeck = () =>
    void navigate({
      to: "/terminals",
      search: deckSearch({ node: row.place?.node ?? nodeKey(row.t), t: row.t.id }),
    });
  return (
    <aside
      aria-label={tx("Session inspector")}
      className="surface-card enter-side flex h-[540px] min-h-0 flex-col overflow-hidden xl:h-auto xl:w-[460px] xl:shrink-0 2xl:w-[520px]"
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-white/[0.08] bg-white/[0.03] px-3">
        <HarnessChip t={row.t} />
        <span className="min-w-0 flex-1 truncate font-medium text-xs text-ink">
          {terminalLabel(row.t)}
        </span>
        <Link
          to="/terminals"
          search={deckSearch({ node: row.place?.node ?? nodeKey(row.t), t: row.t.id })}
          className="btn-ghost text-xs"
        >
          {tx("Open in Deck")}
        </Link>
        <button
          type="button"
          className="btn-ghost"
          aria-label={tx("Close inspector")}
          onClick={onClose}
        >
          <Icon name="close" size={14} />
        </button>
      </header>
      <div className="relative min-h-0 flex-1">
        <ConversationReader
          info={row.t}
          font={12}
          status
          onTerminal={openInDeck}
          footer={
            <ReaderComposer
              info={row.t}
              onTerminal={openInDeck}
              id={row.t.id}
              enabled={row.t.state === "running"}
              dictation={NO_DICTATION}
              voice={false}
              dense
              held={row.t.agent?.asks === "permission"}
              label={tx("Message to {name}", { name: kindLabel(row.t) })}
            />
          }
        />
      </div>
    </aside>
  );
}

export function Board({ v }: { v: AgentsView }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const wide = useMedia("(min-width: 1440px)");
  const live = v.rows
    .filter((r) => r.state.bucket === "waiting" || r.state.bucket === "working")
    .sort((a, b) => ORDER(a) - ORDER(b));
  const closed = v.rows.filter((r) => r.state.bucket === "ended");
  const quiet = v.rows.filter(
    (r) => r.state.bucket === "idle" || r.state.bucket === "failed" || r.state.bucket === "unknown",
  );
  const n = (b: Row["state"]["bucket"]) => quiet.filter((r) => r.state.bucket === b).length;
  const inspected = selectedId
    ? (live.find((r) => r.t.id === selectedId && canRead(r.t)) ?? null)
    : null;
  // Wide, the inspector opens on the first readable agent and keeps it: the list reorders on
  // every poll, and the agent under the cursor must not change before the next Enter. It moves
  // on only once that agent is no longer shown.
  const first = live.find((r) => canRead(r.t))?.t.id ?? null;
  useEffect(() => {
    if (wide && !dismissed && !inspected && first) setSelectedId(first);
  }, [wide, dismissed, inspected, first]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 xl:flex-row">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {live.length > 0 ? (
          <ul aria-label={tx("Asking, working and done unread")} className="flex flex-col gap-2.5">
            {live.map((r, i) => (
              <PerformanceCard
                key={r.t.id}
                r={r}
                index={i}
                v={v}
                selected={inspected?.t.id === r.t.id}
                onSelect={() => {
                  if (inspected?.t.id === r.t.id) {
                    setSelectedId(null);
                    setDismissed(true);
                  } else {
                    setSelectedId(r.t.id);
                    setDismissed(false);
                  }
                }}
              />
            ))}
          </ul>
        ) : (
          <p className="border-b border-line px-2 py-3 text-xs text-ink-2">
            {tx("Nothing asks, works or waits unread.")}
          </p>
        )}
        <FoldRow title={tx("Closed")} count={closed.length} hint={tx("View · Grid · Remove")}>
          {closed.length > 0 ? (
            <AgentTable rows={closed} v={v} label={tx("Closed")} />
          ) : (
            <p className="px-2 text-xs text-ink-2">{tx("None.")}</p>
          )}
        </FoldRow>
        <FoldRow
          title={tx("Idle, failed and no data")}
          count={tx("Idle {idle} · Failed {failed} · No data {unknown}", {
            idle: n("idle"),
            failed: n("failed"),
            unknown: n("unknown"),
          })}
        >
          {quiet.length > 0 ? (
            <AgentTable rows={quiet} v={v} label={tx("Idle, failed and no data")} />
          ) : (
            <p className="px-2 text-xs text-ink-2">{tx("None.")}</p>
          )}
        </FoldRow>
        <FoldRow
          title={tx("Outside the app")}
          count={v.snapshot.data ? v.outside.length : undefined}
          hint={tx("view only")}
        >
          <div className="flex flex-col gap-2 px-2">
            <OutsideState v={v}>
              {(list) => (
                <ul aria-label={tx("Sessions outside the app")} className="flex flex-col gap-1.5">
                  {list.slice(0, OUTSIDE_FIRST).map((s) => {
                    const st = sessionLabel(s);
                    const when = s.updatedAt ?? s.startedAt;
                    const use = usageText(s.cpu, s.rssKb);
                    return (
                      <li
                        key={`${s.harness}:${s.id}`}
                        className="flex flex-col gap-1 rounded-md px-2 py-1.5 text-xs"
                      >
                        <span className="flex items-center gap-2">
                          <span
                            aria-hidden
                            className={cn("size-1.5 shrink-0 rounded-full", st.dot)}
                          />
                          <span className="font-medium">{HARNESS_LABEL[s.harness]}</span>
                          <span className="truncate text-ink-2">{st.label}</span>
                          {when && (
                            <span className="ml-auto shrink-0 text-2xs text-ink-2 tabular-nums">
                              {relativeTime(when, v.now)}
                            </span>
                          )}
                        </span>
                        <span
                          data-i18n="server"
                          className="truncate pl-3.5 font-mono text-2xs text-ink-2"
                          title={s.name ? `${s.name} · ${s.cwd}` : s.cwd}
                        >
                          {s.name ? `${s.name} · ` : ""}
                          {shortPath(s.cwd)}
                        </span>
                        {use && <span className="pl-3.5 font-mono text-2xs text-ink-2">{use}</span>}
                        <span className="max-w-80 pl-3.5">
                          <ActivityStrip
                            calls={v.calls(`${s.harness}:${s.id}`)}
                            harness={s.harness}
                            span={{
                              start: Date.parse(s.startedAt ?? when ?? "") || v.now,
                              end: v.now,
                              last: when ? Date.parse(when) || null : null,
                            }}
                            now={v.now}
                            compact
                          />
                        </span>
                      </li>
                    );
                  })}
                  {list.length > OUTSIDE_FIRST && (
                    <li className="px-2 text-xs text-ink-2">
                      {tx("and {n} more", {
                        n: (list.length - OUTSIDE_FIRST).toLocaleString(LOCALE),
                      })}
                    </li>
                  )}
                </ul>
              )}
            </OutsideState>
            <p className="px-2 text-2xs text-ink-2">
              {outsideNote(v.snapshot.data?.missing ?? [])}
            </p>
          </div>
        </FoldRow>
      </div>
      {inspected && (
        <SessionInspector
          key={inspected.t.id}
          row={inspected}
          onClose={() => {
            setSelectedId(null);
            setDismissed(true);
          }}
        />
      )}
    </div>
  );
}
