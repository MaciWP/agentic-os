import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { PainReading } from "../../../shared/observe/pain.ts";
import { BACKFILL_DAYS } from "../usage/ingest.ts";
import type { ObserveDbs, PainSource, PainWindow } from "./dbs.ts";

// A2: agents stopped waiting on the user. Two kinds of wait, both from agent_spans
// (server/features/usage/spans.ts), main conversations only (subagents share the parent's
// session id and never ask the user):
// - answer: a question, plan or permission the user answered or declined, from the ask to the
//   answer. Hook denials and interrupted asks are not waits.
// - review: a turn that finished, to the user's next typed prompt in that session. Turns started
//   by another agent or by the harness do not count as the user's; an interrupted turn writes no
//   turn_duration line, so a turn that follows one (n1 > 0) gives no gap.
// A wait belongs to the window its end falls in, on the event's own timestamp. Waits over
// NIGHT_MS are nights or days away: counted apart, never in the hours.

const MINUTE = 60_000;
export const LONG_MS = 15 * MINUTE;
export const NIGHT_MS = 4 * 60 * MINUTE;
const WEEKS = 5;
// Hours a 7-day window may hold before the verdict turns. Chosen on the R0 figures (DECISIONS.md).
const ANSWER_HOURS = { watch: 4, bad: 12 };
const REVIEW_HOURS = { watch: 12, bad: 30 };

export type SpanRow = {
  harness: string;
  id: string;
  sessionId: string;
  agentId: string;
  kind: string;
  startedAt: number;
  endedAt: number | null;
  outcome: string;
  starter: string;
  n1: number | null;
  n2: number | null;
  project: string;
};

export type Cut = { from: number; to: number };
type Wait = { ms: number; project: string };

const inCut = (at: number, c: Cut) => at > c.from && at <= c.to;
const ANSWERED = new Set(["answered", "declined"]);
const ASKS = ["wait_question", "wait_plan"];

// Questions and plans of main conversations (transcripts), or `kinds` of them.
export function answerWaits(rows: SpanRow[], c: Cut, kinds = ASKS): Wait[] {
  return rows.flatMap((r) =>
    kinds.includes(r.kind) &&
    !r.agentId &&
    ANSWERED.has(r.outcome) &&
    r.endedAt !== null &&
    inCut(r.endedAt, c)
      ? [{ ms: Math.max(0, r.endedAt - r.startedAt), project: r.project }]
      : [],
  );
}

// Permissions (asks.ts, since migration 020), subagents' too: their dialog waits on the user as
// well. "terminal": Claude left its dialog after it showed, answered in the terminal.
const PERMITTED = new Set(["answered", "declined", "terminal"]);
export function permitWaits(rows: SpanRow[], c: Cut): Wait[] {
  return rows.flatMap((r) =>
    r.kind === "wait_permit" &&
    PERMITTED.has(r.outcome) &&
    r.endedAt !== null &&
    inCut(r.endedAt, c)
      ? [{ ms: Math.max(0, r.endedAt - r.startedAt), project: r.project }]
      : [],
  );
}

export function reviewWaits(rows: SpanRow[], c: Cut): Wait[] {
  const sessions = new Map<string, SpanRow[]>();
  for (const r of rows) {
    if (r.kind !== "turn" || r.agentId || r.endedAt === null) continue;
    const key = `${r.harness}\0${r.sessionId}`;
    sessions.set(key, [...(sessions.get(key) ?? []), r]);
  }
  const out: Wait[] = [];
  for (const turns of sessions.values()) {
    turns.sort((a, b) => a.startedAt - b.startedAt);
    turns.forEach((t, i) => {
      const prev = turns[i - 1];
      // After an interrupted turn the gap holds the agent's work, not a wait: left out.
      if (!prev?.endedAt || t.starter !== "user" || (t.n1 ?? 0) > 0 || !inCut(t.startedAt, c))
        return;
      const ms = t.startedAt - prev.endedAt;
      // A prompt typed while the turn before still ran is no wait.
      if (ms > 0) out.push({ ms, project: t.project });
    });
  }
  return out;
}

export type WaitStats = {
  count: number;
  medianS: number | null;
  p90S: number | null;
  // Sum of the waits under NIGHT_MS.
  hours: number;
  long: number;
  nights: number;
};

const quantile = (sorted: number[], q: number) =>
  sorted.length
    ? (sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? null)
    : null;
const round1 = (x: number) => Math.round(x * 10) / 10;

export function statsOf(waits: Wait[]): WaitStats {
  const ms = waits.map((w) => w.ms).sort((a, b) => a - b);
  // The lower median, so the figure is one real wait.
  const median = ms.length ? (ms[Math.floor((ms.length - 1) / 2)] ?? null) : null;
  const p90 = quantile(ms, 0.9);
  const day = ms.filter((x) => x < NIGHT_MS);
  return {
    count: ms.length,
    medianS: median === null ? null : Math.round(median / 1000),
    p90S: p90 === null ? null : Math.round(p90 / 1000),
    hours: round1(day.reduce((a, b) => a + b, 0) / 3_600_000),
    long: ms.filter((x) => x > LONG_MS).length,
    nights: ms.length - day.length,
  };
}

// Trailing blocks as long as the window, oldest first (the system.ts rule, until PainWindow
// carries the quota weeks).
export function blocks(w: PainWindow, n = WEEKS): Cut[] {
  const span = w.until - w.since;
  return Array.from({ length: n }, (_, i) => {
    const to = w.until - (n - 1 - i) * span;
    return { from: to - span, to };
  });
}

const Row = z.object({
  harness: z.string(),
  id: z.string(),
  session_id: z.string(),
  agent_id: z.string(),
  kind: z.string(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  outcome: z.string(),
  starter: z.string(),
  n1: z.number().nullable(),
  n2: z.number().nullable(),
  cwd: z.string().nullable(),
  branch: z.string().nullable(),
});

// Before the server applies migration 020 the readings exist, with no figure and this reason.
export const NO_SPANS =
  "agent_spans does not exist yet: the server creates it (migration 020) on its next restart";
export const withoutSpans = (r: PainReading): PainReading => ({
  ...r,
  series: [],
  byProject: null,
  coverage: NO_SPANS,
});

// Until migration 020 applies, the readings r0-datos.ts measured once from the transcripts at
// its cut, beside the database (data/). Missing or unreadable: no figure, NO_SPANS says why.
export const MEASURED_ONCE = "evidence/observability/datos-r0-readings.json";
export function measuredOnce(dbs: ObserveDbs): PainReading[] {
  const path = join(dirname(dbs.app.filename), MEASURED_ONCE);
  if (!dbs.app.filename || dbs.app.filename === ":memory:" || !existsSync(path)) return [];
  try {
    return z.array(PainReading).parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return [];
  }
}
export const orMeasuredOnce = (dbs: ObserveDbs, readings: PainReading[], until: number) => {
  const once = measuredOnce(dbs);
  return readings.map((r) => {
    // A figure measured after the run's cut would read the future: none for that cut.
    const o = once.find((x) => x.id === r.id && Date.parse(x.at) <= until);
    // Another cut than the run's: the report lets it through only as not comparable.
    return o
      ? {
          ...o,
          notComparable: `measured once at ${o.at} from the transcripts; migration 020 not applied yet`,
        }
      : withoutSpans(r);
  });
};

export const hasSpans = (dbs: ObserveDbs) =>
  dbs.app
    .query<{ n: number }, []>(
      "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'agent_spans'",
    )
    .get()?.n === 1;

// Spans that start by `to` and end after `from` (or are open), with their project. Rows stamped
// after `to` are not read, so a cut gives the same figures on every run.
export function spanRows(dbs: ObserveDbs, from: number, to: number, kinds: string[]): SpanRow[] {
  const iso = (ms: number) => new Date(ms).toISOString();
  return dbs.app
    .query<unknown, string[]>(
      `SELECT s.harness, s.id, s.session_id, s.agent_id, s.kind, s.started_at, s.ended_at,
              s.outcome, s.starter, s.n1, s.n2, p.cwd, p.branch
         FROM agent_spans s LEFT JOIN agent_places p ON p.id = s.place_id
        WHERE s.started_at <= ? AND (s.ended_at IS NULL OR s.ended_at > ?)
          AND s.kind IN (${kinds.map(() => "?").join(",")})`,
    )
    .all(iso(to), iso(from), ...kinds)
    .map((raw) => {
      const r = Row.parse(raw);
      const ended = r.ended_at === null ? null : Date.parse(r.ended_at);
      return {
        harness: r.harness,
        id: r.id,
        sessionId: r.session_id,
        agentId: r.agent_id,
        kind: r.kind,
        startedAt: Date.parse(r.started_at),
        // A span that ended after the cut is open at the cut.
        endedAt: ended !== null && ended <= to ? ended : null,
        outcome: r.outcome,
        starter: r.starter,
        n1: r.n1,
        n2: r.n2,
        project: r.cwd === null ? "" : dbs.projectOf(r.cwd, r.branch ?? ""),
      };
    });
}

function byProject(now: Wait[], before: Wait[]) {
  const hours = (ws: Wait[], p: string) =>
    round1(
      ws.filter((w) => w.project === p && w.ms < NIGHT_MS).reduce((a, w) => a + w.ms, 0) /
        3_600_000,
    );
  const projects = [...new Set(now.map((w) => w.project))].filter(Boolean);
  return projects
    .map((project) => ({ project, value: hours(now, project), previous: hours(before, project) }))
    .sort((a, b) => b.value - a.value);
}

const verdictOf = (hours: number, t: { watch: number; bad: number }) =>
  hours >= t.bad ? "bad" : hours >= t.watch ? "watch" : "ok";

const describe = (s: WaitStats) =>
  `${s.count} waits, median ${s.medianS ?? "-"} s, p90 ${s.p90S ?? "-"} s, ${s.long} over 15 min, ${s.nights} over 4 h (left out of the hours)`;

// The A2 readings from rows already read, so the R0 script and the page share one rule.
export function waitReadings(rows: SpanRow[], w: PainWindow): PainReading[] {
  const cuts = blocks(w);
  const cur = cuts[cuts.length - 1] as Cut;
  const prev = cuts[cuts.length - 2] as Cut;
  const at = new Date(w.until).toISOString();
  const since = new Date(w.since).toISOString();
  const reading = (
    measure: (rows: SpanRow[], c: Cut) => Wait[],
    t: { watch: number; bad: number },
    text: { id: string; title: string; action: string; coverage: (cur: Cut) => string },
  ): PainReading => {
    const per = cuts.map((c) => statsOf(measure(rows, c)));
    const now = per[per.length - 1] as WaitStats;
    const before = per[per.length - 2] as WaitStats;
    return {
      id: text.id,
      title: text.title,
      kind: "historical",
      at,
      since,
      value: now.count ? now.hours : null,
      unit: "h",
      previous: before.count ? before.hours : null,
      better: "lower",
      series: per.map((s, i) => ({
        weekStart: new Date((cuts[i] as Cut).from).toISOString(),
        value: s.count ? s.hours : null,
      })),
      verdict: now.count ? verdictOf(now.hours, t) : "unknown",
      action: text.action,
      coverage: `${describe(now)}. ${text.coverage(cur)}`,
      harnesses: ["claude"],
      byProject: byProject(measure(rows, cur), measure(rows, prev)),
    };
  };
  return [
    reading(answerWaits, ANSWER_HOURS, {
      id: "A2a",
      title: "Agents waiting for your answer",
      action: "Answer first the agent that has waited longest (/agents, Te preguntan)",
      coverage: (c) => {
        const kind = (k: string) => {
          const s = statsOf(answerWaits(rows, c, [k]));
          return `${s.count} (median ${s.medianS ?? "-"} s)`;
        };
        return `Questions ${kind("wait_question")}, plans ${kind("wait_plan")}; from Claude transcripts, answered or declined; hook denials and interrupted asks left out`;
      },
    }),
    reading(reviewWaits, REVIEW_HOURS, {
      id: "A2b",
      title: "Finished turns waiting for your next prompt",
      action: "Read the finished agents before starting new ones (/agents, sin abrir)",
      coverage: () =>
        "Claude main sessions; only turns followed by a prompt you typed; the gap after an interrupted turn is left out",
    }),
    reading(permitWaits, ANSWER_HOURS, {
      id: "A2c",
      title: "Agents waiting for a permission",
      action: "Answer the permission cards first, or allow the rule that keeps asking",
      coverage: () =>
        "Claude permission dialogs held by the ask hook, subagents included; stored since migration 020, so earlier weeks show no data",
    }),
  ];
}

// Until the backfill has reread the older transcripts, the weeks before hold only what the
// ingest wrote since migration 020. The cursor file stays at left 0 once it is done.
const Cursor = z.looseObject({ startedAt: z.string(), left: z.number() });
export function backfillGap(dbs: ObserveDbs, w: PainWindow): string | undefined {
  if (dbs.backfill === null || dbs.backfill === undefined)
    return "older transcripts not reread yet (the span backfill has not started)";
  const c = Cursor.safeParse(dbs.backfill);
  if (!c.success) return "the span backfill cursor is unreadable";
  if (c.data.left > 0)
    return `older transcripts still being reread (${Math.ceil(c.data.left / 1048576)} MiB left)`;
  // The backfill rereads only files written in the BACKFILL_DAYS before it started.
  const reach = Date.parse(c.data.startedAt) - BACKFILL_DAYS * 86_400_000;
  if ((blocks(w).at(-2) as Cut).from < reach)
    return `the window before is older than the span backfill reaches (${BACKFILL_DAYS} days before ${c.data.startedAt.slice(0, 10)})`;
  return undefined;
}

// Permissions exist only from the first one asks.ts stored: a window before it is not comparable.
function permitGap(dbs: ObserveDbs, w: PainWindow): string | undefined {
  const first = dbs.app
    .query<{ at: string | null }, []>(
      "SELECT min(started_at) AS at FROM agent_spans WHERE kind = 'wait_permit'",
    )
    .get()?.at;
  const prev = blocks(w).at(-2) as Cut;
  if (!first) return "no permission stored yet";
  return Date.parse(first) > prev.from
    ? `permissions stored since ${first.slice(0, 10)}`
    : undefined;
}

export const pains: PainSource = (dbs, w) => {
  if (!hasSpans(dbs)) return orMeasuredOnce(dbs, waitReadings([], w), w.until);
  const from = blocks(w)[0]?.from ?? w.since;
  const gap = backfillGap(dbs, w);
  return waitReadings(
    spanRows(dbs, from - NIGHT_MS, w.until, ["turn", ...ASKS, "wait_permit"]),
    w,
  ).map((r) => {
    const why = r.id === "A2c" ? permitGap(dbs, w) : gap;
    return why ? { ...r, notComparable: why } : r;
  });
};
