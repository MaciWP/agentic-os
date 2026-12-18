import type { Slot } from "../../../shared/crews.ts";
import { AGENT_HARNESSES } from "../../../shared/harness-capabilities.ts";
import { t } from "../../i18n.ts";
import { LAUNCH_PRESETS } from "../terminals/launch.tsx";
import { HARNESS_LABEL } from "../terminals/queries.ts";

// The agents a crew slot can run on: each harness on its own model, then the launch presets.
export const AGENTS = AGENT_HARNESSES.flatMap((harness) => [
  {
    id: `${harness}::`,
    harness,
    label: t("{harness} · its own model", { harness: HARNESS_LABEL[harness] }),
  },
  ...LAUNCH_PRESETS.filter((p) => p.harness === harness).map((p) => ({
    ...p,
    label: `${HARNESS_LABEL[harness]} · ${p.label}`,
  })),
]);

type Agent = Pick<Slot, "harness" | "model" | "effort">;

// The harness, model and effort one of AGENTS stands for.
export function agentOf(id: string): Agent {
  const a = AGENTS.find((x) => x.id === id);
  const out: Agent = { harness: a?.harness ?? "claude" };
  if (a && "model" in a && a.model) out.model = a.model;
  if (a && "effort" in a) out.effort = a.effort;
  return out;
}

// The choice for a lead's suggestion: the Claude preset with exactly its model and effort, or
// LEAD_CHOICE, which runs Claude on them as given.
export const LEAD_CHOICE = "lead::";
export function suggestedAgent(model?: string, effort?: string): string {
  if (!model && !effort) return "claude::";
  const found = AGENTS.find(
    (a) =>
      a.harness === "claude" &&
      "model" in a &&
      a.model === model &&
      ("effort" in a ? a.effort : undefined) === effort,
  );
  return found?.id ?? LEAD_CHOICE;
}
