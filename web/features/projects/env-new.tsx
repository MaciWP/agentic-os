import { type FormEvent, useState } from "react";
import { ENV_NAME, ISSUE_KEY } from "../../../shared/envs.ts";
import { t } from "../../i18n.ts";
import type { useStartJob } from "./env-jobs.ts";

// Why "New environment" cannot start yet, in the words the form shows; null when it can. The
// server checks the same rules: without this the button stayed off, or answered a bare 400.
export function newEnvProblem(key: string, name: string, picked: string[], taken: string[]) {
  if (!key) return t("Enter the ticket key, e.g. ABC-123.");
  if (!ISSUE_KEY.test(key))
    return t("“{key}” is not a ticket key: letters, a hyphen and a number, e.g. ABC-123.", { key });
  if (!name) return t("Enter a name for the environment.");
  if (!ENV_NAME.test(name))
    return t(
      "The name only allows lowercase letters, numbers, dots, hyphens and underscores, and starts with a letter or number.",
    );
  if (taken.includes(name)) return t("There is already an environment “{name}”.", { name });
  if (picked.length === 0) return t("Pick at least one repo.");
  return null;
}

// "New environment": a ticket key is the branch, its lowercase the default name, and the repos
// the profile offers.
export function NewEnvForm({
  repos,
  taken,
  jobs,
}: {
  repos: string[];
  taken: string[];
  jobs: ReturnType<typeof useStartJob>;
}) {
  const [ticket, setTicket] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>(repos);
  const key = ticket.trim().toUpperCase();
  const envName = (name ?? key).trim().toLowerCase();
  const problem = newEnvProblem(key, envName, picked, taken);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!problem && !jobs.pending)
      void jobs.start({ action: "create", name: envName, repos: picked, branch: key });
  };
  return (
    <form onSubmit={submit} aria-label={t("New environment")} className="space-y-2 text-[12px]">
      <div className="flex flex-wrap gap-2">
        <label className="min-w-0 flex-1 basis-40 text-ink-2">
          {t("Ticket (branch feature/<key>)")}
          <input
            className="btn mt-1 w-full font-mono"
            value={ticket}
            maxLength={40}
            spellCheck={false}
            autoCapitalize="characters"
            onChange={(e) => setTicket(e.target.value)}
          />
        </label>
        <label className="min-w-0 flex-1 basis-40 text-ink-2">
          {t("Name")}
          <input
            className="btn mt-1 w-full font-mono"
            value={envName}
            maxLength={63}
            spellCheck={false}
            autoCapitalize="off"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
      </div>
      <fieldset>
        <legend className="text-ink-2">{t("Repos")}</legend>
        <div className="mt-1 flex flex-wrap gap-3">
          {repos.map((r) => (
            <label key={r} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={picked.includes(r)}
                onChange={(e) =>
                  setPicked((now) => (e.target.checked ? [...now, r] : now.filter((x) => x !== r)))
                }
              />
              <span className="font-mono">{r}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <button
        type="submit"
        className="btn btn-primary"
        disabled={Boolean(problem) || jobs.pending}
        aria-describedby="new-env-why"
      >
        {t("Create environment")}
      </button>
      <p id="new-env-why" className="text-ink-2">
        {problem ?? t("Takes a few minutes; progress shows below.")}
      </p>
    </form>
  );
}
