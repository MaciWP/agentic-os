import { z } from "zod";

// What the reader's box offers after a "/": Claude Code's own commands that work pasted with
// Enter (measured on 2.1.328), and the skills and custom commands the user can invoke there
// (GET /api/agents/:id/commands).

export type SlashCommand = {
  name: string;
  hint: string;
  // Claude Code's own: it runs when the agent is free, never queued behind a turn.
  builtin?: boolean;
  // The reader does it itself instead of sending it: its own menu for the model and the effort
  // (the session is resumed with them), a card for what `/context` reports.
  native?: "model" | "context";
};

// `/model <id>` and `/effort <level>` are never sent: with an argument they save the value as
// the default for every new session. The reader's menu changes them for this session only.
export const CLAUDE_COMMANDS: readonly SlashCommand[] = [
  { name: "clear", hint: "Start a new conversation", builtin: true },
  { name: "compact", hint: "Summarize the conversation to free context", builtin: true },
  { name: "context", hint: "What fills the context", builtin: true, native: "context" },
  { name: "model", hint: "Choose the model, for this session", builtin: true, native: "model" },
  { name: "effort", hint: "Choose the effort, for this session", builtin: true, native: "model" },
];

export const COMMANDS = { max: 300, name: 80, hint: 160 };
export const AgentCommand = z.object({
  name: z.string().min(1).max(COMMANDS.name),
  hint: z.string().max(COMMANDS.hint),
});
export type AgentCommand = z.infer<typeof AgentCommand>;
export const AgentCommands = z.object({ commands: z.array(AgentCommand).max(COMMANDS.max) });

// The word being written after the "/" when the draft is only that, else undefined: once a
// space follows, the command is chosen and the rest is its argument.
export const slashWord = (draft: string) => /^\/([\w:.-]*)$/.exec(draft)?.[1];

// The commands a word points at: those that start with it, then those that contain it.
export function slashMatches<T extends { name: string }>(all: readonly T[], word: string): T[] {
  const w = word.toLowerCase();
  const starts = all.filter((c) => c.name.toLowerCase().startsWith(w));
  const has = all.filter((c) => !starts.includes(c) && c.name.toLowerCase().includes(w));
  return [...starts, ...has];
}
