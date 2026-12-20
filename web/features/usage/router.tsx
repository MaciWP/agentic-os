import type { RouterReport, RouterWeek } from "../../../server/features/usage/router.ts";
import type { LogPoseView } from "../../../server/features/usage/types.ts";
import { PHASE_SKILLS } from "../../../shared/usage-weeks.ts";
import { plural, t } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { BarList, pct, share, widthOf } from "./charts.tsx";
import { routerGoals, routerVerdicts } from "./goals.ts";
import { Panel, Section, Stat, StatStrip, Table } from "./kit.tsx";
import { TARGETS } from "./targets.ts";

// Does Poneglyph's prompt router work: do its suggestions get loaded, does it miss what the
// session needed, does its note arrive while the turn still reads it, and does it answer. Read
// from its logs (the hook's and Log Pose's) and the sessions' skill loads and tool calls.

const of = (part: number, whole: number) => (whole > 0 ? pct(share(part, whole)) : "—");
const weekText = (day: string) =>
  new Date(`${day}T00:00:00`).toLocaleDateString(LOCALE, { day: "numeric", month: "short" });

// Weeks from the first one the router ran, up to the period's.
export const trendOf = (r: RouterReport) => {
  const first = r.trend.findIndex((w) => w.runs > 0);
  return first < 0 ? [] : r.trend.slice(first);
};

// `pose`: Log Pose in the period, whose own hits and misses are judged against the hook's.
export function Router({ r, pose }: { r: RouterReport | null; pose: LogPoseView | null }) {
  return (
    <Section
      id="usage-router"
      title={t("Skill router")}
      hint={t("reads each prompt, suggests skills, fixes the dictation")}
    >
      {r === null || (r.runs === 0 && r.errors.length === 0) ? (
        <p className="max-w-[90ch] text-xs text-ink-2">
          {t("The router has not read any prompt in this period.")}
        </p>
      ) : (
        <RouterBody r={r} pose={pose} />
      )}
    </Section>
  );
}

// The judged counts, said apart when the period also holds hook runs.
function JudgedOn({
  counts,
  of: all,
}: {
  counts: readonly [number, number] | null;
  of: [number, number];
}) {
  if (!counts || (counts[0] === all[0] && counts[1] === all[1])) return null;
  return (
    <span>
      {t("Judged on Log Pose's own: {part} of {whole}", { part: counts[0], whole: counts[1] })}
    </span>
  );
}

function RouterBody({ r, pose }: { r: RouterReport; pose: LogPoseView | null }) {
  const weeks = trendOf(r);
  const g = routerGoals(r);
  const j = routerVerdicts(pose);
  return (
    <>
      <StatStrip label={t("The router in this period")} cols={3}>
        <Stat
          label={t("Hit rate")}
          value={of(r.accepted, r.suggested)}
          goal={j.accepted}
          why={t("if it drops, review the rubric or the skill catalog")}
          sub={
            <>
              <span>
                {t("{part} of {whole} suggestions were loaded before the next prompt", {
                  part: r.accepted,
                  whole: r.suggested,
                })}
              </span>
              {r.early > 0 && (
                <span>
                  {t("{count} the model had already loaded on its own", { count: r.early })}
                </span>
              )}
              <JudgedOn counts={j.accepted.counts} of={[r.accepted, r.suggested]} />
            </>
          }
        />
        <Stat
          label={t("Missed skills")}
          value={of(r.missed, r.loads)}
          goal={j.missed}
          why={t("which skills to add to the catalog or to its memory")}
          sub={
            <>
              <span>
                {t("{part} of {whole} skills loaded in a turn it read, without suggesting them", {
                  part: r.missed,
                  whole: r.loads,
                })}
              </span>
              <span>
                {t(
                  "Leaves out {skills}: Log Pose asks for them before a tool call, so no router suggests them",
                  { skills: [...PHASE_SKILLS].join(t(" and ")) },
                )}
              </span>
              <JudgedOn counts={j.missed.counts} of={[r.missed, r.loads]} />
            </>
          }
        />
        <Stat
          label={t("Notes on time")}
          value={of(r.delivered, r.notes)}
          goal={{ value: g.delivered, target: TARGETS.delivered }}
          why={t("a note that arrives late is read by no one")}
          sub={
            <span>
              {t(
                "{part} of {whole} notes arrived while the turn was live: the hook's, with a tool call after them; Log Pose's, by answering before the turn starts",
                { part: r.delivered, whole: r.notes },
              )}
            </span>
          }
        />
      </StatStrip>
      <div className="grid gap-x-12 gap-y-12 lg:grid-cols-2">
        <Panel
          title={t("Suggested → loaded")}
          hint={t("suggestions and whether the session loaded them")}
          why={t("which skill to rewrite or remove from the router catalog")}
          rows={r.bySkill.length}
          chart={(n) => <SkillRatio rows={r.bySkill.slice(0, n)} />}
          table={(n) => (
            <Table
              label={t("Suggested → loaded")}
              rows={r.bySkill.slice(0, n)}
              rowKey={(s) => s.name}
              empty={t("No suggestions in this period.")}
              cols={[
                {
                  head: t("Skill"),
                  cell: (s) => (
                    <span data-i18n="server" className="font-mono">
                      {s.name}
                    </span>
                  ),
                },
                { head: t("Suggested"), num: true, cell: (s) => s.suggested },
                { head: t("Loaded"), num: true, cell: (s) => s.accepted },
                { head: t("Hit rate"), num: true, cell: (s) => of(s.accepted, s.suggested) },
              ]}
            />
          )}
        />
        <Panel
          title={t("Missed")}
          hint={t("loaded by the session, never suggested")}
          why={t("which skill to add to the router catalog or to its memory")}
          rows={r.missedTop.length}
          chart={(n) => (
            <BarList
              label={t("Missed")}
              empty={t("None: every loaded skill was suggested.")}
              bars={r.missedTop.slice(0, n).map((m) => ({
                key: m.name,
                label: (
                  <span data-i18n="server" className="font-mono">
                    {m.name}
                  </span>
                ),
                text: m.name,
                value: m.count,
                valueText: String(m.count),
                data: true,
              }))}
            />
          )}
        />
        <Panel
          title={t("Week by week")}
          hint={t("hit rate and notes on time, Monday to Sunday")}
          why={t("see whether a router or Log Pose change improved or worsened the figures")}
          rows={weeks.length}
          chart={() => <Trend weeks={weeks} />}
          table={() => (
            <Table
              label={t("Week by week")}
              rows={weeks}
              rowKey={(w) => w.week}
              empty={t("No weeks with the router.")}
              cols={[
                { head: t("Week"), cell: (w) => weekText(w.week) },
                { head: t("Prompts"), num: true, cell: (w) => w.runs },
                { head: t("With Log Pose"), num: true, cell: (w) => w.mod },
                { head: t("Hit rate"), num: true, cell: (w) => of(w.accepted, w.suggested) },
                { head: t("On time"), num: true, cell: (w) => of(w.delivered, w.notes) },
              ]}
            />
          )}
        />
      </div>
      <p className="max-w-[90ch] text-xs text-ink-2">
        {t(
          "A suggestion counts if the session loads it within the next 30 minutes, before the next prompt.",
        )}{" "}
        {r.agentRuns > 0 &&
          plural(
            r.agentRuns,
            {
              one: "{count} time the model launched it as a subagent: that spend goes under Subagents. ",
              other:
                "{count} times the model launched it as a subagent: that spend goes under Subagents. ",
            },
            { count: r.agentRuns.toLocaleString(LOCALE) },
          )}
        {r.unjoined > 0 &&
          t("{count} prompts with no identifiable session, left out of the hit rate. ", {
            count: r.unjoined,
          })}
        {t("If the router fails or is slow, see Tooling.")}
      </p>
    </>
  );
}

// Each skill's bar as long as its suggestions, filled by the share that was loaded.
function SkillRatio({ rows }: { rows: RouterReport["bySkill"] }) {
  if (rows.length === 0)
    return <p className="px-4 py-3 text-xs text-ink-2">{t("No suggestions in this period.")}</p>;
  const max = Math.max(...rows.map((s) => s.suggested));
  return (
    <ul aria-label={t("Suggested → loaded")} className="flex flex-col py-1 text-xs">
      {rows.map((s) => (
        <li key={s.name} className="flex items-center gap-2 px-4 py-1">
          <span
            data-i18n="server"
            className="w-[38%] min-w-0 shrink-0 truncate font-mono"
            title={s.name}
          >
            {s.name}
          </span>
          <span className="flex h-2 min-w-0 flex-1">
            <span
              className="flex h-full overflow-hidden rounded-r-[4px] bg-[var(--hover)]"
              style={{ width: widthOf(share(s.suggested, max)) }}
              title={t("{part} of {whole} loaded", { part: s.accepted, whole: s.suggested })}
            >
              <span
                className="h-full bg-[var(--cat-1)]"
                style={{ width: widthOf(share(s.accepted, s.suggested)) }}
              />
            </span>
          </span>
          <span className="min-w-24 shrink-0 text-right font-mono whitespace-nowrap tabular-nums">
            {t("{part} of {whole} · {share}", {
              part: s.accepted,
              whole: s.suggested,
              share: of(s.accepted, s.suggested),
            })}
          </span>
        </li>
      ))}
    </ul>
  );
}

const SERIES = [
  {
    key: "hits",
    name: t("Hit rate"),
    color: "var(--cat-1)",
    of: (w: RouterWeek) => [w.accepted, w.suggested] as const,
  },
  {
    key: "onTime",
    name: t("On time"),
    color: "var(--cat-2)",
    of: (w: RouterWeek) => [w.delivered, w.notes] as const,
  },
] as const;

// Two shares a week on one axis from 0 to 100 %, and under each week which engine read its
// prompts: the hook or Log Pose.
function Trend({ weeks }: { weeks: RouterWeek[] }) {
  if (weeks.length === 0)
    return <p className="px-4 py-3 text-xs text-ink-2">{t("No weeks with the router.")}</p>;
  return (
    <div className="flex flex-col gap-2 px-4 py-3 text-2xs text-ink-2">
      <p className="flex gap-4">
        {SERIES.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-[2px]" style={{ background: s.color }} />
            {s.name}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-1 w-3 rounded-[1px] bg-[var(--cat-3)]" />
          {t("With Log Pose")}
        </span>
      </p>
      <ol
        aria-label={t("Week by week")}
        className="flex h-[120px] items-end gap-3 border-b border-line"
      >
        {weeks.map((w) => (
          <li
            key={w.week}
            className="flex h-full min-w-0 flex-1 items-end justify-center gap-[2px]"
          >
            {SERIES.map((s) => {
              const [part, whole] = s.of(w);
              return (
                <span
                  key={s.key}
                  className="w-3 rounded-t-[4px]"
                  style={{ height: widthOf(share(part, whole)), background: s.color }}
                  title={t("{week} · {series}: {share} ({part} of {whole})", {
                    week: weekText(w.week),
                    series: s.name,
                    share: of(part, whole),
                    part,
                    whole,
                  })}
                />
              );
            })}
          </li>
        ))}
      </ol>
      <ol aria-label={t("Engine of each week")} className="flex gap-3">
        {weeks.map((w) => (
          <li
            key={w.week}
            className="h-1 min-w-0 flex-1 overflow-hidden rounded-[1px] bg-line"
            title={t("{week} · {part} of {whole} prompts with Log Pose", {
              week: weekText(w.week),
              part: w.mod ?? 0,
              whole: w.runs,
            })}
          >
            <span
              className="block h-full bg-[var(--cat-3)]"
              style={{ width: widthOf(share(w.mod ?? 0, w.runs)) }}
            />
          </li>
        ))}
      </ol>
      <p className="flex gap-3">
        {weeks.map((w) => (
          <span key={w.week} className="min-w-0 flex-1 truncate text-center">
            {weekText(w.week)}
          </span>
        ))}
      </p>
    </div>
  );
}
