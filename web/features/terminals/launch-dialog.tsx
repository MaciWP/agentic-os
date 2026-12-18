import { useState } from "react";
import { t as tr } from "../../i18n.ts";
import { ErrorState, InlineError, Modal, SkeletonRows } from "../../ui.tsx";
import type { LaunchSeed } from "./canvas-launch.ts";
import { NOTE_HARNESSES } from "./canvas-notes.ts";
import {
  currentLocation,
  defaultLocation,
  type Envs,
  HarnessButtons,
  LAUNCH_PRESETS,
  NEW_ENV,
  PresetSelect,
  REVIEW_NOTICE,
  REVIEWERS,
  SavedPromptPicker,
  useSavedPromptChoice,
  WhereSelect,
} from "./launch.tsx";
import {
  createTerminal,
  HARNESSES,
  type Harness,
  type TerminalInfo,
  useEnvs,
  useLaunch,
  useTerminals,
} from "./queries.ts";

// The launch from the Canvas and from ⌘K: a ticket, a PR to review, a place dragged from the
// tree, or (none) a place picked here. A new env is made from the ticket's own page, not here.
// `onStarted`: where the new terminal goes; none opens it as any launch does.
export function LaunchDialog({
  seed,
  onStarted,
  onClose,
}: {
  seed: LaunchSeed;
  onStarted?: (terminal: TerminalInfo) => void;
  onClose: () => void;
}) {
  const envs = useEnvs();
  const terminals = useTerminals();
  return (
    <Modal title={titleOf(seed)} onClose={onClose}>
      <div className="p-4">
        {envs.isPending ? (
          <SkeletonRows count={2} />
        ) : envs.isError ? (
          <ErrorState error={envs.error} onRetry={() => envs.refetch()} />
        ) : (
          <LaunchFields
            seed={seed}
            envs={envs.data}
            others={terminals.data?.locations ?? []}
            onStarted={onStarted}
            onDone={onClose}
          />
        )}
      </div>
    </Modal>
  );
}

const titleOf = (seed: LaunchSeed) =>
  "ticket" in seed
    ? tr("Launch an agent for {ticket}", { ticket: seed.ticket })
    : "pr" in seed
      ? tr("Review {repo}#{number}", { repo: seed.pr.repo, number: seed.pr.number })
      : "location" in seed
        ? tr("Launch in {place}", { place: seed.label })
        : "note" in seed
          ? tr("Launch an agent with this note")
          : tr("Launch an agent");

function LaunchFields({
  seed,
  envs,
  others,
  onStarted,
  onDone,
}: {
  seed: LaunchSeed;
  envs: Envs;
  others: { id: string; label: string }[];
  onStarted?: (terminal: TerminalInfo) => void;
  onDone: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const saved = useSavedPromptChoice();
  const [presetId, setPreset] = useState("");
  const preset = LAUNCH_PRESETS.find((p) => p.id === presetId);
  const run = useLaunch(onStarted);
  const known = [...(envs.configured ? envs.envs.flatMap((e) => e.locations) : []), ...others];
  // A PR is reviewed in its repo's checkout; a dragged place is that place, if it is one this
  // machine knows (its label is the known one, never the drag's). Neither is picked here.
  const fixed =
    "pr" in seed
      ? { id: `repo:${seed.pr.repo}`, label: seed.pr.repo }
      : "location" in seed
        ? (known.find((l) => l.id === seed.location) ?? null)
        : undefined;
  // Otherwise what is picked, or the ticket's own env; never a place nobody chose, as the agent
  // starts without permission prompts. What is shown is what is sent: a pick a refetch dropped
  // falls back.
  const ticket = "ticket" in seed ? seed.ticket : "";
  const current = currentLocation(picked, envs, others, ticket);
  const own = ticket && envs.configured ? defaultLocation(envs.envs, ticket) : NEW_ENV;
  const location =
    fixed?.id ?? (picked !== null && current === picked ? picked : own === NEW_ENV ? "" : own);
  // A note's text is a prompt: only an agent that takes one starts from it.
  const harnesses: readonly Harness[] =
    "pr" in seed ? REVIEWERS : "note" in seed ? NOTE_HARNESSES : HARNESSES;
  const launch = async (h: Harness) => {
    const started = await run.launch(() =>
      createTerminal(h, location, {
        ...("ticket" in seed && { ticket: seed.ticket }),
        ...("pr" in seed && { review: seed.pr }),
        ...(!("note" in seed) && { savedPrompt: saved.value || undefined }),
        ...(preset && { model: preset.model, effort: preset.effort }),
      }),
    );
    if (started) onDone();
  };
  return (
    <div className="space-y-3">
      {fixed === null ? (
        <InlineError className="text-xs">
          {tr("This machine does not know that place: it may have gone since it was dragged.")}
        </InlineError>
      ) : fixed ? (
        <p className="text-xs">
          <span className="text-ink-2">{tr("Where")}</span>{" "}
          <span className="font-mono">{fixed.label}</span>
        </p>
      ) : (
        <WhereSelect
          value={location}
          onChange={setPicked}
          envs={envs}
          others={others}
          placeholder={tr("Pick a place…")}
        />
      )}
      {"note" in seed ? (
        <p className="text-xs text-ink-2">
          {tr("Its first message, once it is free: “{text}”", {
            text: seed.note.text.split("\n")[0] ?? "",
          })}
        </p>
      ) : (
        <SavedPromptPicker choice={saved} />
      )}
      <PresetSelect value={presetId} onChange={setPreset} only={harnesses} />
      <HarnessButtons
        harnesses={harnesses}
        preset={preset}
        pending={run.pending}
        disabled={!location}
        onLaunch={(h) => void launch(h)}
        {...("pr" in seed && { notice: REVIEW_NOTICE })}
      />
      {run.error && <InlineError className="text-xs">{run.error}</InlineError>}
    </div>
  );
}
