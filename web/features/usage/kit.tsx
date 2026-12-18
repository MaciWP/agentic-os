import { type ReactNode, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { plural, t as tx } from "../../i18n.ts";
import { Icon, type IconName } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { InfoTip } from "../../ui.tsx";
import type { UsageTab } from "./queries.ts";
import { hasGoal, type Target, type Verdict, verdictOf } from "./targets.ts";

// The one vocabulary Usage is written in, so every part of the page reads the same way: a
// section with its title, a strip of figures, a label over a list, a table in a bordered box,
// and a note.

// What a figure is for: the decision it serves, behind an info icon beside its name, so the
// page reads as figures and the reason is one hover or one Tab away.
export function Why({ children }: { children: string }) {
  return <InfoTip>{tx("What it is for: {why}", { why: children })}</InfoTip>;
}

export function Section({
  id,
  title,
  hint,
  why,
  children,
}: {
  id: string;
  title: string;
  hint?: ReactNode;
  why?: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-4">
      <header className="flex min-w-0 items-baseline gap-3">
        <h2 id={id} className="section-title shrink-0 scroll-mt-4">
          {title}
        </h2>
        {why && <Why>{why}</Why>}
        {hint && <span className="min-w-0 text-xs text-ink-2 tabular-nums">{hint}</span>}
      </header>
      {children}
    </section>
  );
}

// The page's topics, one tab each: the period at a glance, what was spent, by which model,
// whether Log Pose and the skill router help, what Poneglyph costs and changes, what is broken,
// and what was used. Each keeps its colour on its underline.
export const TABS: Record<UsageTab, { label: string; icon: IconName }> = {
  general: { label: tx("General"), icon: "usage" },
  spend: { label: tx("Spend and tickets"), icon: "receipt" },
  models: { label: tx("Models"), icon: "cpu" },
  logpose: { label: "Log Pose", icon: "compass" },
  router: { label: tx("Router and skills"), icon: "route" },
  poneglyph: { label: "Poneglyph", icon: "book" },
  health: { label: tx("Tooling"), icon: "doctor" },
  inventory: { label: tx("Inventory"), icon: "package" },
};

// What marks a tab from any other: its goals off, and for Tooling the faults it lists.
export type TabMarks = Partial<Record<UsageTab, { off?: number; faults?: number }>>;

// One count per tab, named in full: the faults when there are any (they hold the goal they
// break), else the goals off.
function Mark({ off = 0, faults = 0 }: { off?: number; faults?: number }) {
  const n = faults || off;
  if (n === 0) return null;
  const parts = [
    faults > 0 && plural(faults, { one: "{n} failure", other: "{n} failures" }),
    off > 0 && plural(off, { one: "{n} goal off", other: "{n} goals off" }),
  ].filter(Boolean);
  const label = parts.join(", ");
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="rounded-full bg-[color-mix(in_oklch,var(--bad)_18%,transparent)] px-1.5 text-2xs leading-4 font-semibold text-bad tabular-nums"
    >
      {n}
    </span>
  );
}

// The row of topics, between the page bar and the panel, so it never scrolls away; on a
// phone it wraps to a second line rather than hide a tab past the edge. A switch shows at
// once: no fade on the label or the underline.
export function UsageTabList({ marks }: { marks: TabMarks }) {
  return (
    <div className="shrink-0 border-b border-white/[0.07] bg-[rgb(13_16_23_/_0.38)] px-4 md:px-8 xl:px-10">
      <TabsList
        variant="line"
        aria-label={tx("Usage topics")}
        className="flex-wrap justify-start gap-x-6 p-0 group-data-horizontal/tabs:h-auto"
      >
        {(Object.keys(TABS) as UsageTab[]).map((id) => {
          const t = TABS[id];
          return (
            <TabsTrigger
              key={id}
              value={id}
              className="h-10 flex-none gap-2 rounded-none px-0 text-[13px] font-medium text-ink-2 transition-none after:bg-ink after:transition-none group-data-horizontal/tabs:after:-bottom-px hover:text-ink data-active:text-ink dark:text-ink-2 dark:hover:text-ink dark:data-active:text-ink [&_svg]:size-auto"
            >
              <span className="text-ink-2">
                <Icon name={t.icon} size={15} />
              </span>
              {t.label}
              <Mark {...marks[id]} />
            </TabsTrigger>
          );
        })}
      </TabsList>
    </div>
  );
}

export const VERDICTS: Record<Verdict, { icon: IconName; text: string; className: string }> = {
  ok: { icon: "done", text: tx("on goal"), className: "text-ok" },
  warn: { icon: "warning", text: tx("watch"), className: "text-warn" },
  bad: { icon: "bad", text: tx("off goal"), className: "text-bad" },
};

// A figure's target: its verdict in a shape and a word, never colour alone, and the goal.
// `n`: the count a share is out of, for a target against a measured rate.
export type GoalOf = { value: number | null; target: Target; n?: number };

export function Goal({ value, target, n }: GoalOf) {
  const verdict = value === null ? null : verdictOf(value, target, n);
  if (verdict === null)
    return (
      <span className="text-2xs text-ink-2">
        {hasGoal(target) ? tx("goal {goal} · no data", { goal: target.text }) : target.text}
      </span>
    );
  const v = VERDICTS[verdict];
  return (
    <span className="flex items-center gap-1.5 text-2xs">
      <span className={cn("inline-flex", v.className)}>
        <Icon name={v.icon} size={12} />
      </span>
      <span className={v.className}>{v.text}</span>
      <span className="text-ink-2">{tx("· goal {goal}", { goal: target.text })}</span>
    </span>
  );
}

// What names a figure, a list or a chart inside a section.
export function Label({ children, className }: { children: ReactNode; className?: string }) {
  return <h3 className={cn("text-xs text-ink-2", className)}>{children}</h3>;
}

const COLS = {
  2: "",
  3: "md:grid-cols-3",
  4: "md:grid-cols-4",
  5: "md:grid-cols-3 xl:grid-cols-5",
} as const;

// Figures side by side inside a smoked obsidian card band with specular top rim.
export function StatStrip({
  label,
  cols = 4,
  children,
}: {
  label: string;
  cols?: keyof typeof COLS;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className={cn(
        "surface-card grid grid-cols-2 divide-y divide-white/[0.06] overflow-hidden md:divide-x md:divide-y-0",
        COLS[cols],
      )}
    >
      {children}
    </section>
  );
}

// The only way the page shows a figure: micro-label, tabular hero figure, optional progress bar
// and one or two context lines (aligned with KpiStat grammar).
export function Stat({
  label,
  value,
  sub,
  chart,
  progress,
  tone,
  title,
  why,
  goal,
}: {
  label: string;
  value: string;
  sub?: ReactNode;
  chart?: ReactNode;
  progress?: number;
  tone?: "ok" | "warn" | "bad";
  title?: string;
  // The decision the figure serves.
  why?: string;
  // Its target, with the figure as a share or a count to judge.
  goal?: GoalOf;
}) {
  const verdict = goal && goal.value !== null ? verdictOf(goal.value, goal.target, goal.n) : null;
  const shade = tone ?? (verdict === "ok" || verdict === null ? undefined : verdict);
  const barTone =
    shade === "bad"
      ? "bg-bad"
      : shade === "warn"
        ? "bg-warn"
        : shade === "ok"
          ? "bg-ok"
          : "bg-[var(--block,var(--accent))]";
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-4 py-3.5" title={title}>
      <div className="flex min-w-0 items-center gap-1.5">
        <Label className="min-w-0 text-[10px] font-semibold uppercase tracking-[0.07em]">
          {label}
        </Label>
        {why && <Why>{why}</Why>}
      </div>
      <span
        className={cn(
          "text-[22px] leading-tight font-medium tracking-[-0.015em] break-words tabular-nums",
          shade === "ok" && "text-ok",
          shade === "warn" && "text-warn",
          shade === "bad" && "text-bad",
        )}
      >
        {value}
      </span>
      {progress !== undefined && (
        <div
          aria-hidden="true"
          className="h-[3px] w-full max-w-28 overflow-hidden rounded-full bg-white/10"
        >
          <div
            className={`h-full rounded-full ${barTone}`}
            style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
          />
        </div>
      )}
      {goal && <Goal {...goal} />}
      {/* A figure is never cut: in a narrow column it breaks before its unit. A note says
          what the figure means: it wraps rather than lose its end. A row that
          must stay on one line truncates itself, with a title. */}
      {sub && <div className="flex min-w-0 flex-col gap-0.5 text-xs text-ink-2">{sub}</div>}
      {chart}
    </div>
  );
}

export type Col<T> = {
  head: string;
  cell: (row: T) => ReactNode;
  num?: boolean;
  title?: (row: T) => string;
  className?: string;
};

// The only table: 12 px rows split by a line, numbers right-aligned in figures of one width.
export function Table<T>({
  label,
  rows,
  cols,
  rowKey,
  empty,
}: {
  label: string;
  rows: T[];
  cols: Col<T>[];
  rowKey: (row: T) => string;
  empty: string;
}) {
  if (rows.length === 0) return <p className="px-4 py-3 text-xs text-ink-2">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full text-xs">
        <thead>
          <tr className="border-b border-white/[0.07] bg-white/[0.02] text-left text-[10px] uppercase tracking-[0.07em] text-ink-2">
            {cols.map((c) => (
              <th
                key={c.head}
                scope="col"
                className={cn("px-4 py-2.5 font-semibold", c.num && "text-right", c.className)}
              >
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)} className="border-t border-white/[0.06] hover:bg-white/[0.03]">
              {cols.map((c) => (
                <td
                  key={c.head}
                  title={c.title?.(r)}
                  className={cn(
                    "px-4 py-2",
                    c.num && "text-right font-mono tabular-nums",
                    c.className,
                  )}
                >
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Framed smoked obsidian card for tables, charts and list panels.
export function Box({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("surface-card min-w-0 overflow-hidden", className)}>{children}</div>;
}

// Rows a panel shows before "See all".
export const PANEL_ROWS = 8;

// One chart with a short hint, its table on demand and, past PANEL_ROWS rows, the rest
// unfolded in place: never a box that scrolls inside the page.
export function Panel({
  title,
  hint,
  rows,
  chart,
  table,
  why,
}: {
  title: string;
  hint: string;
  why?: string;
  // How many rows there are in all.
  rows: number;
  chart: (limit: number) => ReactNode;
  table?: (limit: number) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const [asTable, setAsTable] = useState(false);
  const limit = all ? Number.POSITIVE_INFINITY : PANEL_ROWS;
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3">
      <header className="flex min-w-0 items-baseline gap-2">
        <h3 className="shrink-0 text-ui font-medium">{title}</h3>
        {why && <Why>{why}</Why>}
        <span className="min-w-0 flex-1 truncate text-xs text-ink-2" title={hint}>
          {hint}
        </span>
        {table && (
          <button
            type="button"
            className="btn-ghost shrink-0 px-2"
            aria-pressed={asTable}
            onClick={() => setAsTable((t) => !t)}
          >
            {asTable ? tx("View as chart") : tx("View as table")}
          </button>
        )}
      </header>
      <Box>
        {asTable && table ? table(limit) : chart(limit)}
        {rows > PANEL_ROWS && (
          <button
            type="button"
            className="btn-ghost w-full rounded-none border-t border-line py-1.5 text-xs"
            aria-expanded={all}
            onClick={() => setAll((a) => !a)}
          >
            {all ? tx("See less") : tx("See all ({rows})", { rows })}
          </button>
        )}
      </Box>
    </section>
  );
}

// Something the reader should know before trusting the figures; "bad" when something failed.
// The actions sit in the row, not in the corner, because there can be two of them.
export function Note({
  tone = "info",
  title,
  action,
  children,
}: {
  tone?: "info" | "bad";
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Alert
      variant={tone === "bad" ? "destructive" : "default"}
      role={tone === "bad" ? "alert" : "note"}
      className="flex items-center gap-4 px-4 py-2.5"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <AlertTitle className="text-xs">{title}</AlertTitle>
        <AlertDescription className="text-xs">{children}</AlertDescription>
      </div>
      {action && <div className="flex shrink-0 gap-2">{action}</div>}
    </Alert>
  );
}
