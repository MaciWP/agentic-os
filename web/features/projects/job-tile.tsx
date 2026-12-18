import type { ReactNode } from "react";
import { t } from "../../i18n.ts";
import { ErrorState, SkeletonRows } from "../../ui.tsx";
import { type HeaderDrag, TileHeader } from "../terminals/tile-header.tsx";
import { latestJob, useEnvJobs } from "./env-jobs.ts";
import { JobOutput } from "./job-output.tsx";
import { useProjects } from "./queries.ts";

// An env's commands as a Deck tile, beside its terminals: what the newest one (Start,
// Stop, Update, Delete) wrote while it ran and how it ended. It opens by itself when one
// starts. Jobs live in the server's memory, so after a restart there is nothing to show; a
// removed env keeps its remove's result here.
export function JobView({
  env,
  lead,
  actions,
  drag,
}: {
  env: string | null;
  lead?: ReactNode;
  actions?: ReactNode;
  drag?: HeaderDrag;
}) {
  const list = useEnvJobs();
  const projects = useProjects();
  const last = env ? latestJob(list.data?.jobs, (j) => j.env === env) : null;
  // A failed provider lists nothing, which says nothing about this env.
  const gone =
    env !== null &&
    projects.data &&
    !projects.data.envs.error &&
    !projects.data.envs.items.some((e) => e.name === env);
  return (
    <div className="flex h-full min-h-0 flex-col bg-panel text-ink">
      <TileHeader
        lead={lead}
        harness="env"
        chip={t("Environment")}
        label={env ?? "?"}
        title={env ?? ""}
        drag={drag}
      >
        {gone && <span className="shrink-0 text-white/45">{t("gone")}</span>}
        {actions}
      </TileHeader>
      {!env ? (
        <p className="px-4 py-3 text-[12px] text-ink-2">
          {t(
            "This tile does not say which environment it is for: remove it and open it again from the tree.",
          )}
        </p>
      ) : list.isPending ? (
        <SkeletonRows count={3} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : last ? (
        <JobOutput key={last.id} summary={last} fill />
      ) : (
        <p className="px-4 py-3 text-[12px] text-ink-2">
          {t(
            "There has been no action on {env} since the server started. Start, Stop, Update or Delete show here what the provider writes.",
            { env },
          )}
        </p>
      )}
    </div>
  );
}
