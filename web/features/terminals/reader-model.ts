import {
  CLAUDE_MODELS,
  type ClaudeModel,
  type Effort,
  EffortSchema,
} from "../../../shared/harness-capabilities.ts";

// The model and effort a Claude terminal runs with now, for the reader's bar and its menu.

// "claude-opus-5-5" and a launch alias ("opus") as a name; anything else as it comes.
export function modelName(id: string): string {
  const m = /^(?:claude-)?([a-z]+)(?:-(\d+)(?:-(\d{1,2}))?)?(?:-\d{8})?(?:\[.*\])?$/.exec(id);
  if (!m?.[1]) return id;
  const version = m[2] ? ` ${m[2]}${m[3] ? `.${m[3]}` : ""}` : "";
  return `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)}${version}`;
}

// The alias the menu offers for a model id ("claude-opus-5-5" is "opus"); none for a model
// the menu does not list.
export const aliasOf = (id: string | null | undefined): ClaudeModel | undefined =>
  CLAUDE_MODELS.find((alias) => id === alias || id?.startsWith(`claude-${alias}-`));

export type Running = { model: string | null; effort: string | null };
// The last answer says what it ran with; the terminal's row says what it was started with.
// A terminal started after its last answer (a model just picked, a wake) has not answered with
// its row yet, so the row is what the next answer runs with; what the row leaves to the CLI's
// default is taken from the last answer.
export function runningWith(
  row: { model?: string | null; effort?: string | null; startedAt: string },
  said: { model?: string; effort?: string; lastAnswerAt?: string | null } | undefined,
): Running {
  const answered = said?.lastAnswerAt ? Date.parse(said.lastAnswerAt) : Number.NaN;
  const rowFirst = !(answered >= Date.parse(row.startedAt));
  const [a, b] = rowFirst ? [row, said] : [said, row];
  return { model: a?.model ?? b?.model ?? null, effort: a?.effort ?? b?.effort ?? null };
}

export type Pick = { model?: ClaudeModel; effort?: Effort };
// What the menu opens on: the running model and effort, where it lists them.
export const pickOf = (now: Running): Pick => {
  const effort = EffortSchema.safeParse(now.effort);
  return { model: aliasOf(now.model), ...(effort.success ? { effort: effort.data } : {}) };
};
export const samePick = (a: Pick, b: Pick) => a.model === b.model && a.effort === b.effort;
