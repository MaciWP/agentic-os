import { useState } from "react";
import { ticketBranch } from "../../../shared/envs.ts";
import {
  AGENT_HARNESSES,
  type ClaudeModel,
  type Effort,
  HARNESS_CAPABILITIES,
} from "../../../shared/harness-capabilities.ts";
import { t as tr } from "../../i18n.ts";
import { ErrorState, InlineError, SkeletonRows } from "../../ui.tsx";
import { useMemoryDocs } from "../memory/queries.ts";
import {
  createEnv,
  createTerminal,
  HARNESS_LABEL,
  HARNESSES,
  type Harness,
  useEnvs,
  useLaunch,
  useTerminals,
} from "./queries.ts";

export const NEW_ENV = "new";
// Who reviews a PR: an agent, never a shell.
export const REVIEWERS: Exclude<Harness, "shell">[] = [...AGENT_HARNESSES];

// A model and effort to start with, picked by hand; none keeps each CLI's own default, as the
// ticket kickoff does (ADR 0012). Claude takes its CLI's aliases. Codex and Grok keep their
// configured model and change only the effort, and so does Antigravity. FreeHand runs on the
// ChatGPT plan with its own model, or on Claude through an Anthropic API key, billed per token.
export type LaunchPreset = {
  id: string;
  harness: Exclude<Harness, "shell">;
  model?: string;
  effort: Effort;
  label: string;
};
const CLAUDE_PRESETS: [ClaudeModel, Effort][] = [
  ["opus", "high"],
  ["opus", "medium"],
  ["sonnet", "high"],
  ["sonnet", "medium"],
  ["haiku", "medium"],
];
const FREEHAND_PRESETS: [string, string | undefined, Effort][] = [
  ["ChatGPT", undefined, "high"],
  ["ChatGPT", undefined, "medium"],
  ["Claude (API)", "claude", "high"],
  ["Claude (API)", "claude", "medium"],
];
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const LAUNCH_PRESETS: LaunchPreset[] = [
  ...CLAUDE_PRESETS.map(([model, effort]) => ({
    id: `claude:${model}:${effort}`,
    harness: "claude" as const,
    model,
    effort,
    label: `${capital(model)} · ${effort}`,
  })),
  ...(["codex", "grok", "agy"] as const).flatMap((harness) =>
    HARNESS_CAPABILITIES[harness].interactive.map((effort) => ({
      id: `${harness}::${effort}`,
      harness,
      effort,
      label: tr("Its model · {effort}", { effort }),
    })),
  ),
  ...FREEHAND_PRESETS.map(([name, model, effort]) => ({
    id: `freehand:${model ?? ""}:${effort}`,
    harness: "freehand" as const,
    ...(model && { model }),
    effort,
    label: `${name} · ${effort}`,
  })),
];

export type Envs = NonNullable<ReturnType<typeof useEnvs>["data"]>;

// The env made for this ticket, if there is one: same name as the key, or on its branch.
export function defaultLocation(envs: Envs["envs"], ticketKey: string): string {
  const env =
    envs.find((e) => !e.problem && e.name === ticketKey.toLowerCase()) ??
    envs.find((e) => !e.problem && e.branch === ticketKey);
  return env?.locations[0]?.id ?? NEW_ENV;
}

// What the form shows and submits. A refetch can drop the picked env; then it falls back to
// the default instead of showing one place and submitting another.
export function currentLocation(
  picked: string | null,
  envs: Envs,
  others: { id: string }[],
  ticketKey: string,
): string {
  const offered = [
    ...(envs.configured
      ? [NEW_ENV, ...envs.envs.flatMap((e) => e.locations.map((l) => l.id))]
      : []),
    ...others.map((l) => l.id),
  ];
  if (picked !== null && offered.includes(picked)) return picked;
  return envs.configured ? defaultLocation(envs.envs, ticketKey) : (others[0]?.id ?? "app");
}

export function LaunchAgent({ ticketKey }: { ticketKey: string }) {
  const envs = useEnvs();
  const terminals = useTerminals();
  return (
    <section aria-labelledby="launch-title" className="mt-5 rounded-lg border border-line p-4">
      <h2 id="launch-title" className="font-semibold">
        {tr("Launch agent")}
      </h2>
      {envs.isPending ? (
        <SkeletonRows count={2} />
      ) : envs.isError ? (
        <ErrorState error={envs.error} onRetry={() => envs.refetch()} />
      ) : (
        <LaunchForm
          key={ticketKey}
          ticketKey={ticketKey}
          envs={envs.data}
          others={terminals.data?.locations ?? []}
        />
      )}
    </section>
  );
}

function LaunchForm({
  ticketKey,
  envs,
  others,
}: {
  ticketKey: string;
  envs: Envs;
  others: { id: string; label: string }[];
}) {
  const [picked, setLocation] = useState<string | null>(null);
  const location = currentLocation(picked, envs, others, ticketKey);
  const [name, setName] = useState(ticketKey.toLowerCase());
  const [repos, setRepos] = useState<string[]>(envs.repos);
  const saved = useSavedPromptChoice();
  const [presetId, setPreset] = useState("");
  const preset = LAUNCH_PRESETS.find((p) => p.id === presetId);
  const run = useLaunch();
  const { pending, error } = run;
  const creating = envs.configured && location === NEW_ENV;

  const launch = (harness: Harness | null) =>
    run.launch(() =>
      harness
        ? createTerminal(harness, location, {
            ticket: ticketKey,
            savedPrompt: saved.value || undefined,
            ...(preset && { model: preset.model, effort: preset.effort }),
          })
        : createEnv(name, repos, ticketKey),
    );

  return (
    <div className="mt-3 space-y-3">
      {!envs.configured && (
        <p className="text-xs text-ink-2">
          {tr(
            "No environment provider is configured; the agent can only start in the app's directories.",
          )}
        </p>
      )}
      <WhereSelect value={location} onChange={setLocation} envs={envs} others={others} canCreate />

      {creating ? (
        <>
          <label className="block text-xs text-ink-2">
            {tr("Environment name")}
            <input
              className="btn mt-1 w-full font-mono"
              value={name}
              onChange={(e) => setName(e.target.value)}
              spellCheck={false}
            />
          </label>
          <fieldset className="text-xs">
            <legend className="text-ink-2">
              {tr("Repos (branch {branch})", { branch: ticketBranch(ticketKey) })}
            </legend>
            <div className="mt-1 flex flex-wrap gap-3">
              {envs.repos.map((r) => (
                <label key={r} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={repos.includes(r)}
                    onChange={(e) =>
                      setRepos((now) =>
                        e.target.checked ? [...now, r] : now.filter((x) => x !== r),
                      )
                    }
                  />
                  {r}
                </label>
              ))}
            </div>
          </fieldset>
          <button
            type="button"
            className="btn btn-primary"
            disabled={pending || repos.length === 0 || name.length === 0}
            onClick={() => launch(null)}
          >
            {tr("Create environment")}
          </button>
          <p className="text-2xs text-ink-2">
            {tr(
              "Creation runs in a visible terminal; if the provider asks something, you answer there. When it ends, the same window lets you launch the agent; it only starts if the environment appears in the provider's list.",
            )}
          </p>
        </>
      ) : (
        <>
          <SavedPromptPicker choice={saved} />
          <PresetSelect value={presetId} onChange={setPreset} />
          <HarnessButtons
            harnesses={HARNESSES}
            preset={preset}
            pending={pending}
            onLaunch={launch}
          />
        </>
      )}
      {error && <InlineError className="text-xs">{error}</InlineError>}
    </div>
  );
}

const BYPASS_NOTICE = tr(
  "Claude, Codex and Grok start in a mode without permission prompts: they can modify files and run commands directly. The directory does not limit their access to the machine.",
);
// A PR review starts as any agent does: the prompt asks for no change, nothing enforces it.
export const REVIEW_NOTICE = tr(
  "Starts in the repo checkout with the agent’s usual permissions, including bypass. The prompt asks to review the PR without changing or publishing anything, but it does not enforce read-only isolation. For a restricted review, use Consultations in Agents.",
);

// One button per harness that can launch, with a chosen model's limit and what a launched agent
// may do (`notice`), the same wherever an agent is launched.
export function HarnessButtons({
  harnesses,
  preset,
  pending,
  disabled = false,
  onLaunch,
  notice = BYPASS_NOTICE,
}: {
  harnesses: readonly Harness[];
  preset?: (typeof LAUNCH_PRESETS)[number];
  pending: boolean;
  disabled?: boolean;
  onLaunch: (h: Harness) => void;
  notice?: string;
}) {
  return (
    <>
      <div className={`grid gap-1 ${harnesses.length > 3 ? "grid-cols-4" : "grid-cols-3"}`}>
        {harnesses.map((h) => (
          <button
            key={h}
            type="button"
            className="btn justify-center"
            disabled={pending || disabled || (preset !== undefined && preset.harness !== h)}
            onClick={() => onLaunch(h)}
          >
            {HARNESS_LABEL[h]}
          </button>
        ))}
      </div>
      {preset && (
        <p className="text-2xs text-ink-2">
          {tr("With a model chosen, only {name} can launch.", {
            name: HARNESS_LABEL[preset.harness],
          })}
        </p>
      )}
      <p className="text-2xs text-ink-2">{notice}</p>
    </>
  );
}

// Where an agent starts: an env's checkout, or one of the app's own places. `canCreate` offers
// a new env (only for a ticket: it is made on the ticket's branch).
export function WhereSelect({
  value,
  onChange,
  envs,
  others,
  canCreate = false,
  placeholder,
}: {
  value: string;
  onChange: (location: string) => void;
  envs: Envs;
  others: { id: string; label: string }[];
  canCreate?: boolean;
  // Shown while nothing is picked (`value` empty): no place is taken for the user.
  placeholder?: string;
}) {
  return (
    <label className="block text-xs text-ink-2">
      {tr("Where")}
      <select className="btn mt-1 w-full" value={value} onChange={(e) => onChange(e.target.value)}>
        {placeholder && (
          <option value="" disabled>
            {placeholder}
          </option>
        )}
        {envs.configured && canCreate && (
          <option value={NEW_ENV}>{tr("Create new environment…")}</option>
        )}
        {envs.configured &&
          envs.envs.map((e) => (
            <optgroup key={e.name} label={e.problem ? `${e.name}: ${e.problem}` : e.name}>
              {e.locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </optgroup>
          ))}
        <optgroup label={tr("Others")}>
          {others.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </optgroup>
      </select>
    </label>
  );
}

// A model and effort to start with, or each CLI's own.
export function PresetSelect({
  value,
  onChange,
  only,
}: {
  value: string;
  onChange: (id: string) => void;
  // The harnesses whose presets are offered.
  only?: readonly Harness[];
}) {
  return (
    <label className="block text-xs text-ink-2">
      {tr("Model and effort")}
      <select className="btn mt-1 w-full" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{tr("Each CLI's own")}</option>
        {AGENT_HARNESSES.filter((h) => !only || only.includes(h)).map((h) => (
          <optgroup key={h} label={HARNESS_LABEL[h]}>
            {LAUNCH_PRESETS.filter((p) => p.harness === h).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

// A saved prompt adds the user's own instructions to what the agent starts on; a shell
// ignores it. Only ids from the prompts folder are offered, and the server checks again.
// The choice falls back to none when a refetch drops it, so the form never shows one thing
// and submits another.
export function useSavedPromptChoice() {
  const prompts = useMemoryDocs("prompts");
  const [picked, setPicked] = useState("");
  const docs = prompts.data?.docs ?? [];
  const value = docs.some((d) => d.id === picked) ? picked : "";
  return { value, set: setPicked, docs, pending: prompts.isPending, failed: prompts.isError };
}

export function SavedPromptPicker({ choice }: { choice: ReturnType<typeof useSavedPromptChoice> }) {
  return (
    <label className="block text-xs text-ink-2">
      {tr("Saved prompt")}
      <select
        className="btn mt-1 w-full"
        value={choice.value}
        disabled={choice.pending}
        onChange={(e) => choice.set(e.target.value)}
      >
        <option value="">
          {choice.failed ? tr("Could not read the prompts") : tr("None (the default prompt)")}
        </option>
        {choice.docs.map((d) => (
          <option key={d.id} value={d.id}>
            {d.title}
          </option>
        ))}
      </select>
    </label>
  );
}
