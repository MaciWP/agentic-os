import { useEffect, useState } from "react";
import { z } from "zod";
import { t } from "../../i18n.ts";
import { storageKey } from "../../storage.ts";
import { isOff } from "../../ui.tsx";
import { useProjects } from "./queries.ts";
import { PrsList, TicketsList, usePrRows, useSourceTickets } from "./sources.tsx";
import { ProjectsTree } from "./tree.tsx";

// Under the Decks in the rail: the places to work and what goes into the terminals, one tab at
// a time, the tab kept in this browser. Tickets and PRs say how many they hold once read.
export const RAIL_SOURCES = ["projects", "tickets", "prs"] as const;
type RailSource = (typeof RAIL_SOURCES)[number];
export const railSource = storageKey("aos.rail.source", {
  schema: z.enum(RAIL_SOURCES),
  fallback: "projects",
});

export function RailSources({ node }: { node?: string }) {
  const [kept, setKept] = useState<RailSource>(railSource.get);
  const show = (next: RailSource) => {
    setKept(next);
    railSource.set(next);
  };
  // A link to a node shows the projects from the first render, and keeps them shown.
  const tab = node ? "projects" : kept;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new node switches the tab
  useEffect(() => {
    if (node) show("projects");
  }, [node]);
  const repos = useProjects().data?.repos.map((r) => r.id) ?? [];
  const tickets = useSourceTickets();
  const prs = usePrRows(repos);
  const counts: Record<RailSource, number | undefined> = {
    projects: undefined,
    tickets: tickets.q.data && !isOff(tickets.q.data) ? tickets.tickets.length : undefined,
    prs: prs.q.data && !isOff(prs.q.data) ? prs.prs.length : undefined,
  };
  const names: Record<RailSource, string> = {
    projects: t("Projects"),
    tickets: t("Tickets"),
    prs: t("PRs"),
  };
  return (
    <section aria-label={names[tab]} className="flex min-h-0 flex-col border-line border-t pt-3">
      {/* One group, the top bar's look, at 14px (round 10, 12-14: the titles were too small). */}
      <fieldset aria-label={t("Rail sources")} className="bar-seg mx-2 flex">
        {RAIL_SOURCES.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={tab === s}
            className="bar-item min-w-0 flex-1 gap-1.5 px-1.5 text-sm aria-pressed:font-semibold"
            onClick={() => show(s)}
          >
            <span className="truncate">{names[s]}</span>
            {counts[s] !== undefined && (
              <span className="font-normal text-ink-2 text-xs tabular-nums">{counts[s]}</span>
            )}
          </button>
        ))}
      </fieldset>
      <div className="mt-1.5 min-h-0 flex-1 overflow-y-auto">
        {tab === "projects" ? (
          <ProjectsTree selected={{ node }} />
        ) : tab === "tickets" ? (
          <TicketsList />
        ) : (
          <PrsList repos={repos} />
        )}
      </div>
    </section>
  );
}
