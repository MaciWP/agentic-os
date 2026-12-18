import { t } from "../../i18n.ts";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import { ErrorState, SkeletonRows } from "../../ui.tsx";
import { Consultations } from "./consultations.tsx";
import { Messages } from "./messages.tsx";
import { useCoordination } from "./queries.ts";
import { Reservations } from "./reservations.tsx";

export type CoordinationSection = "consultations" | "messages" | "reservations";
export function CoordinationPage({
  section,
  agent,
}: {
  section: CoordinationSection;
  agent?: string;
}) {
  const query = useCoordination();
  return (
    <>
      <PageBar>
        <PageTitle>{t("Agents")}</PageTitle>
        <span className="text-[12px] text-ink-2">{t("Coordination")}</span>
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {query.isPending ? (
          <SkeletonRows />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : section === "consultations" ? (
          <Consultations data={query.data} />
        ) : section === "messages" ? (
          <Messages data={query.data} agent={agent} />
        ) : (
          <Reservations data={query.data} agent={agent} />
        )}
      </div>
    </>
  );
}
