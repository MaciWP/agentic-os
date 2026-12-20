import type { LogPoseView } from "../../../server/features/usage/types.ts";
import { t } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { LOCALE } from "../../locale.ts";
import { pct, share, widthOf } from "./charts.tsx";
import { logPoseGoals, routerFailed } from "./goals.ts";
import { AdvisorFit, Dictation, EffortFit, fitTotal, JudgeNote, LevelSignals } from "./judge.tsx";
import { Goal, Label, Note, Section, Stat, StatStrip, Table } from "./kit.tsx";
import { seconds } from "./poneglyph.tsx";
import { TARGETS, type Target } from "./targets.ts";

// Is Log Pose worth it? The mod replaced the router hook on Claude: one Sonnet call per typed
// prompt picks the skills, the turn's effort and an advisor gauge. Here, the hook's four weeks
// before it against the mod in the period, what it gives and what it costs, the levels it sets,
// whether they fit the work and whether the advisor follows its gauge (judge.tsx). Raw counts:
// what a turn would have cost at another level cannot be measured, so no saving in money is
// made up.

// Under this many classified prompts a share moves by whole points with one prompt.
export const SMALL_SAMPLE = 30;
const LEVELS = ["low", "medium", "high", "xhigh", "max"];
const DIFFICULTIES = ["easy", "normal", "hard"];
const DIFFICULTY_NAMES: Record<string, string> = {
  easy: t("easy"),
  normal: t("normal"),
  hard: t("hard"),
  "": t("continuation"),
};
// One hue, ordered like the levels: the cheaper ones fade into the panel, the dearer ones lean
// to the ink, so a higher level stands out more from the background in light and dark alike.
const LEVEL_SHADE: Record<string, string> = {
  low: "color-mix(in oklab, var(--cat-1) 45%, var(--panel))",
  medium: "var(--cat-1)",
  high: "color-mix(in oklab, var(--cat-1) 60%, var(--ink))",
  xhigh: "color-mix(in oklab, var(--cat-1) 25%, var(--ink))",
  max: "var(--ink)",
};
const shadeOf = (effort: string) => LEVEL_SHADE[effort] ?? "var(--cat-other)";
const levelRank = (e: string) => {
  const i = LEVELS.indexOf(e);
  return i < 0 ? LEVELS.length : i;
};

const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : null);
const USD = new Intl.NumberFormat(LOCALE, {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
  minimumFractionDigits: 4,
});
const usd = (n: number) => USD.format(n);

export type CompareRow = {
  name: string;
  why: string;
  before: number | null;
  after: number | null;
  // null: a change to read, neither good nor bad by itself.
  better: "up" | "down" | null;
  kind: "share" | "ms" | "usd";
  // The mod's target, when the row has one.
  target?: Target;
};

const HIGH = new Set(["high", "xhigh", "max"]);
const highShare = (calls: { effort: string; calls: number }[]) => {
  const said = calls.filter((c) => c.effort !== "");
  const all = said.reduce((n, c) => n + c.calls, 0);
  return ratio(
    said.filter((c) => HIGH.has(c.effort)).reduce((n, c) => n + c.calls, 0),
    all,
  );
};

// The hook's figures in its last four weeks against the mod's in the period, same rules.
export function compareOf(v: LogPoseView): CompareRow[] {
  const b = v.baseline;
  const m = v.mod;
  const r = v.report;
  const c = r.classify;
  return [
    {
      name: t("Latency (median)"),
      why: t("the sooner it arrives, the more turns read it"),
      before: b.latency.p50,
      after: m.latency.p50,
      better: "down",
      kind: "ms",
    },
    {
      name: t("Arrives on time"),
      why: t(
        "the hook, if a tool ran after its note; the mod, by construction: it holds the prompt until it has an answer, and its failures go under “No answer or error”",
      ),
      before: ratio(b.delivered, b.notes),
      after: ratio(r.onTime.delivered, r.onTime.notes),
      better: "up",
      kind: "share",
    },
    {
      name: t("Skill hits"),
      why: t("suggestions that get loaded"),
      before: ratio(b.accepted, b.suggested),
      after: ratio(m.accepted, m.suggested),
      better: "up",
      kind: "share",
    },
    {
      name: t("Missed"),
      why: t("skills loaded without being suggested"),
      before: ratio(b.missed, b.loads),
      after: ratio(m.missed, m.loads),
      better: "down",
      kind: "share",
    },
    {
      name: t("No answer or error"),
      why: t("prompts left without help"),
      before: routerFailed(b),
      after: routerFailed(m),
      better: "down",
      kind: "share",
    },
    {
      name: t("Calls at high or above"),
      why: t("cheaper, but not better by itself"),
      before: highShare(v.efforts.before),
      after: highShare(v.efforts.after),
      better: null,
      kind: "share",
    },
    {
      name: t("Cost per prompt"),
      why: t("what the help costs"),
      before: b.cost.runs > 0 ? b.cost.usd / b.cost.runs : null,
      after: c.runs > 0 ? c.usd / c.runs : null,
      better: "down",
      kind: "usd",
    },
  ];
}

const valueText = (n: number | null, kind: CompareRow["kind"]) =>
  n === null ? "—" : kind === "share" ? pct(n) : kind === "ms" ? seconds(n) : usd(n);

function Delta({ row }: { row: CompareRow }) {
  const { before, after, kind } = row;
  if (before === null || after === null) return <span className="text-ink-2">—</span>;
  const d = after - before;
  const same = kind === "share" ? Math.abs(d) < 0.005 : Math.abs(d) < (kind === "ms" ? 50 : 1e-5);
  if (same) return <span className="text-ink-2">{t("= same")}</span>;
  const good = row.better === null ? null : row.better === "up" ? d > 0 : d < 0;
  const sign = d > 0 ? "+" : "−";
  const size =
    kind === "share"
      ? t("{n} pp", { n: Math.round(Math.abs(d) * 100) })
      : kind === "ms"
        ? seconds(Math.abs(d))
        : usd(Math.abs(d));
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1",
        good === null ? "" : good ? "text-ok" : "text-bad",
      )}
    >
      {good !== null && <Icon name={good ? "done" : "bad"} size={12} />}
      {good !== null && <span className="sr-only">{good ? t("better") : t("worse")}</span>}
      {sign}
      {size}
    </span>
  );
}

const dayText = (iso: string) =>
  new Date(iso).toLocaleDateString(LOCALE, { day: "numeric", month: "short" });

// `undefined` is a server older than this page, which sends no key: the same as no runs.
export function LogPose({ v }: { v: LogPoseView | null | undefined }) {
  return (
    <Section
      id="usage-logpose"
      title="Log Pose"
      hint={t("picks each turn’s effort and the advisor gauge")}
    >
      {v == null ? (
        <p className="max-w-[90ch] text-xs text-ink-2">
          {t("Log Pose has not read any prompt yet: the router still runs on the hook.")}
        </p>
      ) : (
        <LogPoseBody v={v} />
      )}
    </Section>
  );
}

function LogPoseBody({ v }: { v: LogPoseView }) {
  const r = v.report;
  const j = v.judge;
  const rows = compareOf(v);
  const goals = logPoseGoals(v);
  const gauged = r.gauges.reduce((n, g) => n + g.turns, 0);
  const followed = r.gauges.reduce((n, g) => n + g.ok, 0);
  const effort = fitTotal(j.effort.chosen);
  const fixes = j.fixes.ok + j.fixes.wrong;
  const count = (pick: (e: string) => boolean) =>
    r.levels.filter((l) => pick(l.effort)).reduce((n, l) => n + l.count, 0);
  const cheap = count((e) => e === "low" || e === "medium");
  const dear = count((e) => e === "high" || e === "xhigh" || e === "max");
  return (
    <>
      {r.classified < SMALL_SAMPLE && (
        <Note title={t("Small sample")}>
          {t(
            "{count} classified prompts in this period: with fewer than {min}, a single prompt moves the percentages by several points.",
            { count: r.classified, min: SMALL_SAMPLE },
          )}
        </Note>
      )}
      {(r.errors.length > 0 || r.unreadable > 0) && (
        <Note tone="bad" title={t("Could not read the whole Log Pose log")}>
          {r.unreadable > 0 && t("{count} unreadable lines. ", { count: r.unreadable })}
          <span data-i18n="server" className="font-mono">
            {r.errors.join(" · ")}
          </span>
        </Note>
      )}
      <JudgeNote j={j} />
      <StatStrip label={t("Log Pose in this period")} cols={5}>
        <Stat
          label={t("Opus level fixes")}
          value={goals.overrides === null ? "—" : pct(goals.overrides)}
          goal={{ value: goals.overrides, target: TARGETS.overrides }}
          why={t("if it rises, the effort matrix is wrong")}
          sub={
            <span>
              {t("{count} changes with its tool, out of {whole} prompts", {
                count: r.overrides.length,
                whole: r.classified,
              })}
            </span>
          }
        />
        <Stat
          label={t("Effort hit rate")}
          value={effort === 0 ? "—" : pct(share(j.effort.chosen.ok, effort))}
          goal={{ value: goals.effortFit, target: TARGETS.effortFit }}
          why={t("if it drops, review the effort matrix")}
          sub={
            <span>
              {effort === 0
                ? t("no judge verdicts in this period")
                : t("{part} of {whole} turns · falls short in {under} · overshoots in {over}", {
                    part: j.effort.chosen.ok,
                    whole: effort,
                    under: j.effort.chosen.under,
                    over: j.effort.chosen.over,
                  })}
            </span>
          }
        />
        <Stat
          label={t("Gauge followed")}
          value={gauged === 0 ? "—" : pct(share(followed, gauged))}
          goal={{ value: goals.gaugeFollowed, target: TARGETS.gaugeFollowed }}
          why={t("if it drops, change the gauge text")}
          sub={
            <span>
              {t(
                "{part} of {whole} turns with a gauge called the advisor as many times as it asked",
                { part: followed, whole: gauged },
              )}
            </span>
          }
        />
        <Stat
          label={t("Gauge well set")}
          value={fitTotal(j.gauge) === 0 ? "—" : pct(share(j.gauge.ok, fitTotal(j.gauge)))}
          goal={{ value: goals.gaugeFit, target: TARGETS.gaugeFit }}
          why={t("if it drops, review the gauge rule")}
          sub={
            <span>
              {fitTotal(j.gauge) === 0
                ? t("no judge verdicts in this period")
                : t("{part} of {whole} classified turns", {
                    part: j.gauge.ok,
                    whole: fitTotal(j.gauge),
                  })}
            </span>
          }
        />
        <Stat
          label={t("Dictation fixes")}
          value={fixes === 0 ? "—" : pct(share(j.fixes.ok, fixes))}
          goal={{ value: goals.fixesRight, target: TARGETS.fixesRight }}
          why={t("if it drops, review the glossary")}
          sub={
            <span>
              {fixes === 0
                ? t("no judged fixes in this period")
                : t("{part} of {whole} fixes · {missed} words left unfixed", {
                    part: j.fixes.ok,
                    whole: fixes,
                    missed: j.fixes.missed,
                  })}
            </span>
          }
        />
      </StatStrip>
      <div className="flex flex-col gap-3">
        <Label>
          {t(
            "Before and after: the hook from {from} to {to}, the four weeks before Log Pose was turned on, against Log Pose in this period",
            { from: dayText(v.baseline.from), to: dayText(v.baseline.to) },
          )}
        </Label>
        <Table
          label={t("Hook against Log Pose")}
          rows={rows}
          rowKey={(row) => row.name}
          empty={t("No data.")}
          cols={[
            {
              head: t("Metric"),
              cell: (row) => (
                <span className="flex flex-col">
                  <span>{row.name}</span>
                  <span className="text-2xs text-ink-2">{row.why}</span>
                  {row.target && <Goal value={row.after} target={row.target} />}
                </span>
              ),
            },
            { head: t("Hook"), num: true, cell: (row) => valueText(row.before, row.kind) },
            { head: "Log Pose", num: true, cell: (row) => valueText(row.after, row.kind) },
            { head: t("Change"), num: true, cell: (row) => <Delta row={row} /> },
          ]}
        />
        <p className="max-w-[90ch] text-xs text-ink-2">
          {t(
            "Hook: {hook} prompts · Log Pose: {mod}. The mod's cost comes from its tokens at Sonnet's price: the log does not carry it, and the part not read from cache is charged as a write, so it errs high{unpriced}. The hook's comes from the prompts that logged it ({logged} of {hook}). Calls per level are the main session's, with no subagents or advisor.",
            {
              hook: v.baseline.runs.toLocaleString(LOCALE),
              mod: v.mod.runs.toLocaleString(LOCALE),
              unpriced:
                r.classify.unpriced > 0
                  ? t("; {count} calls have no price", { count: r.classify.unpriced })
                  : "",
              logged: v.baseline.cost.runs,
            },
          )}
        </p>
      </div>
      <div className="grid gap-x-12 gap-y-12 lg:grid-cols-2">
        <Balance
          gives={[
            [`${cheap}`, t("prompts at low or medium, the cheap levels")],
            [`${dear}`, t("prompts at high or above, for the hard ones")],
            [
              t("{part} of {whole}", { part: followed, whole: gauged }),
              t("turns that called the advisor as many times as the gauge asked"),
            ],
          ]}
          costs={[
            [
              r.classify.runs > 0 ? usd(r.classify.usd) : "—",
              t("to classify {count} prompts", { count: r.classify.runs }),
            ],
            [String(r.overrides.length), t("level corrections by Opus")],
            [String(r.steer), t("prompts at steer: a warning only, no level change")],
            effort === 0
              ? ["—", t("turns below the right level: a judge pass is missing")]
              : [
                  pct(share(j.effort.chosen.under, effort)),
                  t("turns below the level the judge would set"),
                ],
          ]}
          floor={r.floor}
        />
        <Levels levels={r.levels} />
        <EffortFit j={j} floor={r.floor.level} />
        <LevelSignals r={r} />
        <AdvisorFit r={r} j={j} />
        <Dictation r={r} j={j} />
        {r.overrides.length > 0 && (
          <div className="flex flex-col gap-2">
            <Label>{t("Why Opus corrects the level")}</Label>
            <ul className="flex flex-col gap-1 text-xs">
              {r.overrides.slice(0, 8).map((o, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: overrides repeat and never reorder
                <li key={i} className="flex gap-2">
                  <span data-i18n="server" className="w-14 shrink-0 font-mono">
                    {o.effort}
                  </span>
                  <span data-i18n={o.reason ? "server" : undefined} className="min-w-0 text-ink-2">
                    {o.reason || t("no reason given")}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </>
  );
}

function Balance({
  gives,
  costs,
  floor,
}: {
  gives: [string, string][];
  costs: [string, string][];
  floor: LogPoseView["report"]["floor"];
}) {
  const column = (title: string, rows: [string, string][], tone: string) => (
    <div className="flex min-w-0 flex-col gap-2">
      <h4 className={`text-xs font-semibold ${tone}`}>{title}</h4>
      <dl className="flex flex-col gap-1.5 text-xs">
        {rows.map(([value, what]) => (
          <div key={what} className="flex items-baseline gap-2">
            <dt className="min-w-16 shrink-0 font-mono tabular-nums">{value}</dt>
            <dd className="min-w-0 text-ink-2">{what}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
  return (
    <section aria-label={t("Log Pose balance")} className="flex flex-col gap-2">
      <Label>{t("Balance of the period · what it gives against what it costs")}</Label>
      <div className="grid grid-cols-2 gap-6 border-y border-line py-3">
        {column(t("Gives"), gives, "text-ok")}
        {column(t("Costs"), costs, "text-warn")}
      </div>
      {floor.level && (
        <p className="max-w-[90ch] text-xs text-ink-2">
          {t(
            "Your fixed level ({level}) raised {part} of {whole} prompts: you set it in settings.json, apart from the mod, so it counts as neither a hit nor a miss.",
            { level: floor.level, part: floor.raised, whole: floor.of },
          )}
        </p>
      )}
    </section>
  );
}

// Per difficulty, the levels the prompts ran at, as one stacked bar each.
function Levels({ levels }: { levels: LogPoseView["report"]["levels"] }) {
  const keys = [...new Set(levels.map((l) => l.difficulty))].sort(
    (a, b) => (DIFFICULTIES.indexOf(a) + 1 || 9) - (DIFFICULTIES.indexOf(b) + 1 || 9),
  );
  const efforts = [...new Set(levels.map((l) => l.effort))].sort(
    (a, b) => levelRank(a) - levelRank(b),
  );
  return (
    <section aria-label={t("Levels by difficulty")} className="flex flex-col gap-2">
      <Label>{t("Levels it decides · by how hard the prompt is")}</Label>
      {keys.length === 0 ? (
        <p className="text-xs text-ink-2">{t("No prompts in this period.")}</p>
      ) : (
        <>
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-2xs text-ink-2">
            {efforts.map((e) => (
              <span key={e} className="flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="size-2 rounded-[2px]"
                  style={{ background: shadeOf(e) }}
                />
                <span data-i18n={e ? "server" : undefined} className="font-mono">
                  {e || t("no level")}
                </span>
              </span>
            ))}
          </p>
          <ul className="flex flex-col gap-1.5 text-xs">
            {keys.map((d) => {
              const rows = levels.filter((l) => l.difficulty === d);
              const total = rows.reduce((n, l) => n + l.count, 0);
              return (
                <li key={d} className="flex items-center gap-2">
                  <span className="w-24 shrink-0 truncate">{DIFFICULTY_NAMES[d] ?? d}</span>
                  <span className="flex h-2.5 min-w-0 flex-1 gap-[2px]">
                    {efforts.map((e) => {
                      const n = rows.find((l) => l.effort === e)?.count ?? 0;
                      return n > 0 ? (
                        <span
                          key={e}
                          className="h-full first:rounded-l-[2px] last:rounded-r-[4px]"
                          style={{ width: widthOf(share(n, total)), background: shadeOf(e) }}
                          title={t("{difficulty} · {level}: {part} of {whole}", {
                            difficulty: DIFFICULTY_NAMES[d] ?? d,
                            level: e || t("no level"),
                            part: n,
                            whole: total,
                          })}
                        />
                      ) : null;
                    })}
                  </span>
                  <span className="w-10 shrink-0 text-right font-mono tabular-nums">{total}</span>
                </li>
              );
            })}
          </ul>
          <p className="max-w-[90ch] text-2xs text-ink-2">
            {t(
              "Continuation: prompts that follow the previous task and inherit its level without being classified.",
            )}
          </p>
        </>
      )}
    </section>
  );
}
