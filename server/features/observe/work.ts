import { z } from "zod";
import { MessageRecord, Reservation } from "../../../shared/coordination.ts";
import type { PainReading } from "../../../shared/observe/pain.ts";
import type { ObserveDbs, PainSource, PainWindow } from "./dbs.ts";
import { blocks, type Cut } from "./waits.ts";

// Pains of the user's work between agents (register rows A4 and A5).
//
// A5, failures between agents: messages that never reached their recipient and reservations
// left orphaned by a terminal that is gone. Both statuses are current and store no time of
// their own, so A5 is `live`. A message counts when it was sent in the last 24 h (its body's
// `createdAt`; settled ones leave the ledger later, server/features/coordination/store.ts). An
// orphaned reservation counts whatever its age: until someone releases it, it refuses the
// same path to every other agent (`reserve`, store.ts), so an old one still blocks work.
//
// Project: the recipient terminal's working directory for a message, the reservation's root
// for an orphan; a message to an agent with no terminal here (agent@machine) is "other".
//
// D3, critic rounds per change: critic subagent launches over the sessions that edited files
// (Edit, Write, MultiEdit), per trailing block. Claude only: Codex and Grok have no critic.
// Both counts are agent_events rows; raw transcripts give the same counts (contrast route).
//
// D1, failed checks, and D2, calls to green: test, type, lint and e2e runs as the ingest tags
// them on Claude's Bash tool rows (`check:<kind>`, `check-fail:<kind>`, claude.ts toolDetail;
// a denied or declined run never ran and is skipped). D1 is the share of runs that failed; D2
// the median tool calls in the session from the first failed run of a kind to its next passing
// run (the transcript probe's rule, data/evidence/observability/d-probe.ts). Tags exist only
// from the first tagged row on, so a cut before it has no data and one across it is partial.
// A subagent's rows share its parent's session id: each (session, agent) is its own sequence.
// Rows ingested before the 2026-12-06T12:31Z restart used the old check rules (an unanchored
// pattern, piped failures read as passed): until 2026-12-13T12:31Z, D1 is a floor and D2 may
// close a failure too early. Drop the coverage note then.
//
// A4 ("what is left?") has no measure here: the objectives record covers too few sessions to
// show what is open, and the share of typed asks needs the prompt text, which is never stored.

const DAY = 86_400_000;

// Only what the measure reads, so a stored row from an older shape still counts.
const Sent = MessageRecord.pick({ to: true, status: true, createdAt: true });
const Held = Reservation.pick({ owner: true, status: true, createdAt: true });
type Sent = z.infer<typeof Sent> & { project: string };
type Held = z.infer<typeof Held> & { project: string };
const FAILED: Sent["status"][] = ["failed", "uncertain"];

const Row = z.object({ body: z.string(), place: z.string().nullable() });
export const OTHER_PROJECT = "other";

export type WorkFailures = {
  messages: { count: number; oldestMs: number | null; recipients: number };
  orphans: { count: number; oldestMs: number | null; owners: number };
  // Messages plus orphans per project, largest first.
  byProject: { project: string; value: number }[];
};

// Pure: the failures among the given records, as seen at `now` (epoch ms).
export function workFailures(messages: Sent[], reservations: Held[], now: number): WorkFailures {
  const failed = messages.filter((m) => {
    const at = Date.parse(m.createdAt);
    return FAILED.includes(m.status) && at > now - DAY && at <= now;
  });
  const orphans = reservations.filter(
    (r) => r.status === "orphaned" && Date.parse(r.createdAt) <= now,
  );
  const counts = new Map<string, number>();
  for (const { project } of [...failed, ...orphans])
    counts.set(project, (counts.get(project) ?? 0) + 1);
  const oldest = (ats: string[]) =>
    ats.length ? now - Math.min(...ats.map((a) => Date.parse(a))) : null;
  return {
    messages: {
      count: failed.length,
      oldestMs: oldest(failed.map((m) => m.createdAt)),
      recipients: new Set(failed.map((m) => m.to)).size,
    },
    orphans: {
      count: orphans.length,
      oldestMs: oldest(orphans.map((r) => r.createdAt)),
      owners: new Set(orphans.map((r) => r.owner)).size,
    },
    byProject: [...counts]
      .map(([project, value]) => ({ project, value }))
      .sort((a, b) => b.value - a.value || a.project.localeCompare(b.project)),
  };
}

const HOUR = 3_600_000;
const age = (ms: number | null) =>
  ms === null
    ? ""
    : ms >= DAY
      ? `${Math.floor(ms / DAY)} d`
      : ms >= HOUR
        ? `${Math.floor(ms / HOUR)} h`
        : `${Math.floor(ms / 60_000)} min`;

export function a5Reading(f: WorkFailures, now: number): PainReading {
  const total = f.messages.count + f.orphans.count;
  const parts = [
    `${f.messages.count} undelivered messages from the last 24 h` +
      (f.messages.count
        ? ` to ${f.messages.recipients} agents, oldest ${age(f.messages.oldestMs)}`
        : ""),
    `${f.orphans.count} orphaned reservations` +
      (f.orphans.count
        ? ` from ${f.orphans.owners} terminals, oldest ${age(f.orphans.oldestMs)}`
        : ""),
  ];
  return {
    id: "A5",
    title: "Failures between agents",
    kind: "live",
    at: new Date(now).toISOString(),
    since: null,
    value: total,
    unit: "count",
    previous: null,
    better: "lower",
    series: [],
    verdict: total === 0 ? "ok" : "bad",
    action:
      f.orphans.count > 0
        ? "Release the orphaned reservations (bin/aos reservations); resend what did not arrive"
        : "Resend the undelivered messages to a running agent",
    coverage: `${parts.join("; ")}. Room copies included.`,
    harnesses: ["claude", "codex", "grok"],
    byProject: f.byProject.map((p) => ({ ...p, previous: null })),
  };
}

function rows<T>(dbs: ObserveDbs, sql: string, schema: z.ZodType<T>): (T & { project: string })[] {
  return dbs.app
    .query<{ body: string; place: string | null }, []>(sql)
    .all()
    .map((raw) => {
      const r = Row.parse(raw);
      const project = r.place ? dbs.projectOf(r.place) : OTHER_PROJECT;
      return { ...schema.parse(JSON.parse(r.body)), project };
    });
}

const Event = z.object({
  session_id: z.string(),
  place_id: z.number().int(),
  name: z.string(),
  at: z.string(),
});
type Event = z.infer<typeof Event>;
const EDITS = new Set(["Edit", "Write", "MultiEdit"]);
const round1 = (n: number) => Math.round(n * 10) / 10;

export type CriticRounds = { critics: number; edited: number; perChange: number | null };

// Pure: critic launches and edited sessions among events stamped inside the cut.
export function criticRounds(events: (Event & { project?: string })[], c: Cut): CriticRounds {
  const inside = events.filter((e) => {
    const at = Date.parse(e.at);
    return at > c.from && at <= c.to;
  });
  const critics = inside.filter((e) => e.name === "critic").length;
  const edited = new Set(inside.filter((e) => EDITS.has(e.name)).map((e) => e.session_id)).size;
  return { critics, edited, perChange: edited ? round1(critics / edited) : null };
}

export function d3Reading(events: (Event & { project: string })[], w: PainWindow): PainReading {
  const cuts = blocks(w);
  const per = cuts.map((c) => criticRounds(events, c));
  const cur = per[per.length - 1] as CriticRounds;
  const prev = per[per.length - 2] as CriticRounds;
  const last = cuts[cuts.length - 1] as Cut;
  // A session belongs to the project of its first edit in the cut.
  const sessionProject = new Map<string, string>();
  for (const e of events)
    if (EDITS.has(e.name) && !sessionProject.has(e.session_id) && Date.parse(e.at) > last.from)
      sessionProject.set(e.session_id, e.project);
  const projects = [...new Set(sessionProject.values())];
  const ofProject = (p: string, c: Cut | undefined) =>
    c
      ? criticRounds(
          events.filter((e) => sessionProject.get(e.session_id) === p),
          c,
        ).perChange
      : null;
  return {
    id: "D3",
    title: "Critic rounds per change",
    kind: "historical",
    at: new Date(w.until).toISOString(),
    since: new Date(w.since).toISOString(),
    value: cur.perChange,
    unit: "count",
    previous: prev.perChange,
    better: "lower",
    series: per.map((r, i) => ({
      weekStart: new Date((cuts[i] as Cut).from).toISOString(),
      value: r.perChange,
    })),
    verdict: "unknown",
    action: "Many rounds per change: settle the plan before building, or split the change",
    coverage: `${cur.critics} critic launches over ${cur.edited} sessions that edited files. No target yet.`,
    harnesses: ["claude"],
    byProject: projects
      .map((project) => ({
        project,
        value: ofProject(project, last),
        previous: ofProject(project, cuts[cuts.length - 2]),
      }))
      .sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.project.localeCompare(b.project)),
  };
}

function criticEvents(dbs: ObserveDbs, from: number, until: number) {
  return dbs.app
    .query<unknown, [string, string]>(
      `SELECT session_id, place_id, name, at FROM agent_events
        WHERE harness = 'claude' AND at > ? AND at <= ?
          AND ((kind = 'subagent' AND name = 'critic')
            OR (kind = 'tool' AND name IN ('Edit', 'Write', 'MultiEdit')))`,
    )
    .all(new Date(from).toISOString(), new Date(until).toISOString())
    .map((r) => {
      const e = Event.parse(r);
      return { ...e, project: dbs.placeProject.get(e.place_id) ?? OTHER_PROJECT };
    });
}

const Tool = z.object({
  session_id: z.string(),
  agent: z.string(),
  place_id: z.number().int(),
  detail: z.string(),
  at: z.string(),
});
type Tool = z.infer<typeof Tool> & { project: string };
const RUN = /^check(-fail)?:([a-z0-9-]+)$/;

export type Checks = {
  runs: number;
  failed: number;
  rerun: number;
  neverGreen: number;
  failedShare: number | null;
  callsToGreen: number | null;
};

// Pure: check outcomes among tool rows stamped inside the cut, each sequence in time order.
export function checkOutcomes(tools: Tool[], c: Cut): Checks {
  const sessions = new Map<string, Tool[]>();
  for (const t of tools) {
    const at = Date.parse(t.at);
    if (at <= c.from || at > c.to) continue;
    const key = `${t.session_id} ${t.agent}`;
    const rows = sessions.get(key);
    if (rows) rows.push(t);
    else sessions.set(key, [t]);
  }
  let runs = 0;
  let failed = 0;
  let rerun = 0;
  let neverGreen = 0;
  const toGreen: number[] = [];
  for (const rows of sessions.values()) {
    rows.sort((a, b) => a.at.localeCompare(b.at));
    const firstFail = new Map<string, number>();
    const awaiting = new Map<string, number>();
    rows.forEach((t, i) => {
      const m = RUN.exec(t.detail);
      const kind = m?.[2];
      if (!kind) return;
      const fail = Boolean(m[1]);
      runs++;
      rerun += awaiting.get(kind) ?? 0;
      awaiting.set(kind, fail ? 1 : 0);
      if (fail) {
        failed++;
        if (!firstFail.has(kind)) firstFail.set(kind, i);
      } else if (firstFail.has(kind)) {
        toGreen.push(i - (firstFail.get(kind) as number));
        firstFail.delete(kind);
      }
    });
    neverGreen += firstFail.size;
  }
  toGreen.sort((a, b) => a - b);
  // Upper median, as the transcript probe computed the R0 figure it is compared with.
  return {
    runs,
    failed,
    rerun,
    neverGreen,
    failedShare: runs ? round1((failed / runs) * 100) : null,
    callsToGreen: toGreen.length ? (toGreen[Math.floor(toGreen.length / 2)] as number) : null,
  };
}

// D1 and D2 from the tool rows of the sessions that ran a check, and the first tagged row.
export function checkReadings(
  tools: Tool[],
  tagsFrom: number | null,
  w: PainWindow,
): PainReading[] {
  const cuts = blocks(w);
  // A cut that ends before the first tag has no data, never zero failures.
  const per = cuts.map((c) =>
    tagsFrom === null || c.to <= tagsFrom ? null : checkOutcomes(tools, c),
  );
  const last = cuts[cuts.length - 1] as Cut;
  const prevCut = cuts[cuts.length - 2] as Cut;
  const cur = per[per.length - 1] ?? null;
  const since = tagsFrom === null ? null : new Date(tagsFrom).toISOString().slice(0, 16);
  // No figure (plan G6): before any tag, or at a cut that ends before the first one.
  const notComparable =
    tagsFrom === null
      ? "no tagged check yet; first figure due at the first tagged run"
      : cur === null
        ? `counting since ${new Date(tagsFrom).toISOString()}; first figure due ${new Date(tagsFrom).toISOString()}`
        : prevCut.from < tagsFrom
          ? `check tags start ${since}Z: the window before ${last.from < tagsFrom ? "and this week are" : "are"} not fully covered`
          : undefined;
  // A session belongs to the project of its first check in the last cut, as in D3.
  const sessionProject = new Map<string, string>();
  for (const t of tools)
    if (RUN.test(t.detail) && Date.parse(t.at) > last.from && !sessionProject.has(t.session_id))
      sessionProject.set(t.session_id, t.project);
  const projects = [...new Set(sessionProject.values())];
  const byProject = (pick: (k: Checks) => number | null) =>
    projects
      .map((project) => {
        const mine = tools.filter((t) => sessionProject.get(t.session_id) === project);
        const at = (c: Cut, k: Checks | null) => (k === null ? null : pick(checkOutcomes(mine, c)));
        return {
          project,
          value: at(last, cur),
          previous: at(prevCut, per[per.length - 2] ?? null),
        };
      })
      .sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.project.localeCompare(b.project));
  const base = (pick: (k: Checks) => number | null) => ({
    kind: "historical" as const,
    at: new Date(w.until).toISOString(),
    since: new Date(w.since).toISOString(),
    value: cur === null ? null : pick(cur),
    previous: per.length > 1 && per[per.length - 2] ? pick(per[per.length - 2] as Checks) : null,
    better: "lower" as const,
    series: per.map((k, i) => ({
      weekStart: new Date((cuts[i] as Cut).from).toISOString(),
      value: k === null ? null : pick(k),
    })),
    verdict: "unknown" as const,
    harnesses: ["claude" as const],
    byProject: byProject(pick),
    ...(notComparable ? { notComparable } : {}),
  });
  const head =
    since === null
      ? "No tagged check yet."
      : cur === null
        ? `No tagged check in the window (tags since ${since}Z).`
        : `${cur.failed} of ${cur.runs} test/type/lint/e2e runs failed; ${cur.rerun} re-run, ${cur.neverGreen} never green in the window. Tags since ${since}Z; correct rules (anchored, piped failures) since the 2026-12-06T12:31Z restart; a floor until 2026-12-13T12:31Z.`;
  return [
    {
      id: "D1",
      title: "Failed checks",
      unit: "%",
      action:
        "Many failed runs: run the narrow check while editing, and read the error before re-running",
      coverage: `${head} No target yet.`,
      ...base((k) => k.failedShare),
    },
    {
      id: "D2",
      title: "Calls to green after a failed check",
      unit: "count",
      action: "Long roads to green: fix the cause the first failure names before running again",
      coverage: `${head} Median tool calls from a kind's first failed run to its next passing run. No target yet.`,
      ...base((k) => k.callsToGreen),
    },
  ];
}

function checkTools(dbs: ObserveDbs, from: number, until: number): Tool[] {
  const range = [new Date(from).toISOString(), new Date(until).toISOString()] as const;
  return dbs.app
    .query<unknown, [string, string, string, string]>(
      `SELECT session_id, agent, place_id, detail, at FROM agent_events
        WHERE harness = 'claude' AND kind = 'tool' AND at > ? AND at <= ?
          AND session_id IN (SELECT session_id FROM agent_events
            WHERE harness = 'claude' AND kind = 'tool' AND detail LIKE 'check%' AND at > ? AND at <= ?)
        ORDER BY session_id, at, id`,
    )
    .all(...range, ...range)
    .map((r) => {
      const t = Tool.parse(r);
      return { ...t, project: dbs.placeProject.get(t.place_id) ?? OTHER_PROJECT };
    });
}

function firstTag(dbs: ObserveDbs): number | null {
  const r = z.object({ at: z.string().nullable() }).parse(
    dbs.app
      .query(
        `SELECT min(at) AS at FROM agent_events
            WHERE harness = 'claude' AND kind = 'tool' AND detail LIKE 'check%'`,
      )
      .get(),
  );
  return r.at === null ? null : Date.parse(r.at);
}

export const pains: PainSource = (dbs, window: PainWindow) => {
  const messages = rows(
    dbs,
    `SELECT m.body, t.cwd AS place FROM coordination_records m
       LEFT JOIN terminal_sessions t ON t.id = json_extract(m.body,'$.to')
       WHERE m.kind='message' AND json_extract(m.body,'$.status') IN ('failed','uncertain')`,
    Sent,
  );
  const reservations = rows(
    dbs,
    `SELECT body, json_extract(body,'$.root') AS place FROM coordination_reservations
       WHERE json_extract(body,'$.status')='orphaned'`,
    Held,
  );
  const first = blocks(window)[0] as Cut;
  return [
    a5Reading(workFailures(messages, reservations, window.now), window.now),
    d3Reading(criticEvents(dbs, first.from, window.until), window),
    ...checkReadings(checkTools(dbs, first.from, window.until), firstTag(dbs), window),
  ];
};
