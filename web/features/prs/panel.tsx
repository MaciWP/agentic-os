import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Pr, PrKind } from "../../../server/features/github/prs.ts";
import { api, serverCachedQuery, unwrap } from "../../api.ts";
import { InlineError } from "../../ui.tsx";
import { SavedPromptPicker, useSavedPromptChoice } from "../terminals/launch.tsx";
import { createTerminal, HARNESS_LABEL, type Harness, useLaunch } from "../terminals/queries.ts";

export const PR_GROUPS: { kind: PrKind; label: string }[] = [
  { kind: "review", label: "Review requested" },
  { kind: "mine", label: "Yours" },
  { kind: "open", label: "Other open" },
];
const REVIEWERS: Exclude<Harness, "shell">[] = ["claude", "codex", "grok"];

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
        <button type="button" className={className} aria-label={`Review ${pr.repo}#${pr.number}`}>
          Review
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
      <div className="grid grid-cols-3 gap-1">
        {REVIEWERS.map((h) => (
          <button
            key={h}
            type="button"
            className="btn justify-center"
            disabled={run.pending}
            onClick={() =>
              run.launch(() =>
                createTerminal(h, `repo:${pr.repo}`, {
                  review: { repo: pr.repo, number: pr.number },
                  savedPrompt: saved.value || undefined,
                }),
              )
            }
          >
            {HARNESS_LABEL[h]}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-ink-2">
        Starts in the repo checkout with the agent’s usual permissions, including bypass. The prompt
        asks to review the PR without changing or publishing anything, but it does not enforce
        read-only isolation. For a restricted review, use Consultations in Agents.
      </p>
      {run.error && <InlineError className="text-[12px]">{run.error}</InlineError>}
    </div>
  );
}
