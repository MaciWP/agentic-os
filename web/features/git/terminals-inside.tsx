import type { TerminalInside } from "../../../shared/contracts.ts";
import { ApiError } from "../../api.ts";
import { plural } from "../../format.ts";
import {
  HARNESS_LABEL,
  shortPath,
  type TerminalInfo,
  terminalLabel,
  useTerminals,
} from "../terminals/queries.ts";
import { gitErrorText, type PullResult, submoduleText, usePullAnyway } from "./queries.ts";

export const pullText = (r: PullResult) =>
  [
    r.result === "updated" ? `advanced ${plural(r.commits, "commit", "commits")}` : "up to date",
    submoduleText(r.submodules),
  ]
    .filter(Boolean)
    .join(" · ");

// A checkout held back by terminals running inside it, as the whole line: each one named and
// "Update anyway" for exactly those, then what the update did. A terminal opened since
// refuses again and joins the list. `refused`: how the line starts ("skipped").
export function TerminalsInside({
  location,
  terminals,
  refused,
}: {
  location: string;
  terminals: TerminalInside[];
  refused: string;
}) {
  const pull = usePullAnyway(location);
  if (pull.data) {
    return (
      <span role="status" className={pull.data.submodules?.error ? "text-bad" : undefined}>
        updated anyway: {pullText(pull.data)}
      </span>
    );
  }
  const again = pull.error instanceof ApiError && pull.error.terminals.length > 0;
  if (pull.error && !again) {
    return <span className="text-bad">not updated: {gitErrorText(pull.error)}</span>;
  }
  // The ones seen before plus any opened since: confirming again covers them all.
  const opened = again ? (pull.error as ApiError).terminals : [];
  const shown = [...terminals, ...opened.filter((n) => !terminals.some((t) => t.id === n.id))];
  return (
    <>
      {refused}: {plural(shown.length, "terminal", "terminals")} open in this checkout
      {again && <span className="text-bad"> · another one opened since; confirm again</span>}
      <TerminalList terminals={shown} className="pl-3" />
      <button
        type="button"
        className="btn-ghost ml-2"
        disabled={pull.isPending}
        title="Fast-forwards this checkout with these terminals open; git still refuses to overwrite uncommitted changes"
        onClick={() => pull.mutate(shown.map((t) => t.id))}
      >
        {pull.isPending ? "Updating…" : "Update anyway"}
      </button>
    </>
  );
}

// Each terminal by its label and folder, and whether its agent works now or waits: the live
// list first, what the refusal said for one gone from it.
export function TerminalList({
  terminals,
  className,
}: {
  terminals: TerminalInside[];
  className?: string;
}) {
  const live = useTerminals().data?.terminals;
  return (
    <ul aria-label="Terminals in this checkout" className={className}>
      {terminals.map((t) => {
        const now = live?.find((l) => l.id === t.id);
        // `working` is false only for an agent that waits on the user.
        const working = now ? (now.agent?.state ?? null) === "working" : t.working;
        const waiting = now ? now.agent?.state === "needs_you" : t.working === false;
        return (
          <li key={t.id}>
            <span className="text-ink">
              {now ? terminalLabel(now) : (t.name ?? HARNESS_LABEL[t.harness])}
            </span>{" "}
            <span className="font-mono">{shortPath(t.cwd)}</span>
            {working && <span className="text-bad"> · working now</span>}
            {waiting && <span> · waiting for you</span>}
          </li>
        );
      })}
    </ul>
  );
}

// A running terminal as a refusal names it.
export const insideOf = (t: TerminalInfo): TerminalInside => ({
  id: t.id,
  name: t.name,
  harness: t.harness,
  cwd: t.cwd,
  working: t.agent?.state ? t.agent.state === "working" : null,
});
