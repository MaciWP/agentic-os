import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Pr, PrKind } from "../../../server/features/github/prs.ts";
import { api, serverCachedQuery, unwrap } from "../../api.ts";
import { t } from "../../i18n.ts";
import { cn } from "../../lib/utils.ts";
import { InlineError } from "../../ui.tsx";
import {
  HarnessButtons,
  REVIEW_NOTICE,
  REVIEWERS,
  SavedPromptPicker,
  useSavedPromptChoice,
} from "../terminals/launch.tsx";
import { createTerminal, useLaunch } from "../terminals/queries.ts";

export const PR_GROUPS: { kind: PrKind; label: string }[] = [
  { kind: "review", label: t("Review requested") },
  { kind: "mine", label: t("Yours") },
  { kind: "open", label: t("Other open") },
];

// One server watcher is shared by all connected browsers.
const prsQuery = serverCachedQuery("prs", async (query) =>
  unwrap(await api.api.github.prs.$get({ query })),
);
export function usePullRequests() {
  const client = useQueryClient();
  const q = useQuery(prsQuery.query);
  return { ...q, refetch: () => prsQuery.refresh(client) };
}

// "Review" with the launcher in a popover, for a PR shown outside this block (Home's lanes).
// The launch state lives here, not in the popover, so closing it mid-launch cannot start a
// second terminal on reopen.
export function ReviewButton({
  pr,
  className = "btn-ghost text-ink",
}: {
  pr: Pr;
  className?: string;
}) {
  const saved = useSavedPromptChoice();
  const run = useLaunch();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={className}
          aria-label={t("Review {pr}", { pr: `${pr.repo}#${pr.number}` })}
        >
          {t("Review")}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <ReviewLauncher pr={pr} saved={saved} run={run} />
      </PopoverContent>
    </Popover>
  );
}

function ReviewLauncher({
  pr,
  saved,
  run,
  className,
}: {
  pr: Pr;
  saved: ReturnType<typeof useSavedPromptChoice>;
  run: ReturnType<typeof useLaunch>;
  className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <SavedPromptPicker choice={saved} />
      <HarnessButtons
        harnesses={REVIEWERS}
        pending={run.pending}
        notice={REVIEW_NOTICE}
        onLaunch={(h) =>
          run.launch(() =>
            createTerminal(h, `repo:${pr.repo}`, {
              review: { repo: pr.repo, number: pr.number },
              savedPrompt: saved.value || undefined,
            }),
          )
        }
      />
      {run.error && <InlineError className="text-[12px]">{run.error}</InlineError>}
    </div>
  );
}
