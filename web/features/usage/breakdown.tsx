import type { ReactNode } from "react";
import { t } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { type Bar, BarList, pct, share, widthOf } from "./charts.tsx";
import {
  countCols,
  LONG_HEAD,
  longText,
  optionalLine,
  skillRows,
  subagentRows,
} from "./columns.tsx";
import { Panel, Table } from "./kit.tsx";
import {
  type HookLine,
  money,
  tokenText,
  totalTokens,
  type UsageLine,
  type UsageReport,
} from "./queries.ts";

// A breakdown row as a bar: its money when it has a price, else its tokens.
const lineBar = (key: string, label: ReactNode, l: UsageLine | undefined, extra = ""): Bar => {
  const value = l ? (l.cost ?? totalTokens(l)) : 0;
  const amount = !l
    ? "—"
    : l.cost !== null
      ? money(l.cost)
      : t("{tokens} tok.", { tokens: tokenText(totalTokens(l)) });
  return {
    key,
    label,
    text: key,
    value,
    valueText: extra ? `${amount} · ${extra}` : amount,
    data: true,
  };
};
const countBar = (c: { name: string; count: number }): Bar => ({
  key: c.name,
  label: (
    <span data-i18n="server" className="font-mono">
      {c.name}
    </span>
  ),
  text: c.name,
  value: c.count,
  valueText: `${c.count}`,
  data: true,
});
const byValue = (bars: Bar[]) => [...bars].sort((a, b) => b.value - a.value);

// Each hook's runs as one bar: fine, blocked a call, failed or ran out of time.
function HookBars({ hooks }: { hooks: HookLine[] }) {
  if (hooks.length === 0)
    return <p className="px-4 py-3 text-xs text-ink-2">{t("No hooks in this period.")}</p>;
  const runs = (h: HookLine) => h.ok + h.block + h.error + h.timeout;
  const max = Math.max(...hooks.map(runs), 0);
  const parts = (h: HookLine) =>
    [
      [h.ok, "var(--ok)", t("ok")],
      [h.block, "var(--warn)", t("blocks")],
      [h.error + h.timeout, "var(--bad)", t("fails")],
    ] as const;
  return (
    <div className="flex flex-col gap-1 py-2 text-xs">
      <p className="flex gap-4 px-4 pb-1 text-2xs text-ink-2">
        {parts(hooks[0] as HookLine).map(([, color, word]) => (
          <span key={word} className="flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-[2px]" style={{ background: color }} />
            {word}
          </span>
        ))}
      </p>
      <ul aria-label={t("Hooks")} className="flex flex-col">
        {hooks.map((h) => (
          <li key={h.name} className="flex items-center gap-2 px-4 py-1">
            <span
              data-i18n="server"
              className="w-[38%] min-w-0 shrink-0 truncate font-mono"
              title={h.name}
            >
              {h.name}
            </span>
            <span className="flex h-2 min-w-0 flex-1 gap-[2px]">
              <span
                className="flex h-full gap-[2px]"
                style={{ width: widthOf(share(runs(h), max)) }}
              >
                {parts(h).map(([n, color, word]) =>
                  n > 0 ? (
                    <span
                      key={word}
                      className="h-full first:rounded-l-[2px] last:rounded-r-[4px]"
                      style={{ width: widthOf(share(n, runs(h))), background: color }}
                      title={`${word}: ${n}`}
                    />
                  ) : null,
                )}
              </span>
            </span>
            <span className="min-w-24 shrink-0 text-right font-mono whitespace-nowrap tabular-nums">
              {runs(h)}
              {h.block + h.error + h.timeout > 0 &&
                ` · ${pct(share(h.block + h.error + h.timeout, runs(h)))}`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Each hook's runs: which one fails, blocks or takes too long.
export function Hooks({ r }: { r: UsageReport }) {
  return (
    <div className="grid gap-x-12 gap-y-12 lg:grid-cols-2">
      <Panel
        title={t("Hooks")}
        hint={t("runs, blocks and failures")}
        why={t("which hook to fix, or remove if it blocks without adding anything")}
        rows={r.events.hooks.length}
        chart={(n) => <HookBars hooks={r.events.hooks.slice(0, n)} />}
        table={(n) => (
          <Table
            label={t("Hooks")}
            rows={r.events.hooks.slice(0, n)}
            rowKey={(h) => h.name}
            empty={t("No hooks in this period.")}
            cols={[
              {
                head: t("Hook"),
                cell: (h) => (
                  <span data-i18n="server" className="font-mono">
                    {h.name}
                  </span>
                ),
              },
              { head: t("Ok"), num: true, cell: (h) => h.ok },
              { head: t("Blocks"), num: true, cell: (h) => h.block },
              {
                head: t("Fails"),
                num: true,
                cell: (h) => <span className={h.error > 0 ? "text-bad" : ""}>{h.error}</span>,
              },
              {
                head: t("Times out"),
                num: true,
                cell: (h) => <span className={h.timeout > 0 ? "text-bad" : ""}>{h.timeout}</span>,
              },
              {
                head: t("Average"),
                num: true,
                cell: (h) => (h.avgMs === null ? "—" : `${h.avgMs} ms`),
              },
              {
                head: t("Total"),
                num: true,
                cell: (h) =>
                  `${(h.totalMs / 1000).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} s`,
              },
            ]}
          />
        )}
      />
    </div>
  );
}

// What the harness used in the period, one panel per kind: counts with no target, for when a
// figure above asks which skill or tool. The ticket picked above does not filter it.
export function HarnessUse({ r }: { r: UsageReport }) {
  const skills = skillRows(r);
  const subagents = subagentRows(r);
  const skillBars = byValue(
    skills.map((sk) =>
      lineBar(
        sk.name,
        <span data-i18n="server" className="font-mono">
          {sk.name}
        </span>,
        sk.line,
        t("{n} loads", { n: sk.loads }),
      ),
    ),
  );
  const subagentBars = byValue(
    subagents.map((sa) =>
      lineBar(
        sa.name,
        <span data-i18n="server" className="font-mono">
          {sa.name}
        </span>,
        sa.line,
        `×${sa.count}`,
      ),
    ),
  );
  return (
    <div className="grid gap-x-12 gap-y-12 lg:grid-cols-2">
      <Panel
        title={t("Skills")}
        hint={t("loads, and the spend of the work using them")}
        rows={skills.length}
        chart={(n) => (
          <BarList
            label={t("Skills")}
            empty={t("No skills in this period.")}
            bars={skillBars.slice(0, n)}
          />
        )}
        table={(n) => (
          <Table
            label={t("Skills")}
            rows={skills.slice(0, n)}
            rowKey={(s) => s.name}
            empty={t("No skills in this period.")}
            cols={[
              {
                head: t("Skill"),
                cell: (s) => (
                  <span data-i18n="server" className="font-mono">
                    {s.name}
                  </span>
                ),
              },
              { head: t("Loads"), num: true, cell: (s) => s.loads },
              { head: t("Cost"), num: true, cell: optionalLine((l) => money(l.cost)) },
              {
                head: t("Tokens"),
                num: true,
                cell: optionalLine((l) => tokenText(totalTokens(l))),
              },
            ]}
          />
        )}
      />
      <Panel
        title={t("Subagents")}
        hint={t("what gets delegated, and its cost")}
        rows={subagents.length}
        chart={(n) => (
          <BarList
            label={t("Subagents")}
            empty={t("No subagents in this period.")}
            bars={subagentBars.slice(0, n)}
          />
        )}
        table={(n) => (
          <Table
            label={t("Subagents")}
            rows={subagents.slice(0, n)}
            rowKey={(s) => s.name}
            empty={t("No subagents in this period.")}
            cols={[
              {
                head: t("Type"),
                cell: (s) => (
                  <span data-i18n="server" className="font-mono">
                    {s.name}
                  </span>
                ),
              },
              { head: t("Started"), num: true, cell: (s) => s.count },
              {
                head: t("Model asked"),
                cell: (s) => (
                  <span data-i18n="server" className="font-mono">
                    {s.models}
                  </span>
                ),
              },
              { head: t("Cost"), num: true, cell: optionalLine((l) => money(l.cost)) },
              { head: LONG_HEAD, num: true, cell: optionalLine(longText) },
            ]}
          />
        )}
      />
      <CountPanel
        title={t("Commands")}
        hint={t("commands you type")}
        head={t("Command")}
        rows={r.events.commands}
      />
      <CountPanel
        title={t("Tools")}
        hint={t("tools the agents call")}
        head={t("Tool")}
        rows={r.events.tools}
      />
      <CountPanel
        title={t("MCP servers")}
        hint={t("MCP servers in use")}
        head={t("Server")}
        rows={r.events.mcp}
      />
    </div>
  );
}

function CountPanel({
  title,
  hint,
  head,
  rows,
}: {
  title: string;
  hint: string;
  head: string;
  rows: { name: string; detail: string; count: number }[];
}) {
  const empty = t("Nothing in this period.");
  return (
    <Panel
      title={title}
      hint={hint}
      rows={rows.length}
      chart={(n) => <BarList label={title} empty={empty} bars={rows.slice(0, n).map(countBar)} />}
      table={(n) => (
        <Table
          label={title}
          rows={rows.slice(0, n)}
          rowKey={(c) => c.name}
          empty={empty}
          cols={countCols(head)}
        />
      )}
    />
  );
}
