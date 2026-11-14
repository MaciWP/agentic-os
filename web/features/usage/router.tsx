import type { RouterReport, RouterWeek } from "../../../server/features/usage/router.ts";
import type { LogPoseView } from "../../../server/features/usage/types.ts";
import { PHASE_SKILLS } from "../../../shared/usage-weeks.ts";
import { plural } from "../../format.ts";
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
      title="Skill router"
      hint="reads each prompt, suggests skills, fixes the dictation"
    >
      {r === null || (r.runs === 0 && r.errors.length === 0) ? (
        <p className="max-w-[90ch] text-[12px] text-ink-2">
          The router has not read any prompt in this period.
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
      Judged on Log Pose's own: {counts[0]} of {counts[1]}
    </span>
  );
}

function RouterBody({ r, pose }: { r: RouterReport; pose: LogPoseView | null }) {
  const weeks = trendOf(r);
  const g = routerGoals(r);
  const j = routerVerdicts(pose);
  return (
    <>
      <StatStrip label="The router in this period" cols={3}>
        <Stat
          label="Hit rate"
          value={of(r.accepted, r.suggested)}
          goal={j.accepted}
          why="if it drops, review the rubric or the skill catalog"
          sub={
            <>
              <span>
                {r.accepted} of {r.suggested} suggestions were loaded before the next prompt
              </span>
              {r.early > 0 && <span>{r.early} the model had already loaded on its own</span>}
              <JudgedOn counts={j.accepted.counts} of={[r.accepted, r.suggested]} />
            </>
          }
        />
        <Stat
          label="Missed skills"
          value={of(r.missed, r.loads)}
          goal={j.missed}
          why="which skills to add to the catalog or to its memory"
          sub={
            <>
              <span>
                {r.missed} of {r.loads} skills loaded in a turn it read, without suggesting them
              </span>
              <span>
                Leaves out {[...PHASE_SKILLS].join(" and ")}: Log Pose asks for them before a tool
                call, so no router suggests them
              </span>
              <JudgedOn counts={j.missed.counts} of={[r.missed, r.loads]} />
            </>
          }
        />
        <Stat
          label="Notes on time"
          value={of(r.delivered, r.notes)}
          goal={{ value: g.delivered, target: TARGETS.delivered }}
          why="a note that arrives late is read by no one"
          sub={
            <span>
              {r.delivered} of {r.notes} notes arrived while the turn was live: the hook's, with a
              tool call after them; Log Pose's, by answering before the turn starts
            </span>
          }
        />
      </StatStrip>
      <div className="grid gap-x-12 gap-y-12 lg:grid-cols-2">
        <Panel
          title="Suggested → loaded"
          hint="suggestions and whether the session loaded them"
          why="which skill to rewrite or remove from the router catalog"
          rows={r.bySkill.length}
          chart={(n) => <SkillRatio rows={r.bySkill.slice(0, n)} />}
          table={(n) => (
            <Table
              label="Suggested → loaded"
              rows={r.bySkill.slice(0, n)}
              rowKey={(s) => s.name}
              empty="No suggestions in this period."
              cols={[
                { head: "Skill", cell: (s) => <span className="font-mono">{s.name}</span> },
                { head: "Suggested", num: true, cell: (s) => s.suggested },
                { head: "Loaded", num: true, cell: (s) => s.accepted },
                { head: "Hit rate", num: true, cell: (s) => of(s.accepted, s.suggested) },
              ]}
            />
          )}
        />
        <Panel
          title="Missed"
          hint="loaded by the session, never suggested"
          why="which skill to add to the router catalog or to its memory"
          rows={r.missedTop.length}
          chart={(n) => (
            <BarList
              label="Missed"
              empty="None: every loaded skill was suggested."
              bars={r.missedTop.slice(0, n).map((m) => ({
                key: m.name,
                label: <span className="font-mono">{m.name}</span>,
                text: m.name,
                value: m.count,
                valueText: String(m.count),
              }))}
            />
          )}
        />
        <Panel
          title="Week by week"
          hint="hit rate and notes on time, Monday to Sunday"
          why="see whether a router or Log Pose change improved or worsened the figures"
          rows={weeks.length}
          chart={() => <Trend weeks={weeks} />}
          table={() => (
            <Table
              label="Week by week"
              rows={weeks}
              rowKey={(w) => w.week}
              empty="No weeks with the router."
              cols={[
                { head: "Week", cell: (w) => weekText(w.week) },
                { head: "Prompts", num: true, cell: (w) => w.runs },
                { head: "With Log Pose", num: true, cell: (w) => w.mod },
                { head: "Hit rate", num: true, cell: (w) => of(w.accepted, w.suggested) },
                { head: "On time", num: true, cell: (w) => of(w.delivered, w.notes) },
              ]}
            />
          )}
        />
      </div>
      <p className="max-w-[90ch] text-[12px] text-ink-2">
        A suggestion counts if the session loads it within the next 30 minutes, before the next
        prompt.{" "}
        {r.agentRuns > 0 &&
          `${plural(r.agentRuns, "time", "times")} the model launched it as a subagent: that spend goes under Subagents. `}
        {r.unjoined > 0 &&
          `${r.unjoined} prompts with no identifiable session, left out of the hit rate. `}
        If the router fails or is slow, see Tooling.
      </p>
    </>
  );
}

// Each skill's bar as long as its suggestions, filled by the share that was loaded.
function SkillRatio({ rows }: { rows: RouterReport["bySkill"] }) {
  if (rows.length === 0)
    return <p className="px-4 py-3 text-[12px] text-ink-2">No suggestions in this period.</p>;
  const max = Math.max(...rows.map((s) => s.suggested));
  return (
    <ul aria-label="Suggested → loaded" className="flex flex-col py-1 text-[12px]">
      {rows.map((s) => (
        <li key={s.name} className="flex items-center gap-2 px-4 py-1">
          <span className="w-[38%] min-w-0 shrink-0 truncate font-mono" title={s.name}>
            {s.name}
          </span>
          <span className="flex h-2 min-w-0 flex-1">
            <span
              className="flex h-full overflow-hidden rounded-r-[4px] bg-[var(--hover)]"
              style={{ width: widthOf(share(s.suggested, max)) }}
              title={`${s.accepted} of ${s.suggested} loaded`}
            >
              <span
                className="h-full bg-[var(--cat-1)]"
                style={{ width: widthOf(share(s.accepted, s.suggested)) }}
              />
            </span>
          </span>
          <span className="min-w-24 shrink-0 text-right font-mono whitespace-nowrap tabular-nums">
            {s.accepted} of {s.suggested} · {of(s.accepted, s.suggested)}
          </span>
        </li>
      ))}
    </ul>
  );
}

const SERIES = [
  {
    key: "hits",
    name: "Hit rate",
    color: "var(--cat-1)",
    of: (w: RouterWeek) => [w.accepted, w.suggested] as const,
  },
  {
    key: "onTime",
    name: "On time",
    color: "var(--cat-2)",
    of: (w: RouterWeek) => [w.delivered, w.notes] as const,
  },
] as const;

// Two shares a week on one axis from 0 to 100 %, and under each week which engine read its
// prompts: the hook or Log Pose.
function Trend({ weeks }: { weeks: RouterWeek[] }) {
  if (weeks.length === 0)
    return <p className="px-4 py-3 text-[12px] text-ink-2">No weeks with the router.</p>;
  return (
    <div className="flex flex-col gap-2 px-4 py-3 text-[11px] text-ink-2">
      <p className="flex gap-4">
        {SERIES.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-[2px]" style={{ background: s.color }} />
            {s.name}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-1 w-3 rounded-[1px] bg-[var(--cat-3)]" />
          With Log Pose
        </span>
      </p>
      <ol aria-label="Week by week" className="flex h-[120px] items-end gap-3 border-b border-line">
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
                  title={`${weekText(w.week)} · ${s.name}: ${of(part, whole)} (${part} of ${whole})`}
                />
              );
            })}
          </li>
        ))}
      </ol>
      <ol aria-label="Engine of each week" className="flex gap-3">
        {weeks.map((w) => (
          <li
            key={w.week}
            className="h-1 min-w-0 flex-1 overflow-hidden rounded-[1px] bg-line"
            title={`${weekText(w.week)} · ${w.mod ?? 0} of ${w.runs} prompts with Log Pose`}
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
