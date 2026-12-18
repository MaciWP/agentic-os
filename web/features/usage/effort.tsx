import { plural, t } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { BarList, pct, share } from "./charts.tsx";
import { advisorShareOf } from "./goals.ts";
import { Panel, Stat, StatStrip, Table } from "./kit.tsx";
import { amountOf } from "./ledger.ts";
import type { Ledger } from "./ledger-view.ts";
import { money, type UsageLine, type UsageReport } from "./queries.ts";
import { TARGETS } from "./targets.ts";

// What thinking harder and asking the advisor cost: Claude's calls by the effort level they
// ran at and the advisor's share of the spend.

// Claude Code's levels, lowest first; a level it adds later goes after them.
const LEVELS = ["low", "medium", "high", "xhigh", "max"];
const HIGH = new Set(["high", "xhigh", "max"]);
const rankOf = (key: string) => {
  const i = LEVELS.indexOf(key);
  return key === "" ? LEVELS.length + 1 : i < 0 ? LEVELS.length : i;
};
const calls = (n: number) =>
  plural(n, { one: "{count} call", other: "{count} calls" }, { count: n.toLocaleString(LOCALE) });

export const effortsOf = (lines: UsageLine[]) =>
  [...lines].sort((a, b) => rankOf(a.key) - rankOf(b.key) || a.key.localeCompare(b.key));

export function SpendStats({ r, L }: { r: UsageReport; L: Ledger }) {
  const unit = L.o.unit;
  const advisor = r.byRole.find((l) => l.key === "advisor");
  const advisorAmount = advisor ? amountOf(advisor, unit) : 0;
  const levels = effortsOf(r.byEffort);
  const said = levels.filter((l) => l.key !== "");
  const saidAmount = said.reduce((n, l) => n + amountOf(l, unit), 0);
  const highAmount = said.filter((l) => HIGH.has(l.key)).reduce((n, l) => n + amountOf(l, unit), 0);
  const unsaid = levels.find((l) => l.key === "");
  return (
    <StatStrip label={t("Spend in this period")} cols={3}>
      <Stat
        label={t("Advisor")}
        value={L.fmt(advisorAmount)}
        goal={{ value: advisorShareOf(r), target: TARGETS.advisorShare }}
        why={t("if it spikes, the Log Pose meter does not hold it back")}
        sub={
          <>
            <span>
              {t("{share} of the period ·", { share: pct(share(advisorAmount, L.o.amount)) })}{" "}
              {advisor && advisor.calls > 0
                ? t("{calls}, {amount} each", {
                    calls: calls(advisor.calls),
                    amount: L.fmt(advisorAmount / advisor.calls),
                  })
                : t("no calls")}
            </span>
            <span>
              {t("in {with} of {all} Claude sessions", {
                with: r.advisorSessions,
                all: r.claudeSessions,
              })}
            </span>
          </>
        }
      />
      <Stat
        label={t("Spend at high effort")}
        value={said.length === 0 ? t("No data") : pct(share(highAmount, saidAmount))}
        why={t("if high or above eats the spend, review the effort matrix")}
        sub={
          <span>
            {t("of Claude calls with a recorded level")}
            {unsaid && unsaid.calls > 0 && t("; {calls} no level", { calls: calls(unsaid.calls) })}
          </span>
        }
      />
      <Stat
        label={t("Cache savings")}
        value={L.o.saved === null ? "—" : money(L.o.saved)}
        why={t("if it drops suddenly, something breaks the cache and the spend rises")}
        sub={
          <span>
            {t("{share} of tokens are read from cache, which is cheaper", {
              share: pct(L.o.cacheShare),
            })}
          </span>
        }
      />
    </StatStrip>
  );
}

// Claude's calls by the effort level they ran at.
export function EffortPanel({ r, L }: { r: UsageReport; L: Ledger }) {
  const unit = L.o.unit;
  const levels = effortsOf(r.byEffort);
  return (
    <Panel
      title={t("Spend by effort level")}
      hint={t("Claude's calls by the level they ran at")}
      why={t("if high or above eats the spend, lower the default level or the Log Pose matrix")}
      rows={levels.length}
      chart={(n) => (
        <BarList
          label={t("Spend by effort level")}
          empty={t("No Claude calls in this period.")}
          bars={levels.slice(0, n).map((l) => ({
            key: l.key,
            label: l.key ? (
              <span data-i18n="server" className="font-mono">
                {l.key}
              </span>
            ) : (
              t("no level")
            ),
            text: l.key || t("no level"),
            value: amountOf(l, unit),
            valueText: `${calls(l.calls)} · ${L.fmt(amountOf(l, unit))}`,
            data: Boolean(l.key),
          }))}
        />
      )}
      table={(n) => (
        <Table
          label={t("Spend by effort level")}
          rows={levels.slice(0, n)}
          rowKey={(l) => l.key}
          empty={t("No Claude calls in this period.")}
          cols={[
            {
              head: t("Level"),
              cell: (l) =>
                l.key ? (
                  <span data-i18n="server" className="font-mono">
                    {l.key}
                  </span>
                ) : (
                  t("no level")
                ),
            },
            { head: t("Calls"), num: true, cell: (l) => l.calls.toLocaleString(LOCALE) },
            { head: t("Spend"), num: true, cell: (l) => L.fmt(amountOf(l, unit)) },
            {
              head: t("Per call"),
              num: true,
              cell: (l) => (l.calls ? L.fmt(amountOf(l, unit) / l.calls) : "—"),
            },
          ]}
        />
      )}
    />
  );
}
