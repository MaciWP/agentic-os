import { z } from "zod";

// How fast the local engine answers, from llama-server's /metrics (Prometheus text, on with
// --metrics): counters that add up from the engine's start. One reading after each answer gives
// that answer's figures (the difference from the reading before) and the session's (the totals).

const NAMES = {
  promptTokens: "llamacpp:prompt_tokens_total",
  promptSeconds: "llamacpp:prompt_seconds_total",
  genTokens: "llamacpp:tokens_predicted_total",
  genSeconds: "llamacpp:tokens_predicted_seconds_total",
  drafted: "llamacpp:spec_decode_num_draft_tokens_total",
  accepted: "llamacpp:spec_decode_num_accepted_tokens_total",
} as const;

const count = z.number().finite().nonnegative();
const Counters = z.object({
  promptTokens: count,
  promptSeconds: count,
  genTokens: count,
  genSeconds: count,
  // Absent without a drafter.
  drafted: count.default(0),
  accepted: count.default(0),
});
export type Counters = z.infer<typeof Counters>;

export type Speed = {
  // Tokens per second writing the answer and reading the prompt; null with nothing measured.
  genTps: number | null;
  promptTps: number | null;
  genTokens: number;
  promptTokens: number;
  // Share of drafted tokens the model kept (MTP or a drafter); null without drafts.
  acceptance: number | null;
};
export type EngineSpeed = { last: Speed | null; session: Speed | null };

// null when a counter the figures need is missing or not a number.
export function parseMetrics(text: string): Counters | null {
  const values = new Map<string, number>();
  for (const line of text.split("\n")) {
    const m = /^(\S+)\s+(\S+)$/.exec(line.trim());
    if (m?.[1] && m[2] && !m[1].startsWith("#")) values.set(m[1], Number(m[2]));
  }
  const raw = Object.fromEntries(Object.entries(NAMES).map(([k, name]) => [k, values.get(name)]));
  const parsed = Counters.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

// What was added since `before`. A counter that went down means a new engine started counting
// from zero, so its totals are all new.
export function since(now: Counters, before: Counters | null): Counters {
  if (!before) return now;
  const keys = Object.keys(NAMES) as (keyof Counters)[];
  if (keys.some((k) => now[k] < before[k])) return now;
  return Object.fromEntries(keys.map((k) => [k, now[k] - before[k]])) as Counters;
}

const rate = (tokens: number, seconds: number) =>
  seconds > 0 && tokens > 0 ? Math.round((tokens / seconds) * 10) / 10 : null;

export function speedOf(c: Counters): Speed {
  return {
    genTps: rate(c.genTokens, c.genSeconds),
    promptTps: rate(c.promptTokens, c.promptSeconds),
    genTokens: c.genTokens,
    promptTokens: c.promptTokens,
    acceptance: c.drafted > 0 ? Math.round((c.accepted / c.drafted) * 1000) / 1000 : null,
  };
}
