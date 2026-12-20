import { Link } from "@tanstack/react-router";
import type { Harness } from "../../../shared/harness-capabilities.ts";
import { t as tx } from "../../i18n.ts";
import { cn } from "../../lib/utils.ts";
import { GroupHead, InlineError } from "../../ui.tsx";
import { HARNESS_LABEL } from "../terminals/queries.ts";
import { ageWords, type ColumnAge } from "./age.ts";
import type { TicketsSearch } from "./board.tsx";
import type { TicketRow } from "./groups.ts";

// The plot's height, a dot's hit box, and how far apart two dots at the same height sit.
const PLOT = 112;
const HIT = 20;
const STEP = 14;
// Day ticks on the log scale, and the tops the scale may end at.
const TICKS = [0, 1, 7, 30, 90, 365, 730];
const TOPS = [7, 30, 90, 365, 730, 1825];
const tickText = (d: number) =>
  d === 0 ? tx("today") : d >= 365 ? tx("{n} y", { n: d / 365 }) : tx("{n} d", { n: d });

export type MapColumn = { name: string; tickets: TicketRow[] };

type Dot = { t: TicketRow; days: number; long: string; shown: boolean; bottom: number; x: number };

// Side offsets so two dots at about the same height never cover each other: 0, +14, -14, +28…
function spread(dots: Omit<Dot, "x">[]): Dot[] {
  const placed: Dot[] = [];
  for (const d of dots.toSorted((a, b) => a.bottom - b.bottom)) {
    let n = 0;
    const offset = (i: number) => (i === 0 ? 0 : Math.ceil(i / 2) * STEP * (i % 2 ? 1 : -1));
    while (n < 12 && placed.some((p) => p.x === offset(n) && Math.abs(p.bottom - d.bottom) < 12))
      n++;
    placed.push({ ...d, x: offset(n) });
  }
  return placed;
}

function Swatch({ className }: { className: string }) {
  return <span aria-hidden className={cn("size-2 shrink-0 rounded-full", className)} />;
}

// Whose dot it is, by fill: the user's filled, a teammate's hollow, nobody's dashed grey.
const fill = (mine: boolean, t: TicketRow) =>
  mine
    ? "bg-[var(--accent)]"
    : t.assignee
      ? "border-[1.5px] border-ink bg-[var(--surface-card)]"
      : "border-[1.5px] border-dashed border-ink-2";
// A ring in the colour of the AI working on it.
const RING = "shadow-[0_0_0_2px_var(--surface-card),0_0_0_4px_var(--h)]";

// Since when each ticket the page's filters pick sits in its column: the board's columns on
// X as Jira names them, days on a log scale on Y. The board's other tickets stay as faint
// context, not links. A ticket whose changelog was not read is said above, never plotted at 0.
// While the ages load the frame stands without dots; `coming`: the ages shown belong to the
// board before, so a ticket they lack is still on its way, not failed.
export function AgeMap({
  columns,
  shown,
  ages,
  coming = false,
  isMine,
  agentsOf,
  picked,
  search,
  now,
  onRetry,
}: {
  columns: MapColumn[];
  shown: Set<string>;
  ages: Record<string, ColumnAge> | Error | "loading";
  coming?: boolean;
  isMine: (t: TicketRow) => boolean;
  agentsOf: (key: string) => Harness[];
  picked: string | undefined;
  search: TicketsSearch;
  now: number;
  onRetry: () => void;
}) {
  const read = ages instanceof Error || ages === "loading" ? {} : ages;
  const failed = columns
    .flatMap((c) => c.tickets)
    .flatMap((t) => {
      const a = read[t.key];
      if (ages instanceof Error || ages === "loading" || !shown.has(t.key)) return [];
      if (!a) return coming ? [] : [{ key: t.key, error: tx("no age in the server's answer") }];
      return "error" in a ? [{ key: t.key, error: a.error }] : [];
    });
  const notRead =
    ages instanceof Error
      ? tx("Days in column not read: {error}", { error: ages.message })
      : failed.length > 0
        ? tx("Days in column not read for {keys}: {errors}", {
            keys: failed.map((f) => f.key).join(", "),
            errors: [...new Set(failed.map((f) => f.error))].join(" · "),
          })
        : null;
  const aged = columns.map((c) => ({
    name: c.name,
    dots: c.tickets.flatMap((t) => {
      const a = read[t.key];
      if (!a || "error" in a) return [];
      const w = ageWords(a, now);
      return [{ t, days: w.days, long: w.long, shown: shown.has(t.key) }];
    }),
  }));
  const most = Math.max(0, ...aged.flatMap((c) => c.dots.map((d) => d.days)));
  const top = TOPS.find((d) => d >= most) ?? most;
  const y = (d: number) => (Math.log1p(d) / Math.log1p(top)) * (PLOT - HIT);
  const cols = aged.map((c) => ({
    name: c.name,
    count: c.dots.filter((d) => d.shown).length,
    dots: spread(c.dots.map((d) => ({ ...d, bottom: y(Math.min(d.days, top)) }))),
  }));

  return (
    <section
      aria-labelledby="age-map-title"
      aria-busy={ages === "loading" || coming}
      className="surface-card hidden shrink-0 flex-col p-3.5 md:flex"
    >
      <GroupHead
        as="h2"
        id="age-map-title"
        title={tx("Days in column")}
        action={
          <span className="flex items-center gap-3 text-2xs text-ink-2">
            <span className="flex items-center gap-1.5">
              <Swatch className="bg-[var(--accent)]" />
              {tx("Mine")}
            </span>
            <span className="flex items-center gap-1.5">
              <Swatch className="border-[1.5px] border-ink" />
              {tx("Team")}
            </span>
            <span className="flex items-center gap-1.5">
              <Swatch className="border-[1.5px] border-dashed border-ink-2" />
              {tx("Unassigned")}
            </span>
            <span className="flex items-center gap-1.5" data-harness="claude">
              <Swatch className={`border-[1.5px] border-ink ${RING}`} />
              {tx("Agent on it")}
            </span>
            <span>{tx("log scale")}</span>
          </span>
        }
      />
      <div className="flex">
        <div aria-hidden className="relative w-12 shrink-0" style={{ height: PLOT }}>
          {TICKS.filter((d) => d <= top).map((d) => (
            <span
              key={d}
              className="absolute right-2 text-2xs leading-3 text-ink-2 tabular-nums"
              style={{ bottom: y(d) + HIT / 2 - 6 }}
            >
              {tickText(d)}
            </span>
          ))}
        </div>
        <div className="relative flex min-w-0 flex-1" style={{ height: PLOT }}>
          {TICKS.filter((d) => d <= top).map((d) => (
            <span
              key={d}
              aria-hidden
              className="absolute inset-x-0 h-px bg-white/[0.07]"
              style={{ bottom: y(d) + HIT / 2 }}
            />
          ))}
          {cols.map((c, i) => (
            <div
              key={c.name}
              className={cn("relative min-w-0 flex-1", i > 0 && "border-l border-white/[0.07]")}
            >
              {c.dots.map((d) =>
                d.shown ? (
                  <MapDot
                    key={d.t.key}
                    d={d}
                    column={c.name}
                    mine={isMine(d.t)}
                    agents={agentsOf(d.t.key)}
                    picked={d.t.key === picked}
                    search={search}
                  />
                ) : (
                  <span
                    key={d.t.key}
                    aria-hidden
                    className="absolute size-1.5 -translate-x-1/2 rounded-full bg-[var(--ink-2)] opacity-40"
                    style={{ left: `calc(50% + ${d.x}px)`, bottom: d.bottom + HIT / 2 - 3 }}
                  />
                ),
              )}
            </div>
          ))}
        </div>
      </div>
      <div aria-hidden className="ml-12 flex">
        {cols.map((c) => (
          <span
            key={c.name}
            className="min-w-0 flex-1 truncate px-2 pt-1 text-center text-2xs text-ink-2"
            title={c.name}
          >
            {c.name} <span className="tabular-nums">{c.count}</span>
          </span>
        ))}
      </div>
      {ages === "loading" && (
        <p className="mt-1 text-xs text-ink-2">{tx("Reading each ticket's history in Jira…")}</p>
      )}
      {notRead && (
        <InlineError className="mt-1 flex items-center gap-2 text-xs">
          <span className="min-w-0 truncate" title={notRead}>
            {notRead}
          </span>
          <button type="button" className="btn-ghost shrink-0" onClick={onRetry}>
            {tx("Retry")}
          </button>
        </InlineError>
      )}
    </section>
  );
}

function MapDot({
  d,
  column,
  mine,
  agents,
  picked,
  search,
}: {
  d: Dot;
  column: string;
  mine: boolean;
  agents: Harness[];
  picked: boolean;
  search: TicketsSearch;
}) {
  const who = mine ? tx("yours") : (d.t.assignee?.displayName ?? tx("unassigned"));
  const working =
    agents.length > 0
      ? `, ${tx("{agents} on it", { agents: agents.map((h) => HARNESS_LABEL[h]).join(` ${tx("and")} `) })}`
      : "";
  const name = `${d.t.key}, ${column}, ${d.long}, ${who}${working}`;
  return (
    <Link
      to="/tickets/$key"
      params={{ key: d.t.key }}
      search={search}
      data-ticket={d.t.key}
      data-dot=""
      data-harness={agents[0]}
      aria-label={name}
      title={`${name}\n${d.t.summary}`}
      aria-current={picked ? "page" : undefined}
      className="group/dot absolute grid size-6 -translate-x-1/2 place-items-center rounded-full hover:bg-[var(--glass-hover)] aria-[current=page]:bg-[var(--glass-selected)]"
      style={{ left: `calc(50% + ${d.x}px)`, bottom: d.bottom }}
    >
      <span
        className={cn(
          "size-2.5 rounded-full transition-transform duration-100 [@media(hover:hover)_and_(pointer:fine)]:group-hover/dot:scale-125",
          fill(mine, d.t),
          agents.length > 0 && RING,
        )}
      />
    </Link>
  );
}
