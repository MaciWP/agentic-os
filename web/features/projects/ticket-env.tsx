import { ticketBranch } from "../../../shared/envs.ts";
import { t as tx } from "../../i18n.ts";
import { InlineError } from "../../ui.tsx";
import { createEnv, runEnv, useLaunch, useTerminals } from "../terminals/queries.ts";
import { EnvBadge } from "./env-badge.tsx";
import { envState, groupTerminals, ticketEnv, useProjects } from "./queries.ts";

// A ticket's env in one click: its state and "Start" when it exists, "Create environment" with
// every repo of the profile when it does not. Each runs in a visible tile, where the provider
// asks what it needs.
export function TicketEnv({ ticket }: { ticket: string }) {
  const projects = useProjects();
  const terminals = useTerminals().data?.terminals ?? [];
  const run = useLaunch();
  const p = projects.data;
  if (!p?.envs.configured) return null;
  const found = ticketEnv(p, ticket);
  if (found === "unknown")
    return (
      <InlineError className="pt-0.5 text-[11px]">
        {tx("Could not read the environments: {error}", { error: p.envs.error ?? "" })}
      </InlineError>
    );
  const env = found;
  const name = ticket.toLowerCase();
  const here = groupTerminals(terminals, p).byNode;
  // A create still running shows under the envs node until the provider lists the env.
  const creating = terminals.some(
    (t) => t.state === "running" && t.action === "create" && t.env === name,
  );
  const state = env ? envState(env.repos, here.get(`env:${env.name}`)) : creating ? "busy" : null;
  return (
    <div className="flex flex-wrap items-center gap-x-1 pt-0.5 text-[11px]">
      {env && <span className="font-mono text-ink-2">{env.name}</span>}
      {state && <EnvBadge state={state} detail={env?.repos.map((r) => r.repo).join(", ") ?? ""} />}
      {env && state !== "up" && state !== "busy" && (
        <button
          type="button"
          className="btn-ghost"
          disabled={run.pending || Boolean(env.problem)}
          aria-label={tx("Start the environment of {ticket}", { ticket })}
          onClick={() => run.launch(() => runEnv("start", env.name))}
        >
          {tx("Start")}
        </button>
      )}
      {!env && !creating && (
        <button
          type="button"
          className="btn-ghost"
          disabled={run.pending || p.envs.repos.length === 0}
          aria-label={tx("Create the environment of {ticket}", { ticket })}
          title={tx("Creates {name} with {repos} on branch {branch}", {
            name,
            repos: p.envs.repos.join(", "),
            branch: ticketBranch(ticket),
          })}
          onClick={() => run.launch(() => createEnv(name, p.envs.repos, ticket))}
        >
          {tx("Create environment")}
        </button>
      )}
      {run.error && (
        <InlineError as="span" className="basis-full">
          {run.error}
        </InlineError>
      )}
    </div>
  );
}
