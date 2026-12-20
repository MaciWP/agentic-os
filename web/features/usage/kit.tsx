import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { plural, t as tx } from "../../i18n.ts";
import { Icon, type IconName } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { ReportStat } from "../../ui/report-kit.tsx";
import type { UsageTab } from "./queries.ts";
import { hasGoal, type Target, type Verdict, verdictOf } from "./targets.ts";

export {
  Box,
  type Col,
  Label,
  Note,
  PANEL_ROWS,
  Panel,
  Section,
  StatStrip,
  Table,
  Why,
} from "../../ui/report-kit.tsx";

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
    <div className="shrink-0 border-b border-glass-line bg-[var(--glass-subnav)] px-4 md:px-8 xl:px-10">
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
              className="h-10 flex-none gap-2 rounded-none px-0 text-ui font-medium text-ink-2 transition-none after:bg-ink after:transition-none group-data-horizontal/tabs:after:-bottom-px hover:text-ink data-active:text-ink dark:text-ink-2 dark:hover:text-ink dark:data-active:text-ink [&_svg]:size-auto"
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

// Usage's figure cell: ReportStat with optional Goal verdict badge and automatic shade.
export function Stat({
  goal,
  tone,
  ...rest
}: Omit<Parameters<typeof ReportStat>[0], "badge"> & { goal?: GoalOf }) {
  const verdict = goal && goal.value !== null ? verdictOf(goal.value, goal.target, goal.n) : null;
  const shade = tone ?? (verdict === "ok" || verdict === null ? undefined : verdict);
  return <ReportStat {...rest} tone={shade} badge={goal ? <Goal {...goal} /> : undefined} />;
}
