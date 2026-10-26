import { plural } from "../../format.ts";
import { LOCALE } from "../../locale.ts";
import { PCT0, pct, share } from "./charts.tsx";
import { Stat, StatStrip } from "./kit.tsx";
import { ALL, amountOf, unitOf } from "./ledger.ts";
import type { UsageReport } from "./queries.ts";
import { TARGETS } from "./targets.ts";

// Whether Poneglyph works as a configuration layer, read from what the harnesses did: is any
// part of it broken, and do its skills get used.

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const NUM = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
export const seconds = (ms: number) =>
  ms < 60_000 ? `${NUM.format(ms / 1000)} s` : `${NUM.format(ms / 60_000)} min`;

export type Health = {
  sessions: number;
  hooks: { runs: number; blocks: number; failures: number; ms: number; worst: string[] };
  skills: { share: number; loads: number; distinct: number };
};

export function healthOf(r: UsageReport): Health {
  const unit = unitOf(r);
  const amount = amountOf(r.total, unit);
  const hooks = r.events.hooks;
  return {
    sessions: r.tickets[ALL]?.sessionCount ?? 0,
    hooks: {
      runs: sum(hooks.map((h) => h.ok + h.block + h.error + h.timeout)),
      blocks: sum(hooks.map((h) => h.block)),
      failures: sum(hooks.map((h) => h.error + h.timeout)),
      ms: sum(hooks.map((h) => h.totalMs)),
      worst: hooks.filter((h) => h.error + h.timeout > 0).map((h) => h.name),
    },
    skills: {
      share: share(sum(r.bySkill.map((l) => amountOf(l, unit))), amount),
      loads: sum(r.events.skills.map((s) => s.count)),
      distinct: new Set(r.events.skills.map((s) => s.name)).size,
    },
  };
}

const perSession = (n: number, sessions: number) => (sessions > 0 ? NUM.format(n / sessions) : "—");

// The hooks card's figure: no hook ran is no data, not a clean run.
export const hooksValue = (hooks: { runs: number; failures: number }) =>
  hooks.runs === 0
    ? "No data"
    : hooks.failures === 0
      ? "No failures"
      : plural(hooks.failures, "failure", "failures");

// Files of the period the page could not read: transcripts, router lines and Log Pose rows.
const unreadOf = (r: UsageReport) =>
  r.ingest.errors.length + (r.router?.unreadable ?? 0) + (r.logPose?.report?.unreadable ?? 0);

// What is plainly broken, for the mark on the Health tab: failed hook runs and unread files.
export const healthFaults = (r: UsageReport) => healthOf(r).hooks.failures + unreadOf(r);

// What is broken: hooks that fail, a router that does not answer, models with no price and
// files the page could not read. Each one makes a figure above less true.
export function HealthStats({ r }: { r: UsageReport }) {
  const h = healthOf(r);
  const { hooks } = h;
  const router = r.router;
  const o = router?.outcomes;
  const failed = o ? o.error + o["bad-output"] + o.timeout : 0;
  const pose = r.logPose?.report;
  const unpriced =
    r.unpriced.length === 0
      ? "every model has a price in the configuration"
      : r.unpriced.join(", ");
  const unread = unreadOf(r);
  return (
    <StatStrip label="Health in this period" cols={5}>
      <Stat
        label="Hooks · does any fail or slow things down?"
        value={hooksValue(hooks)}
        goal={{ value: hooks.runs === 0 ? null : hooks.failures, target: TARGETS.hookFailures }}
        why="which hook to fix"
        sub={
          <>
            <span>
              {hooks.runs.toLocaleString(LOCALE)} runs · {hooks.blocks} blocks (
              {pct(share(hooks.blocks, hooks.runs))})
            </span>
            <span>
              {seconds(hooks.ms)} in total · {h.sessions > 0 ? seconds(hooks.ms / h.sessions) : "—"}{" "}
              per session
            </span>
            {hooks.worst.length > 0 && (
              <span className="truncate font-mono text-bad" title={hooks.worst.join(", ")}>
                {hooks.worst.join(", ")}
              </span>
            )}
          </>
        }
      />
      <Stat
        label="Router · does it answer in time?"
        value={!router || router.runs === 0 ? "—" : pct(share(failed, router.runs))}
        goal={{
          value: router && router.runs > 0 ? failed / router.runs : null,
          target: TARGETS.failed,
        }}
        why="if it rises, go back to the hook or review the classifying model"
        sub={
          o && router ? (
            <>
              <span>
                no answer or error · {o.timeout} late · {o.error + o["bad-output"]} errors of{" "}
                {router.runs.toLocaleString(LOCALE)}
              </span>
              <span>
                median {router.latency.p50 === null ? "—" : seconds(router.latency.p50)} · p90{" "}
                {router.latency.p90 === null ? "—" : seconds(router.latency.p90)}
              </span>
            </>
          ) : (
            <span>no router data in this period</span>
          )
        }
      />
      <Stat
        label="Cache breaks · does changing level break it?"
        value={pose ? String(pose.cacheBreaks) : "—"}
        goal={{ value: pose ? pose.cacheBreaks : null, target: TARGETS.cacheBreaks }}
        why="two in a row switch Log Pose to notify only (steer)"
        sub={
          <span>
            {pose
              ? `in ${pose.levelChanges} level changes · ${pose.steer} prompts in steer`
              : "no Log Pose in this period"}
          </span>
        }
      />
      <Stat
        label="No price · what is missing from the cost?"
        value={r.unpriced.length === 0 ? "None" : String(r.unpriced.length)}
        tone={r.unpriced.length > 0 ? "warn" : undefined}
        why="a model with no price leaves its spend out of the € figures"
        sub={
          <span className="truncate font-mono" title={unpriced}>
            {unpriced}
          </span>
        }
      />
      <Stat
        label="Unreadable · is anything lost in reading?"
        value={unread === 0 ? "None" : String(unread)}
        tone={unread > 0 ? "warn" : undefined}
        why="what is not read is missing from every figure"
        sub={
          <span>
            {r.ingest.errors.length} transcripts · {router?.unreadable ?? 0} router lines ·{" "}
            {r.logPose?.report.unreadable ?? 0} from Log Pose
          </span>
        }
      />
    </StatStrip>
  );
}

// How much of the work runs with a skill loaded: the reach of the skill catalog.
export function SkillReach({ r }: { r: UsageReport }) {
  const h = healthOf(r);
  const { skills } = h;
  return (
    <StatStrip label="Skill reach" cols={2}>
      <Stat
        label="Skill reach · what share of spend runs with a skill?"
        value={PCT0.format(skills.share)}
        why="if it drops, the skills do not cover the daily work"
        sub={<span>of usage, with a skill active</span>}
      />
      <Stat
        label="Loads · how many skills are used?"
        value={perSession(skills.loads, h.sessions)}
        why="few distinct ones point to skills nobody loads: check the Inventory to see which"
        sub={
          <span>
            per session · {skills.loads} loads · {skills.distinct} distinct
          </span>
        }
      />
    </StatStrip>
  );
}
