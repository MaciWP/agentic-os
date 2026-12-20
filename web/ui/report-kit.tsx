import { type ReactNode, useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { t as tx } from "../i18n.ts";
import { cn } from "../lib/utils.ts";
import { InfoTip, SkeletonRows } from "../ui.tsx";

// Shared report primitives used by Usage, Health and Observe: a section heading, a smoked
// obsidian stat strip, tabular KPI cells, bordered boxes, collapsible chart/table panels,
// notes and slow-load indicators.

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

export function Label({ children, className }: { children: ReactNode; className?: string }) {
  return <h3 className={cn("text-xs text-ink-2", className)}>{children}</h3>;
}

const COLS = {
  2: "",
  3: "md:grid-cols-3",
  4: "md:grid-cols-4",
  5: "md:grid-cols-3 xl:grid-cols-5",
} as const;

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

export function ReportStat({
  label,
  value,
  sub,
  chart,
  badge,
  progress,
  tone,
  title,
  why,
}: {
  label: string;
  value: string;
  sub?: ReactNode;
  chart?: ReactNode;
  badge?: ReactNode;
  progress?: number;
  tone?: "ok" | "warn" | "bad";
  title?: string;
  why?: string;
}) {
  const barTone =
    tone === "bad"
      ? "bg-bad"
      : tone === "warn"
        ? "bg-warn"
        : tone === "ok"
          ? "bg-ok"
          : "bg-[var(--block,var(--accent))]";
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-4 py-3.5" title={title}>
      <div className="flex min-w-0 items-center gap-1.5">
        <Label className="min-w-0 text-caps font-semibold uppercase tracking-[0.07em]">
          {label}
        </Label>
        {why && <Why>{why}</Why>}
      </div>
      <span
        className={cn(
          "text-[1.375rem] leading-tight font-medium tracking-[-0.015em] break-words tabular-nums",
          tone === "ok" && "text-ok",
          tone === "warn" && "text-warn",
          tone === "bad" && "text-bad",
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
      {badge}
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
          <tr className="border-b border-white/[0.07] bg-white/[0.02] text-left text-caps uppercase tracking-[0.07em] text-ink-2">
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

export function Box({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("surface-card min-w-0 overflow-hidden", className)}>{children}</div>;
}

export const PANEL_ROWS = 8;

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
            className="btn-ghost w-full rounded-none border-t border-glass-line py-1.5 text-xs"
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

const SLOW_MS = 3000;

export function Loading({
  count,
  source,
  after = SLOW_MS,
}: {
  count: number;
  source: string;
  after?: number;
}) {
  const [slow, setSlow] = useState(after <= 0);
  useEffect(() => {
    if (after <= 0) return;
    const id = setTimeout(() => setSlow(true), after);
    return () => clearTimeout(id);
  }, [after]);
  return (
    <div>
      <p aria-live="polite" className={slow ? "px-2 pt-2 text-xs text-ink-2" : undefined}>
        {slow ? tx("Still reading {source}…", { source }) : ""}
      </p>
      <SkeletonRows count={count} />
    </div>
  );
}
