import { z } from "zod";
import type { Span } from "./spans.ts";

export type Usage = {
  id: string;
  sessionId: string;
  cwd: string;
  branch: string;
  agent: string;
  skill: string;
  model: string;
  at: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  output: number;
  // A call the advisor tool made inside another call; absent for an ordinary call.
  role?: "advisor";
  // The effort level the call ran at ("high", ...), as Claude's line says; absent when unsaid.
  effort?: string;
};

// context and skill_text: text that entered the prompt; turn: the rules one turn kept;
// nudge: one kind of nudge turn-nudges gave.
type EventKind =
  | "skill"
  | "command"
  | "subagent"
  | "tool"
  | "hook"
  | "context"
  | "skill_text"
  | "turn"
  | "nudge";
type AgentEvent = {
  // The harness that ran it, when a source holds more than one; else the source's.
  harness?: "claude" | "codex" | "grok";
  id: string;
  kind: EventKind;
  sessionId: string;
  cwd: string;
  branch: string;
  agent: string;
  name: string;
  detail: string;
  ms: number | null;
  at: string;
  // The bytes of the text it stands for; absent for none.
  size?: number;
};

// The cost a harness counted for a whole session, to check ours against.
export type CostCheck = {
  sessionId: string;
  startTime: string;
  totalUsd: number;
  models: Record<string, number>;
};

// What a reader gets from new lines: rows to write, usage ids that no longer hold, and the
// harness's own cost counts.
// Spans (agent_spans) come from the Claude and Codex readers only.
export type Parsed = {
  usage: Usage[];
  events: AgentEvent[];
  drop: string[];
  checks: CostCheck[];
  spans?: Span[];
};

const MAX_NAME = 120;

export const clip = (s: string) => s.slice(0, MAX_NAME);
export const n = z.number().int().nonnegative().catch(0);
