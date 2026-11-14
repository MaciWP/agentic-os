import { InlineError } from "../../ui.tsx";
import { gitErrorText, type RepoUpdate, submoduleText } from "../git/queries.ts";
import { TerminalsInside } from "../git/terminals-inside.tsx";

const UPDATE: Record<RepoUpdate["result"], (u: RepoUpdate) => string> = {
  updated: (u) => `advanced ${u.commits} ${u.commits === 1 ? "commit" : "commits"}`,
  up_to_date: () => "up to date",
  skipped: (u) => `skipped: ${u.detail}`,
  failed: (u) => `error: ${u.detail}`,
};

// "Update repos": one line per main checkout, what happened and why.
export function UpdateLines({ items, error }: { items?: RepoUpdate[]; error: Error | null }) {
  if (error)
    return (
      <InlineError className="px-4 pb-2 text-[12px]">
        Could not update the repos: {gitErrorText(error)}
      </InlineError>
    );
  if (!items) return null;
  return (
    <ul aria-label="Update repos result" className="space-y-0.5 px-4 pb-2 text-[12px]">
      {items.map((u) => (
        <li
          key={u.location}
          className={u.result === "failed" || u.submodules?.error ? "text-bad" : "text-ink-2"}
        >
          <span className="font-mono text-ink">{u.label}</span>{" "}
          {u.terminals ? (
            <TerminalsInside location={u.location} terminals={u.terminals} refused="skipped" />
          ) : (
            UPDATE[u.result](u)
          )}
          {submoduleText(u.submodules) && ` · ${submoduleText(u.submodules)}`}
        </li>
      ))}
    </ul>
  );
}
