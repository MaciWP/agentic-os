import { z } from "zod";

// What the Health page reads: the telemetry's own verdict (`health()`), the slowest calls and
// the clock series behind the charts. The server types its answer against this schema, so a
// field added to `health()` without a place here fails the build.

// The windows of the page's selector: how far back it looks and how wide each chart step is.
export const HEALTH_WINDOWS = {
  "1h": { sinceMs: 3_600_000, stepMin: 5 },
  "24h": { sinceMs: 86_400_000, stepMin: 30 },
  "7d": { sinceMs: 7 * 86_400_000, stepMin: 180 },
} as const;
export const HealthSince = z.enum(["1h", "24h", "7d"]);
export type HealthSince = z.infer<typeof HealthSince>;

const count = z.number().int().nonnegative();
const ms = z.number().nonnegative();

const ErrorGroup = z.object({
  name: z.string(),
  cause: z.string(),
  error: z.string(),
  count,
  last: z.number(),
  // The trace to open with `bin/aos trace <id>`.
  trace: z.string(),
});

const SlowRow = z.object({
  metric: z.string(),
  key: z.string(),
  n: count,
  errors: count,
  p50: ms,
  p95: ms,
  max: ms,
  total: ms,
  trace: z.string().nullable(),
});

// A step of the chart, counted back from the last closed minute, so the steps move with each
// read; the first starts no earlier than the oldest minute stored (`series()` in store.ts).
// `null` is a server that was not running; zero is one that ran with
// nothing to answer. `p95` is null with no request in the step.
const SeriesPoint = z.object({
  at: z.number(),
  requests: count.nullable(),
  errors: count.nullable(),
  p95: ms.nullable(),
});
export type SeriesPoint = z.infer<typeof SeriesPoint>;

export const TelemetryHealth = z.discriminatedUnion("on", [
  // `TELEMETRY=off`: nothing is stored, so there is nothing to judge.
  z.object({ on: z.literal(false) }),
  z.object({
    on: z.literal(true),
    since: HealthSince,
    from: z.number(),
    // The window the p95 and the error groups are compared with; `enough` is false while it
    // holds under a day of data.
    base: z.object({
      from: z.number(),
      to: z.number(),
      days: z.number().nonnegative(),
      wanted: z.number().positive(),
      enough: z.boolean(),
    }),
    newErrors: z.array(ErrorGroup),
    errorBase: z.number().nonnegative(),
    regressions: z.array(
      z.object({
        metric: z.string(),
        key: z.string(),
        now: ms,
        base: ms,
        nNow: count,
        nBase: count,
      }),
    ),
    heaviest: z.array(z.object({ metric: z.string(), key: z.string(), total: ms, n: count })),
    blind: z.array(z.object({ name: z.string(), trace: z.string(), blind: ms, dur: ms })),
    loop: z.object({ p99: ms, worst: ms }).nullable(),
    space: z.object({
      bytes: count,
      perDay: z.number().nullable(),
      steady: z.number().nullable(),
      // The size the oldest evidence is cut to stay under.
      budget: count,
    }),
    slowest: z.array(SlowRow),
    series: z.array(SeriesPoint),
    stepMin: z.number().int().positive(),
  }),
]);
export type TelemetryHealth = z.infer<typeof TelemetryHealth>;
export type TelemetryHealthOn = Extract<TelemetryHealth, { on: true }>;
