import { useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import type { UnusedRow } from "../../../shared/observe/controls.ts";
import type { PainReading, PainVerdict } from "../../../shared/observe/pain.ts";
import type { QuotaView } from "../../../shared/observe/quota.ts";
import { t } from "../../i18n.ts";
import { Icon, type IconName } from "../../icons.tsx";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import { ErrorState, StaleNotice } from "../../ui.tsx";
import { Note, Panel, Section, Stat, StatStrip, Table } from "../usage/kit.tsx";
import { Loading } from "../usage/loading.tsx";
import { GeneralPeriod } from "../usage/period.tsx";
import { ticketParam } from "../usage/ticket-ledger.tsx";
import { usePains, useQuota, useUnused } from "./queries.ts";
import {
  CONFIRMED,
  changeOf,
  type Group,
  groupsOf,
  momentText,
  PROJECTION_CONFIRMED,
  spanText,
  timesIn,
  valueText,
  weekText,
} from "./view.ts";
import { WeekSpark } from "./week-spark.tsx";

const VERDICT: Record<PainVerdict, { icon: IconName; text: string; className: string }> = {
  bad: { icon: "bad", text: t("Bad"), className: "text-bad" },
  watch: { icon: "warning", text: t("Watch"), className: "text-warn" },
  ok: { icon: "done", text: t("OK"), className: "text-ok" },
  unknown: { icon: "question", text: t("No verdict"), className: "text-ink-2" },
};

// The pains of the observability register that passed the entry rule, at the latest cut: what
// `bin/aos pains` prints, as figures, weekly series and the action each one asks for. Read only.
export function ObservePage() {
  const pains = usePains();
  const report = pains.data;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <PageTitle>{t("Observe")}</PageTitle>
        {report && (
          <span className="min-w-0 truncate text-[12px] text-ink-2 tabular-nums">
            {t("Cut {moment}, the 7 days before", { moment: momentText(report.until) })}
          </span>
        )}
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex max-w-[90rem] flex-col gap-10 px-4 pt-5 pb-16 md:px-8 xl:px-10">
          <QuotaSection a1={report?.historical.find((r) => r.id === "A1")} />
          <UsageWeek />
          {pains.isPending ? (
            <Loading count={6} source={t("the observability register")} />
          ) : pains.isError && !report ? (
            <ErrorState error={pains.error} onRetry={() => pains.refetch()} />
          ) : report ? (
            <>
              {pains.isError && <StaleNotice error={pains.error} onRetry={() => pains.refetch()} />}
              {groupsOf([...report.historical, ...report.live]).map((g) => (
                <GroupSection key={g.letter} g={g} />
              ))}
            </>
          ) : null}
          <LeftOver />
        </div>
      </div>
    </div>
  );
}

// The /usage General block as it is there (L23): the week's spend by origin, the week before
// dashed, the projection with its margin, and the plan quota strip under it.
function UsageWeek() {
  const navigate = useNavigate();
  return (
    <GeneralPeriod
      search={{}}
      onTicket={(key) =>
        navigate({ to: "/usage", search: { tab: "spend", ticket: ticketParam(key) } })
      }
    />
  );
}

function Verdict({ v }: { v: PainVerdict }) {
  const d = VERDICT[v];
  return (
    <span
      className={cn("inline-flex shrink-0 items-center gap-1 text-[12px] font-medium", d.className)}
    >
      <Icon name={d.icon} className="size-3.5" />
      {d.text}
    </span>
  );
}

const PCT = (n: number) => `${Math.round(n)} %`;

// A1: the quota readings a second route confirmed; the quota projection's verdict and action only
// once one has scored it too (PROJECTION_CONFIRMED). The week's chart is /usage General itself
// (L23), mounted below as it is there.
function QuotaSection({ a1 }: { a1: PainReading | undefined }) {
  const q = useQuota();
  const v = q.data;
  const confirmed = PROJECTION_CONFIRMED !== null;
  return (
    <Section
      id="observe-quota"
      title={t("Weekly quota")}
      hint={
        v
          ? v.lastReading
            ? t("Claude plan, read {moment}", { moment: momentText(v.lastReading) })
            : t("Claude plan, read never")
          : undefined
      }
      why={t("the week's limit stops every Claude agent at once; this says how close it is")}
    >
      {q.isPending ? (
        <Loading count={2} source={t("the quota readings")} />
      ) : q.isError && !v ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : v ? (
        <>
          {q.isError && <StaleNotice error={q.error} onRetry={() => q.refetch()} />}
          <QuotaFigures v={v} />
          {confirmed && a1 ? (
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px]">
              <Verdict v={a1.verdict} />
              <span data-i18n="server">{a1.action}</span>
            </p>
          ) : (
            v.projection && (
              <p className="text-[12px] text-ink-2">
                {t(
                  "Quota projection not scored by a second route yet: its verdict and action wait for that score.",
                )}
              </p>
            )
          )}
        </>
      ) : null}
    </Section>
  );
}

const span = (minutes: number) => (minutes >= 1440 ? `${minutes / 1440} d` : `${minutes / 60} h`);

function QuotaFigures({ v }: { v: QuotaView }) {
  const five = v.fiveHour;
  const open = v.codex.filter((c) => !c.expired);
  const expired = v.codex.filter((c) => c.expired);
  return (
    <StatStrip label={t("Quota now")} cols={4}>
      <Stat
        label={t("This week")}
        value={v.week.now === null ? t("No reading") : PCT(v.week.now)}
        progress={v.week.now ?? undefined}
        tone={
          v.week.now !== null && v.week.now >= 90
            ? "bad"
            : v.week.now !== null && v.week.now >= 75
              ? "warn"
              : undefined
        }
        sub={t("after {elapsed} of {hours} hours", {
          elapsed: v.week.elapsed,
          hours: Math.round((Date.parse(v.week.end) - Date.parse(v.week.start)) / 3_600_000),
        })}
      />
      <Stat
        label={t("Same hour last week")}
        value={v.previous.atSamePoint === null ? t("No reading") : PCT(v.previous.atSamePoint)}
        sub={
          v.previous.readAt === null && v.previous.atSamePoint !== null
            ? t("no reading that week: the 0 its reset left")
            : t("week of {week}", { week: weekText(v.previous.start) })
        }
      />
      <Stat
        label={t("5-hour window")}
        value={five ? PCT(five.percent) : t("No reading")}
        progress={five?.percent}
        tone={five && five.percent >= 85 ? "bad" : five && five.percent >= 70 ? "warn" : undefined}
        sub={
          !five
            ? t("no window read")
            : !five.open
              ? t("closed, none open since")
              : five.reset
                ? t("resets {moment}", { moment: momentText(five.reset) })
                : t("reset time unknown")
        }
      />
      <Stat
        label="Codex"
        value={
          open.length
            ? open
                .map((c) =>
                  t("{percent} of {span}", { percent: PCT(c.percent), span: span(c.minutes) }),
                )
                .join(", ")
            : t("No open window")
        }
        sub={
          v.codex.length === 0
            ? t("no reading; its windows are never added to Claude's")
            : expired.length
              ? t("{spans} window expired", {
                  spans: expired.map((c) => span(c.minutes)).join(", "),
                })
              : t("its own windows, never added to Claude's")
        }
      />
    </StatStrip>
  );
}

function GroupSection({ g }: { g: Group }) {
  const id = `observe-${g.letter.toLowerCase()}`;
  return (
    <Section id={id} title={g.title}>
      {g.shown.length > 0 && (
        <ul className="surface-card flex flex-col divide-y divide-white/[0.06] overflow-hidden">
          {g.shown.map((r) => (
            <PainBlock key={r.id} r={r} />
          ))}
        </ul>
      )}
      {g.counting.length > 0 && (
        <ul aria-label={t("Counting, no figure yet")} className="flex flex-col gap-1.5 text-[12px]">
          {g.counting.map((r) => (
            <li key={r.id} className="flex min-w-0 flex-wrap gap-x-2">
              <span data-i18n="server" className="font-medium text-ink">
                {r.id} {r.title}
              </span>
              <span data-i18n={r.notComparable ? "server" : undefined} className="text-ink-2">
                {timesIn(r.notComparable ?? t("no figure yet"))}
              </span>
            </li>
          ))}
        </ul>
      )}
      {g.waiting.length > 0 && (
        <p className="text-[12px] text-ink-2">
          {t("Waiting for a second route, so no figure yet:")}{" "}
          {g.waiting.map((r, i) => (
            <span key={r.id}>
              {i > 0 && ", "}
              <span data-i18n="server" className="text-ink">
                {r.id} {r.title}
              </span>
            </span>
          ))}
          .
        </p>
      )}
    </Section>
  );
}

// One confirmed pain: what it measures and its verdict, the figure and its change, the weeks
// behind it, then what to do and what the figure covers.
function PainBlock({ r }: { r: PainReading }) {
  const change = changeOf(r);
  // `shown` holds figures only (groupsOf).
  const value = valueText(r.value ?? 0, r.unit);
  return (
    <li className="grid min-w-0 gap-x-8 gap-y-3 px-4 py-4 md:grid-cols-[minmax(0,18rem)_minmax(0,9rem)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h3 data-i18n="server" className="text-[13px] font-medium">
            <span className="text-ink-2">{r.id}</span> {r.title}
          </h3>
          <Verdict v={r.verdict} />
        </div>
        <span
          data-i18n="server"
          className="text-[22px] leading-none font-semibold tracking-[-0.01em] tabular-nums"
        >
          {value}
        </span>
        <span
          className={cn(
            "text-[12px] tabular-nums",
            change.kind === "change" && change.worse === true
              ? "text-warn"
              : change.kind === "change" && change.worse === false
                ? "text-ok"
                : "text-ink-2",
          )}
        >
          {change.kind === "change" && change.worse !== null && (
            <span>{change.worse ? t("Worse: ") : t("Better: ")}</span>
          )}
          <span data-i18n={r.notComparable ? "server" : undefined}>{timesIn(change.text)}</span>
        </span>
      </div>
      <WeekSpark r={r} />
      <div className="flex min-w-0 flex-col gap-1.5 text-[12px]">
        <p data-i18n="server" className="text-[13px] text-ink">
          {r.action}
        </p>
        <p className="text-ink-2 tabular-nums">
          {spanText(r)}
          {r.harnesses.length === 1 && r.harnesses[0] === "claude" && t(", Claude only")}
          {t(", confirmed in {post}", { post: String(CONFIRMED[r.id]) })}
        </p>
        <details className="text-ink-2">
          <summary className="w-fit cursor-pointer select-none hover:text-ink">
            {t("What it covers")}
          </summary>
          <p data-i18n="server" className="mt-1 max-w-[70ch]">
            {r.coverage}
          </p>
        </details>
      </div>
    </li>
  );
}

const KIND: Record<UnusedRow["kind"], string> = { route: t("route"), control: t("control") };

const USES = (r: UnusedRow) =>
  r.tooEarly
    ? r.dueAt
      ? t("too early, due {week}", { week: weekText(r.dueAt) })
      : t("too early")
    : r.uses === null
      ? t("not counted yet")
      : r.uses === 0
        ? t("never used")
        : "";

// Plan W3: every API route and counted control, least used first, the ones too young to judge
// marked. Names only.
function LeftOver() {
  const q = useUnused();
  const rows = q.data?.rows ?? [];
  const judged = rows.filter((r) => !r.tooEarly);
  const never = judged.filter((r) => r.uses === 0).length;
  return (
    <Section
      id="observe-left-over"
      title={t("What is left over")}
      hint={
        q.data
          ? t("{never} of {judged} judged with no use in the window, {early} too early to judge", {
              never,
              judged: judged.length,
              early: rows.length - judged.length,
            })
          : undefined
      }
      why={t("a route or a control nobody uses is code to remove or fold away; the owner decides")}
    >
      {q.isPending ? (
        <Loading count={3} source={t("the route and control counts")} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <Panel
          title={t("Routes and controls")}
          hint={t("least used first; too early to judge under 14 days in the inventory")}
          rows={rows.length}
          chart={(limit) => (
            <Table<UnusedRow>
              label={t("Routes and controls by use")}
              rows={rows.slice(0, limit)}
              rowKey={(r) => `${r.kind} ${r.id}`}
              empty={t("No route or control in the inventory.")}
              cols={[
                {
                  head: t("Name"),
                  cell: (r) => (
                    <span
                      data-i18n="server"
                      translate="no"
                      className="font-mono [overflow-wrap:anywhere]"
                    >
                      {r.id}
                    </span>
                  ),
                },
                { head: t("Kind"), cell: (r) => KIND[r.kind] },
                {
                  head: t("Feature"),
                  cell: (r) => <span data-i18n="server">{r.group}</span>,
                  className: "[overflow-wrap:anywhere]",
                },
                {
                  head: t("Uses"),
                  num: true,
                  cell: (r) => (r.uses === null ? "—" : String(r.uses)),
                },
                { head: t("State"), cell: USES, className: "text-ink-2 whitespace-nowrap" },
              ]}
            />
          )}
        />
      )}
      {q.data && rows.length > 0 && never === 0 && judged.length > 0 && (
        <Note title={t("Everything judged was used")}>
          {t("Every route and control old enough to judge had a use.")}
        </Note>
      )}
    </Section>
  );
}
