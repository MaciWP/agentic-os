import { cn } from "cn";
import { type CSSProperties, type ReactNode, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Icon, type IconName } from "../../icons.tsx";
import { InfoTip } from "../../ui.tsx";
import type { UsageTab } from "./queries.ts";
import { hasGoal, type Target, type Verdict, verdictOf } from "./targets.ts";

// The one vocabulary Usage is written in, so every part of the page reads the same way: a
// section with its title, a strip of figures, a label over a list, a table in a bordered box,
// and a note.

// What a figure is for: the decision it serves, behind an info icon beside its name, so the
// page reads as figures and the reason is one hover or one Tab away.
export function Why({ children }: { children: string }) {
  return <InfoTip>{`What it is for: ${children}`}</InfoTip>;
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
        {hint && <span className="min-w-0 text-[12px] text-ink-2 tabular-nums">{hint}</span>}
      </header>
      {children}
    </section>
  );
}

// The page's topics, one tab each: the period at a glance, what was spent, by which model,
// whether Log Pose and the skill router help, what Poneglyph costs and changes, what is broken,
// and what was used. Each keeps its colour on its underline.
export const TABS: Record<UsageTab, { label: string; icon: IconName; color: string }> = {
  general: { label: "General", icon: "usage", color: "var(--accent)" },
  spend: { label: "Spend and tickets", icon: "receipt", color: "var(--cat-4)" },
  models: { label: "Models", icon: "cpu", color: "var(--cat-2)" },
  logpose: { label: "Log Pose", icon: "compass", color: "var(--cat-1)" },
  router: { label: "Router and skills", icon: "route", color: "var(--cat-1)" },
  poneglyph: { label: "Poneglyph", icon: "book", color: "var(--cat-5)" },
  health: { label: "Tooling", icon: "doctor", color: "var(--cat-3)" },
  inventory: { label: "Inventory", icon: "package", color: "var(--ink-2)" },
};

// What marks a tab from any other: its goals off, and for Tooling the faults it lists.
export type TabMarks = Partial<Record<UsageTab, { off?: number; faults?: number }>>;

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

// One count per tab, named in full: the faults when there are any (they hold the goal they
// break), else the goals off.
function Mark({ off = 0, faults = 0 }: { off?: number; faults?: number }) {
  const n = faults || off;
  if (n === 0) return null;
  const parts = [
    faults > 0 && plural(faults, "failure", "failures"),
    off > 0 && plural(off, "goal off", "goals off"),
  ].filter(Boolean);
  const label = parts.join(", ");
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="rounded-full bg-[color-mix(in_oklch,var(--bad)_18%,transparent)] px-1.5 text-[11px] leading-4 font-semibold text-bad tabular-nums"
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
    <div className="shrink-0 border-b border-line px-4 md:px-8 xl:px-10">
      <TabsList
        variant="line"
        aria-label="Usage topics"
        className="flex-wrap justify-start gap-x-6 p-0 group-data-horizontal/tabs:h-auto"
      >
        {(Object.keys(TABS) as UsageTab[]).map((id) => {
          const t = TABS[id];
          return (
            <TabsTrigger
              key={id}
              value={id}
              style={{ "--tab": t.color } as CSSProperties}
              className="h-10 flex-none gap-2 rounded-none px-0 text-[13px] font-medium text-ink-2 transition-none after:bg-[var(--tab)] after:transition-none group-data-horizontal/tabs:after:-bottom-px hover:text-ink data-active:text-ink dark:text-ink-2 dark:hover:text-ink dark:data-active:text-ink [&_svg]:size-auto"
            >
              <span className="text-[var(--tab)]">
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
  ok: { icon: "done", text: "on goal", className: "text-ok" },
  warn: { icon: "warning", text: "watch", className: "text-warn" },
  bad: { icon: "bad", text: "off goal", className: "text-bad" },
};

// A figure's target: its verdict in a shape and a word, never colour alone, and the goal.
// `n`: the count a share is out of, for a target against a measured rate.
export type GoalOf = { value: number | null; target: Target; n?: number };

export function Goal({ value, target, n }: GoalOf) {
  const verdict = value === null ? null : verdictOf(value, target, n);
  if (verdict === null)
    return (
      <span className="text-[11px] text-ink-2">
        {hasGoal(target) ? `goal ${target.text} · no data` : target.text}
      </span>
    );
  const v = VERDICTS[verdict];
  return (
    <span className="flex items-center gap-1.5 text-[11px]">
      <span className={cn("inline-flex", v.className)}>
        <Icon name={v.icon} size={12} />
      </span>
      <span className={v.className}>{v.text}</span>
      <span className="text-ink-2">· goal {target.text}</span>
    </span>
  );
}

// What names a figure, a list or a chart inside a section.
export function Label({ children, className }: { children: ReactNode; className?: string }) {
  return <h3 className={cn("text-[12px] text-ink-2", className)}>{children}</h3>;
}

const COLS = {
  2: "",
  3: "md:grid-cols-3",
  4: "md:grid-cols-4",
  5: "md:grid-cols-3 xl:grid-cols-5",
} as const;

// Figures side by side, split by a rule, between two lines.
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
        "grid grid-cols-2 divide-x divide-[var(--line)] rounded-lg border border-line",
        COLS[cols],
      )}
    >
      {children}
    </section>
  );
}

// The only way the page shows a figure: what it is, the figure, and a line or two that read it.
export function Stat({
  label,
  value,
  sub,
  chart,
  tone,
  title,
  why,
  goal,
}: {
  label: string;
  value: string;
  sub?: ReactNode;
  chart?: ReactNode;
  tone?: "warn" | "bad";
  title?: string;
  // The decision the figure serves.
  why?: string;
  // Its target, with the figure as a share or a count to judge.
  goal?: GoalOf;
}) {
  const verdict = goal && goal.value !== null ? verdictOf(goal.value, goal.target, goal.n) : null;
  const shade = tone ?? (verdict === "ok" || verdict === null ? undefined : verdict);
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-4 py-3" title={title}>
      <div className="flex min-w-0 items-center gap-1.5">
        <Label className="min-w-0">{label}</Label>
        {why && <Why>{why}</Why>}
      </div>
      <span
        className={cn(
          "text-[18px] leading-none font-semibold tracking-[-0.01em] break-words tabular-nums",
          shade === "warn" && "text-warn",
          shade === "bad" && "text-bad",
        )}
      >
        {value}
      </span>
      {goal && <Goal {...goal} />}
      {/* A figure is never cut: in a narrow column it breaks before its unit. A note says
          what the figure means: it wraps rather than lose its end. A row that
          must stay on one line truncates itself, with a title. */}
      {sub && <div className="flex min-w-0 flex-col gap-0.5 text-[12px] text-ink-2">{sub}</div>}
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
  if (rows.length === 0) return <p className="px-4 py-3 text-[12px] text-ink-2">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full text-[12px]">
        <thead>
          <tr className="text-left text-ink-2">
            {cols.map((c) => (
              <th
                key={c.head}
                scope="col"
                className={cn("px-4 py-2 font-normal", c.num && "text-right", c.className)}
              >
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)} className="border-t border-line hover:bg-[var(--hover)]">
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

// A table, or anything list-like, lives in one of these.
export function Box({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0 overflow-hidden rounded-lg border border-line", className)}>
      {children}
    </div>
  );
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
        <h3 className="shrink-0 text-[13px] font-medium">{title}</h3>
        {why && <Why>{why}</Why>}
        <span className="min-w-0 flex-1 truncate text-[12px] text-ink-2" title={hint}>
          {hint}
        </span>
        {table && (
          <button
            type="button"
            className="btn-ghost shrink-0 px-2"
            aria-pressed={asTable}
            onClick={() => setAsTable((t) => !t)}
          >
            {asTable ? "View as chart" : "View as table"}
          </button>
        )}
      </header>
      <Box>
        {asTable && table ? table(limit) : chart(limit)}
        {rows > PANEL_ROWS && (
          <button
            type="button"
            className="btn-ghost w-full rounded-none border-t border-line py-1.5 text-[12px]"
            aria-expanded={all}
            onClick={() => setAll((a) => !a)}
          >
            {all ? "See less" : `See all (${rows})`}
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
        <AlertTitle className="text-[12px]">{title}</AlertTitle>
        <AlertDescription className="text-[12px]">{children}</AlertDescription>
      </div>
      {action && <div className="flex shrink-0 gap-2">{action}</div>}
    </Alert>
  );
}
