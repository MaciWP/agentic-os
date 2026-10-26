import { LOCALE } from "../../locale.ts";
import { BarList, pct, share } from "./charts.tsx";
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
const calls = (n: number) => `${n.toLocaleString(LOCALE)} ${n === 1 ? "call" : "calls"}`;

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
    <StatStrip label="Spend in this period" cols={3}>
      <Stat
        label="Advisor · how much of the spend is it?"
        value={L.fmt(advisorAmount)}
        goal={{
          value: L.o.amount > 0 ? advisorAmount / L.o.amount : null,
          target: TARGETS.advisorShare,
        }}
        why="if it spikes, the Log Pose meter does not hold it back"
        sub={
          <>
            <span>
              {pct(share(advisorAmount, L.o.amount))} of the period ·{" "}
              {advisor && advisor.calls > 0
                ? `${calls(advisor.calls)}, ${L.fmt(advisorAmount / advisor.calls)} each`
                : "no calls"}
            </span>
            <span>
              in {r.advisorSessions} of {r.claudeSessions} Claude sessions
            </span>
          </>
        }
      />
      <Stat
        label="Spend at high effort · how much goes to high or above?"
        value={said.length === 0 ? "No data" : pct(share(highAmount, saidAmount))}
        why="if high or above eats the spend, review the effort matrix"
        sub={
          <span>
            of Claude calls with a recorded level
            {unsaid && unsaid.calls > 0 && `; ${calls(unsaid.calls)} no level`}
          </span>
        }
      />
      <Stat
        label="Cache savings · how much does the cache save me?"
        value={L.o.saved === null ? "—" : money(L.o.saved)}
        why="if it drops suddenly, something breaks the cache and the spend rises"
        sub={<span>{pct(L.o.cacheShare)} of tokens are read from cache, which is cheaper</span>}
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
      title="Spend by effort level"
      question="What level does Claude work at, and what does each cost?"
      why="if high or above eats the spend, lower the default level or the Log Pose matrix"
      rows={levels.length}
      chart={(n) => (
        <BarList
          label="Spend by effort level"
          empty="No Claude calls in this period."
          bars={levels.slice(0, n).map((l) => ({
            key: l.key,
            label: l.key ? <span className="font-mono">{l.key}</span> : "no level",
            text: l.key || "no level",
            value: amountOf(l, unit),
            valueText: `${calls(l.calls)} · ${L.fmt(amountOf(l, unit))}`,
          }))}
        />
      )}
      table={(n) => (
        <Table
          label="Spend by effort level"
          rows={levels.slice(0, n)}
          rowKey={(l) => l.key}
          empty="No Claude calls in this period."
          cols={[
            {
              head: "Level",
              cell: (l) => (l.key ? <span className="font-mono">{l.key}</span> : "no level"),
            },
            { head: "Calls", num: true, cell: (l) => l.calls.toLocaleString(LOCALE) },
            { head: "Spend", num: true, cell: (l) => L.fmt(amountOf(l, unit)) },
            {
              head: "Per call",
              num: true,
              cell: (l) => (l.calls ? L.fmt(amountOf(l, unit) / l.calls) : "—"),
            },
          ]}
        />
      )}
    />
  );
}
