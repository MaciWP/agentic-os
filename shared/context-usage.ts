import { z } from "zod";

// What fills a Claude session's context, as its own `/context` reports it: the reader draws it
// as a card instead of showing the terminal. Figures stay as Claude words them ("49.2k").
const CONTEXT_USAGE = { rows: 24, name: 80, figure: 24 };
const Figure = z.string().min(1).max(CONTEXT_USAGE.figure);
export const ContextUsage = z.object({
  // When Claude wrote the report: a newer one has another time.
  at: z.string().max(40),
  model: z.string().max(200).optional(),
  used: Figure,
  total: Figure,
  percent: z.number().min(0).max(100),
  rows: z
    .array(
      z.object({
        name: z.string().min(1).max(CONTEXT_USAGE.name),
        tokens: Figure,
        percent: z.number().min(0).max(100),
      }),
    )
    .min(1)
    .max(CONTEXT_USAGE.rows),
});
export type ContextUsage = z.infer<typeof ContextUsage>;
