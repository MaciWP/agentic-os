import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { t as tx } from "../../i18n.ts";
import { reduced } from "../../motion.ts";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import { Loading } from "../../ui/report-kit.tsx";
import { ErrorState, StaleNotice } from "../../ui.tsx";
import { HarnessUse, Hooks } from "./breakdown.tsx";
import { EffortPanel, SpendStats } from "./effort.tsx";
import { goalsOf, healthFaults, offByTab } from "./goals.ts";
import { Note, Section, type TabMarks, UsageTabList } from "./kit.tsx";
import { ALL, unitOf } from "./ledger.ts";
import { ledgerOf } from "./ledger-view.ts";
import { LogPose } from "./logpose.tsx";
import { Models } from "./models.tsx";
import { IngestNote, Meta, PriceNote, useBriefs } from "./notes.tsx";
import { GeneralPeriod, UsageFilters } from "./period.tsx";
import { HealthStats, SkillReach } from "./poneglyph.tsx";
import { PoneglyphWeeksSection } from "./poneglyph-weeks.tsx";
import {
  filtersOf,
  notSplitBy,
  periodOf,
  tabOf,
  type UsageReport,
  type UsageSearch,
  type UsageTab,
  usageSearchOf,
  usePeriod,
  useUsage,
  useUsageHistory,
} from "./queries.ts";
import { Router } from "./router.tsx";
import { pickedKey, TicketLedger, ticketParam } from "./ticket-ledger.tsx";
import { WeeklyUse } from "./weeks.tsx";

// What the chosen quota week or month cost. The bar holds the period and the filters, the
// tabs sit under it: General first, with the period's figures and chart and, at its foot, the
// last weeks of how the AI is used, then one tab per topic. Read from the transcripts every harness keeps (ADR 0008).
export function UsagePage({ search }: { search: UsageSearch }) {
  const navigate = useNavigate();
  const now = Date.now();
  const pick = periodOf(search);
  const tab = tabOf(search);
  const usage = useUsage(pick);
  const period = usePeriod(pick.kind, pick.offset);
  // Every move names the open tab, so dropping a ticket never moves the page to another one.
  const searchWith = (patch: Partial<UsageSearch>) => usageSearchOf({ ...search, tab, ...patch });
  const go = (patch: Partial<UsageSearch>) =>
    void navigate({ to: "/usage", search: searchWith(patch), replace: true });

  // A new tab opens at its top: the panel scrolls, the bar and the tabs stay.
  const scroller = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new tab is the only trigger
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [tab]);
  // A ticket picked on the chart opens in the spend tab; the scroll waits for that panel to
  // mount, since the other tabs' panels are not in the page.
  const [reveal, setReveal] = useState(0);
  const onChartTicket = (key: string) => {
    go({ ticket: ticketParam(key), tab: "spend" });
    setReveal((n) => n + 1);
  };
  useEffect(() => {
    if (reveal === 0) return;
    const id = requestAnimationFrame(() =>
      document
        .getElementById("usage-tickets")
        ?.scrollIntoView({ behavior: reduced() ? "auto" : "smooth" }),
    );
    return () => cancelAnimationFrame(id);
  }, [reveal]);

  const data = usage.data;
  const goals = data ? goalsOf(data, period.data) : null;
  const marks: TabMarks = {};
  if (goals) for (const [t, off] of Object.entries(offByTab(goals))) marks[t as UsageTab] = { off };
  if (data) marks.health = { ...marks.health, faults: healthFaults(data) };
  const f = filtersOf(search);
  // Every tab but General reads the period's report: loading, failed, or kept with a warning.
  const report = (body: (r: UsageReport) => ReactNode) =>
    usage.isPending ? (
      <Loading
        count={6}
        source={tx("the agent transcripts, router logs and Log Pose logs for this period")}
      />
    ) : usage.isError && !data ? (
      <ErrorState error={usage.error} onRetry={() => usage.refetch()} />
    ) : data ? (
      <>
        {usage.isError && <StaleNotice error={usage.error} onRetry={() => usage.refetch()} />}
        {body(data)}
      </>
    ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <PageTitle>{tx("Usage")}</PageTitle>
        <UsageFilters search={search} go={go} />
      </PageBar>
      <Tabs
        value={tab}
        onValueChange={(v) => go({ tab: v as UsageTab })}
        className="min-h-0 flex-1 gap-0"
      >
        <UsageTabList marks={marks} />
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[90rem] px-4 pt-5 pb-16 md:px-8 xl:px-10">
            <Panel tab="general">
              <GeneralPeriod search={search} onTicket={onChartTicket} />
              <WeeklyUse note={notSplitBy(f, null)} />
            </Panel>
            <Panel tab="spend" note={data && notSplitBy(f, unitOf(data))}>
              {report((r) => (
                <SpendTab
                  r={r}
                  now={now}
                  search={search}
                  onTicket={(key) => go({ ticket: ticketParam(key) })}
                />
              ))}
            </Panel>
            <Panel tab="models" note={data && notSplitBy(f, unitOf(data))}>
              {report((r) => (
                <ModelsTab r={r} now={now} />
              ))}
            </Panel>
            <Panel tab="logpose" note={notSplitBy(f, "money")}>
              {report((r) => (
                <LogPose v={r.logPose} />
              ))}
            </Panel>
            <Panel tab="router" note={notSplitBy(f, null)}>
              {report((r) => (
                <>
                  <Router r={r.router} pose={r.logPose ?? null} />
                  <Section
                    id="usage-skills"
                    title={tx("Skills")}
                    hint={tx("share of spend with a skill")}
                  >
                    <SkillReach r={r} />
                  </Section>
                </>
              ))}
            </Panel>
            <Panel tab="poneglyph" note={notSplitBy(f, null)}>
              <PoneglyphWeeksSection />
            </Panel>
            <Panel tab="health" note={notSplitBy(f, null)}>
              {report((r) => (
                <HealthTab r={r} now={now} />
              ))}
            </Panel>
            <Panel tab="inventory" note={data && notSplitBy(f, unitOf(data))}>
              {report((r) => (
                <HarnessUse r={r} />
              ))}
            </Panel>
          </div>
        </div>
      </Tabs>
    </div>
  );
}

// The ledger ranks the tickets, and the one picked shows its whole life, which does not fit
// in one week.
function SpendTab({
  r,
  now,
  search,
  onTicket,
}: {
  r: UsageReport;
  now: number;
  search: UsageSearch;
  onTicket: (key: string) => void;
}) {
  const { briefs, note } = useBriefs(r);
  const L = ledgerOf(r, briefs, now);
  const picked = pickedKey(search.ticket);
  const one = picked !== ALL && picked !== "";
  const history = useUsageHistory(one);
  const H = one && history.data ? ledgerOf(history.data, briefs, now) : null;
  const story = H?.tickets.find((t) => t.key === picked);
  return (
    <>
      {note}
      <SpendStats r={r} L={L} />
      <Section
        id="usage-tickets"
        title={tx("Tickets")}
        hint={tx("pick one to see its whole story")}
        why={tx("if a ticket spikes, open its story and see what made it dearer")}
      >
        <TicketLedger
          L={L}
          now={now}
          picked={picked}
          onPick={onTicket}
          story={H && story ? { L: H, t: story } : null}
        />
      </Section>
    </>
  );
}

function ModelsTab({ r, now }: { r: UsageReport; now: number }) {
  const L = ledgerOf(r, useBriefs(r).briefs, now);
  return (
    <Models r={r} L={L}>
      <EffortPanel r={r} L={L} />
    </Models>
  );
}

function HealthTab({ r, now }: { r: UsageReport; now: number }) {
  const L = ledgerOf(r, useBriefs(r).briefs, now);
  return (
    <>
      <HealthStats r={r} />
      <Hooks r={r} />
      <Section id="usage-sources" title={tx("Where these figures come from")}>
        <Meta r={r} now={now} />
        <PriceNote L={L} r={r} />
        <IngestNote errors={r.ingest.errors} />
        {r.router && r.router.errors.length > 0 && (
          <Note tone="bad" title={tx("Could not read a router log")}>
            <span className="font-mono">{r.router.errors.join(" · ")}</span>
          </Note>
        )}
      </Section>
    </>
  );
}

// Only the open tab's panel is in the page. `note` says what the bar's filters cannot cut.
function Panel({
  tab,
  note,
  children,
}: {
  tab: UsageTab;
  note?: string | null;
  children: ReactNode;
}) {
  return (
    <TabsContent value={tab} className="flex min-w-0 flex-col gap-3 text-ui">
      {note && <p className="text-xs text-ink-2">{note}</p>}
      <div className="flex min-w-0 flex-col gap-10">{children}</div>
    </TabsContent>
  );
}
