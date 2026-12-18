import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { Pr } from "../../../server/features/github/prs.ts";
import type { Kickoff, KickoffStep } from "../../../server/features/kickoff/run.ts";
import { api, mutate, unwrap } from "../../api.ts";
import { t as tx } from "../../i18n.ts";
import { errorText, InlineError } from "../../ui.tsx";
import { useEnvJobs } from "../projects/env-jobs.ts";
import { JobOutput } from "../projects/job-output.tsx";
import { deckSearch } from "../terminals/decks.ts";

export type { Kickoff };

// Read again when the server pushes "kickoff" (web/events.ts), never polled.
export function useKickoffs() {
  return useQuery({
    queryKey: ["kickoff"],
    queryFn: async () => unwrap(await api.api.kickoff.$get()),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

const STEP: Record<KickoffStep, string> = {
  context: tx("gathering the context"),
  env: tx("preparing the environment"),
  branch: tx("checking the PR branches"),
  services: tx("starting the services"),
  agent: tx("launching Claude"),
  jira: tx("moving the ticket in Jira"),
};

// What the ticket's kickoff is doing or how it ended, in one line.
export function kickoffText(k: Kickoff): string {
  if (k.state === "running") return `${STEP[k.step]}…`;
  if (k.state === "failed")
    return tx("Failed while {step}: {error}", { step: STEP[k.step], error: k.error ?? "" });
  if (!k.reused) return tx("Claude is running.");
  if (k.mode === "start") return tx("Claude was already working on this ticket.");
  return k.sent
    ? tx("I passed Claude what is new in the PRs.")
    : tx("Nothing new in the PRs since the last round.");
}

const WHAT = {
  start: {
    label: tx("Start ticket"),
    help: tx(
      "Creates or reuses the environment on feature/{key}, starts the services and opens Claude in plan mode with all the context. If the ticket is to do, it moves it to in progress, and if nobody has it, it assigns it to you.",
    ),
  },
  review: {
    label: tx("Review ticket"),
    help: tx(
      "Creates or reuses an environment on the PR branches, starts the services and opens Claude with the review skills. Leaves a pending review on GitHub: you send it. If its Claude is still open, it only passes it what is new in the PRs.",
    ),
  },
} as const;

// Asks the server to start or review a ticket; a review names its PRs. The kickoff list is read
// again once the server takes it. Shared by this panel and the tickets board's rows.
export function useKickoffStart(ticketKey: string, mode: "start" | "review") {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (prs?: { repo: string; number: number }[]) =>
      mutate<{ kickoff: Kickoff }>("/api/kickoff", "POST", {
        key: ticketKey,
        mode,
        ...(prs && { prs }),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["kickoff"] }),
  });
}

// "Start ticket" (the user's ticket) or "Review ticket" (a teammate's PRs): one click, the chain
// runs on the server and its steps show here. When it ends while this panel is still open, the
// Deck shows Claude; elsewhere the user keeps browsing. `pulls` are the PRs offered for review,
// all of them checked.
export function KickoffButton({
  ticketKey,
  mode,
  pulls = [],
}: {
  ticketKey: string;
  mode: "start" | "review";
  pulls?: Pr[];
}) {
  const navigate = useNavigate();
  const kickoffs = useKickoffs();
  const jobs = useEnvJobs();
  const [unchecked, setUnchecked] = useState<string[]>([]);
  const id = (p: Pr) => `${p.repo}#${p.number}`;
  const chosen = pulls.filter((p) => !unchecked.includes(id(p)));
  const start = useKickoffStart(ticketKey, mode);
  const k = kickoffs.data?.kickoffs.find((x) => x.key === ticketKey && x.mode === mode);
  const clicked = start.data?.kickoff.startedAt;
  useEffect(() => {
    if (k && clicked && k.startedAt === clicked && k.state === "ok" && k.terminal)
      void navigate({ to: "/terminals", search: deckSearch({ t: k.terminal }) });
  }, [k, clicked, navigate]);
  const running = k?.state === "running";
  const job = k?.job ? jobs.data?.jobs.find((j) => j.id === k.job) : undefined;
  const showJob = job && (running || k?.state === "failed") && k?.step !== "agent";

  return (
    <div className="flex flex-col gap-2 text-[12px]">
      {pulls.length > 1 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-ink-2">{tx("PRs it reviews")}</legend>
          {pulls.map((p) => (
            <label key={id(p)} className="flex items-center gap-1.5 font-mono">
              <input
                type="checkbox"
                checked={!unchecked.includes(id(p))}
                onChange={(e) =>
                  setUnchecked((now) =>
                    e.target.checked ? now.filter((x) => x !== id(p)) : [...now, id(p)],
                  )
                }
              />
              {id(p)}
            </label>
          ))}
        </fieldset>
      )}
      <button
        type="button"
        className="btn btn-primary self-start"
        disabled={running || start.isPending || (mode === "review" && chosen.length === 0)}
        onClick={() =>
          start.mutate(
            mode === "review" ? chosen.map((p) => ({ repo: p.repo, number: p.number })) : undefined,
          )
        }
      >
        {WHAT[mode].label}
      </button>
      <p className="text-[11px] text-ink-2">{WHAT[mode].help.replace("{key}", ticketKey)}</p>
      {start.error && <InlineError>{errorText(start.error)}</InlineError>}
      {kickoffs.error && (
        <InlineError>
          {tx("Could not read the kickoff: {error}", { error: errorText(kickoffs.error) })}
        </InlineError>
      )}
      {k && (
        <p
          role={k.state === "failed" ? "alert" : "status"}
          className={k.state === "failed" ? "text-bad" : running ? "text-primary" : "text-ok"}
        >
          {kickoffText(k)}{" "}
          {k.terminal && (
            <Link to="/terminals" search={deckSearch({ t: k.terminal })} className="underline">
              {tx("Open in the Deck")}
            </Link>
          )}
        </p>
      )}
      {k?.warning && <p className="text-warn">{k.warning}</p>}
      {showJob && <JobOutput summary={job} />}
    </div>
  );
}
