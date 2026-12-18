import { plural, t } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { PCT0, pct, share } from "./charts.tsx";
import { healthGoals, healthOf, unreadOf } from "./goals.ts";
import { Stat, StatStrip } from "./kit.tsx";
import type { UsageReport } from "./queries.ts";
import { TARGETS } from "./targets.ts";

// Whether Poneglyph works as a configuration layer, read from what the harnesses did: is any
// part of it broken, and do its skills get used.

const NUM = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
export const seconds = (ms: number) =>
  ms < 60_000 ? `${NUM.format(ms / 1000)} s` : `${NUM.format(ms / 60_000)} min`;

const perSession = (n: number, sessions: number) => (sessions > 0 ? NUM.format(n / sessions) : "—");

// The hooks card's figure: no hook ran is no data, not a clean run.
export const hooksValue = (hooks: { runs: number; failures: number }) =>
  hooks.runs === 0
    ? t("No data")
    : hooks.failures === 0
      ? t("No failures")
      : plural(
          hooks.failures,
          { one: "{count} failure", other: "{count} failures" },
          { count: hooks.failures.toLocaleString(LOCALE) },
        );

// What is broken: hooks that fail, a router that does not answer, models with no price and
// files the page could not read. Each one makes a figure above less true.
export function HealthStats({ r }: { r: UsageReport }) {
  const h = healthOf(r);
  const { hooks } = h;
  const router = r.router;
  const o = router?.outcomes;
  const failed = o ? o.error + o["bad-output"] + o.timeout : 0;
  const g = healthGoals(r);
  const pose = r.logPose?.report;
  const unpriced =
    r.unpriced.length === 0
      ? t("every model has a price in the configuration")
      : r.unpriced.join(", ");
  const unread = unreadOf(r);
  return (
    <StatStrip label={t("Health in this period")} cols={5}>
      <Stat
        label={t("Hooks")}
        value={hooksValue(hooks)}
        goal={{ value: g.hookFailures, target: TARGETS.hookFailures }}
        why={t("which hook to fix")}
        sub={
          <>
            <span>
              {t("{runs} runs · {blocks} blocks ({share})", {
                runs: hooks.runs.toLocaleString(LOCALE),
                blocks: hooks.blocks,
                share: pct(share(hooks.blocks, hooks.runs)),
              })}
            </span>
            <span>
              {t("{total} in total · {perSession} per session", {
                total: seconds(hooks.ms),
                perSession: h.sessions > 0 ? seconds(hooks.ms / h.sessions) : "—",
              })}
            </span>
            {hooks.worst.length > 0 && (
              <span
                data-i18n="server"
                className="truncate font-mono text-bad"
                title={hooks.worst.join(", ")}
              >
                {hooks.worst.join(", ")}
              </span>
            )}
          </>
        }
      />
      <Stat
        label={t("Router answers")}
        value={!router || router.runs === 0 ? "—" : pct(share(failed, router.runs))}
        goal={{ value: g.failed, target: TARGETS.failed }}
        why={t("if it rises, go back to the hook or review the classifying model")}
        sub={
          o && router ? (
            <>
              <span>
                {t("no answer or error · {late} late · {errors} errors of {runs}", {
                  late: o.timeout,
                  errors: o.error + o["bad-output"],
                  runs: router.runs.toLocaleString(LOCALE),
                })}
              </span>
              <span>
                {t("median {p50} · p90 {p90}", {
                  p50: router.latency.p50 === null ? "—" : seconds(router.latency.p50),
                  p90: router.latency.p90 === null ? "—" : seconds(router.latency.p90),
                })}
              </span>
            </>
          ) : (
            <span>{t("no router data in this period")}</span>
          )
        }
      />
      <Stat
        label={t("Cache breaks")}
        value={pose ? String(pose.cacheBreaks) : "—"}
        goal={{ value: g.cacheBreaks, target: TARGETS.cacheBreaks }}
        why={t("two in a row switch Log Pose to notify only (steer)")}
        sub={
          <span>
            {pose
              ? t("in {changes} level changes · {steer} prompts in steer", {
                  changes: pose.levelChanges,
                  steer: pose.steer,
                })
              : t("no Log Pose in this period")}
          </span>
        }
      />
      <Stat
        label={t("No price")}
        value={r.unpriced.length === 0 ? t("None") : String(r.unpriced.length)}
        tone={r.unpriced.length > 0 ? "warn" : undefined}
        why={t("a model with no price leaves its spend out of the cost")}
        sub={
          <span
            data-i18n={r.unpriced.length > 0 ? "server" : undefined}
            className="truncate font-mono"
            title={unpriced}
          >
            {unpriced}
          </span>
        }
      />
      <Stat
        label={t("Unreadable")}
        value={unread === 0 ? t("None") : String(unread)}
        tone={unread > 0 ? "warn" : undefined}
        why={t("what is not read is missing from every figure")}
        sub={
          <span>
            {t("{transcripts} transcripts · {router} router lines · {pose} from Log Pose", {
              transcripts: r.ingest.errors.length,
              router: router?.unreadable ?? 0,
              pose: r.logPose?.report.unreadable ?? 0,
            })}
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
    <StatStrip label={t("Skill reach")} cols={2}>
      <Stat
        label={t("Skill reach")}
        value={PCT0.format(skills.share)}
        why={t("if it drops, the skills do not cover the daily work")}
        sub={<span>{t("of usage, with a skill active")}</span>}
      />
      <Stat
        label={t("Loads")}
        value={perSession(skills.loads, h.sessions)}
        why={t("few distinct ones point to skills nobody loads: check the Inventory to see which")}
        sub={
          <span>
            {t("per session · {loads} loads · {distinct} distinct", {
              loads: skills.loads,
              distinct: skills.distinct,
            })}
          </span>
        }
      />
    </StatStrip>
  );
}
