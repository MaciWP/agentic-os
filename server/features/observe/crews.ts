import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CrewRecord, RoomPost } from "../../../shared/crews.ts";
import type { PainReading } from "../../../shared/observe/pain.ts";
import { readJson } from "../../json-file.ts";
import type { ObserveDbs, PainSource, PainWindow } from "./dbs.ts";
import { blocks, type Cut, hasSpans, spanRows } from "./waits.ts";

// Pains of crews (ADR 0017), the baseline for any change to how a crew shares work
// (register rows D9 to D12; D4-D8 name plan 010 work items). All four are historical: rows
// stamped after the cut are not read.
//
// D9, members idle while their crew works: from the Claude turns (agent_spans, kind `turn`) of
// each seat's sessions (`SlotRecord.sessions`). A minute is active when any seat of the crew
// has a turn in it; minutes while a card waits on the user (a proposal with no decision yet)
// are left out, since then the crew waits on the user, not on itself. The figure is idle member
// minutes over member minutes, the lead excluded. A turn counts for TURN_CAP at most: the
// longer ones run across nights and waits (Monitor, the Mac asleep, a quota stop), and on the
// 12-07 crews the cap moves D10 from 77 % to 63 %, the lowest of the rules tried.
//
// D10, crew idle minutes the lead was busy: among the active minutes with at least half the
// members idle, the share in which the lead had a turn. High means the members wait on the lead.
//
// D11, turns for a shared resource: room posts that negotiate who runs e2e or pytest next, per
// 100 posts. D12, replies that crossed an earlier report: a reply that says the work is already
// done and cites the author's own post written before the post it answers, per 100 posts.
// D11 and D12 are text patterns: their precision comes from a hand-labelled sample frozen in
// data/observe/crew-gold.json (post id → true or false), never retuned after the labels.
// Readings carry counters only, never the posts' text.

const MINUTE = 60_000;
export const TURN_CAP = 30 * MINUTE;
const round1 = (x: number) => Math.round(x * 10) / 10;

export const TURN =
  /\bslot\b|turno de (pytest|e2e)|pytest turn|\bturn [0-9a-f]{8}\b|e2e slot|turno de e2e/i;
export const ALREADY = /\balready\b|ya est[aá]|crossed|se cruz/i;
const POST_ID = /\b[0-9a-f]{8}\b/g;

export type Seat = { role: string; lead: boolean; sessions: string[] };
export type Turn = { sessionId: string; startedAt: number; endedAt: number | null };
export type Span = { from: number; to: number | null };

export type Idle = {
  activeMinutes: number;
  memberMinutes: number;
  idleMemberMinutes: number;
  halfIdleMinutes: number;
  halfIdleLeadBusy: number;
};
const NO_IDLE: Idle = {
  activeMinutes: 0,
  memberMinutes: 0,
  idleMemberMinutes: 0,
  halfIdleMinutes: 0,
  halfIdleLeadBusy: 0,
};

// The minutes (epoch ms / 60 000) a span covers inside the cut; an open span runs to the cut.
function minutesOf(from: number, to: number | null, c: Cut, into: Set<number>) {
  const a = Math.max(from, c.from);
  const b = Math.min(to ?? c.to, c.to);
  if (b <= a) return;
  for (let m = Math.floor(a / MINUTE); m <= Math.floor((b - 1) / MINUTE); m++) into.add(m);
}

// Pure: one crew's idle minutes inside the cut.
export function crewIdle(seats: Seat[], turns: Turn[], cards: Span[], c: Cut): Idle {
  const roleOf = new Map<string, string>();
  for (const s of seats) for (const id of s.sessions) roleOf.set(id, s.role);
  const busy = new Map<string, Set<number>>(seats.map((s) => [s.role, new Set()]));
  for (const t of turns) {
    const role = roleOf.get(t.sessionId);
    const end = Math.min(t.endedAt ?? c.to, t.startedAt + TURN_CAP);
    if (role) minutesOf(t.startedAt, end, c, busy.get(role) as Set<number>);
  }
  const waiting = new Set<number>();
  for (const s of cards) minutesOf(s.from, s.to, c, waiting);
  const lead = seats.find((s) => s.lead)?.role;
  const members = seats.filter((s) => !s.lead).map((s) => s.role);
  if (!members.length) return NO_IDLE;
  const active = new Set<number>();
  for (const set of busy.values()) for (const m of set) if (!waiting.has(m)) active.add(m);
  const out = { ...NO_IDLE, activeMinutes: active.size };
  for (const m of active) {
    const idle = members.filter((r) => !busy.get(r)?.has(m)).length;
    out.memberMinutes += members.length;
    out.idleMemberMinutes += idle;
    if (idle * 2 >= members.length) {
      out.halfIdleMinutes++;
      if (lead && busy.get(lead)?.has(m)) out.halfIdleLeadBusy++;
    }
  }
  return out;
}

const addIdle = (a: Idle, b: Idle): Idle => ({
  activeMinutes: a.activeMinutes + b.activeMinutes,
  memberMinutes: a.memberMinutes + b.memberMinutes,
  idleMemberMinutes: a.idleMemberMinutes + b.idleMemberMinutes,
  halfIdleMinutes: a.halfIdleMinutes + b.halfIdleMinutes,
  halfIdleLeadBusy: a.halfIdleLeadBusy + b.halfIdleLeadBusy,
});

export type Post = Pick<RoomPost, "id" | "from" | "kind" | "text" | "createdAt" | "replyTo">;

// Pure: the ids of a crew's posts inside the cut that match D11 and D12.
export function postMatches(posts: Post[], c: Cut) {
  const byId = new Map(posts.map((p) => [p.id, p]));
  const byPrefix = new Map<string, Post>();
  for (const p of posts) if (!byPrefix.has(p.id.slice(0, 8))) byPrefix.set(p.id.slice(0, 8), p);
  const inside = posts.filter((p) => {
    const at = Date.parse(p.createdAt);
    return p.kind === "post" && at > c.from && at <= c.to;
  });
  const turn: string[] = [];
  const crossed: string[] = [];
  for (const p of inside) {
    if (TURN.test(p.text)) turn.push(p.id);
    const asked = p.replyTo ? byId.get(p.replyTo) : undefined;
    if (!asked || !ALREADY.test(p.text)) continue;
    const before = Date.parse(asked.createdAt);
    const own = [...p.text.matchAll(POST_ID)].some(([h]) => {
      const cited = byPrefix.get(h);
      return (
        cited !== undefined &&
        cited.id !== asked.id &&
        cited.id !== p.id &&
        cited.from === p.from &&
        Date.parse(cited.createdAt) < before
      );
    });
    if (own) crossed.push(p.id);
  }
  return { posts: inside.length, turn, crossed };
}

// A card waits on the user from its post until its decision.
export function cardSpans(posts: RoomPost[]): Span[] {
  return posts
    .filter((p) => p.kind === "proposal")
    .map((p) => ({
      from: Date.parse(p.createdAt),
      to: p.decision ? Date.parse(p.decision.at) : null,
    }));
}

// /usage's name for a crew's location: "env:x/sub" → "x", "repo:x" → "x".
export const projectOfLocation = (location: string) =>
  location.replace(/^(env|repo):/, "").split("/")[0] || location;

export const Gold = z.object({
  turn: z.record(z.string(), z.boolean()),
  crossed: z.record(z.string(), z.boolean()),
});
export type Gold = z.infer<typeof Gold>;
export const GOLD_FILE = join("observe", "crew-gold.json");

// Share of the labelled matches that are real, as "precision 83 % on 60 labelled posts".
export function precisionOf(labels: Record<string, boolean> | undefined) {
  const v = Object.values(labels ?? {});
  if (!v.length) return "precision not measured yet (no labels)";
  const ok = v.filter(Boolean).length;
  return `precision ${Math.round((ok / v.length) * 100)} % on ${v.length} labelled posts`;
}

type CrewData = { crew: CrewRecord; posts: RoomPost[]; project: string };

function crewsUpTo(dbs: ObserveDbs, until: number): CrewData[] {
  const table = dbs.app
    .query<{ n: number }, []>(
      "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'crews'",
    )
    .get();
  if (table?.n !== 1) return [];
  const stamp = new Date(until).toISOString();
  return dbs.app
    .query<{ body: string }, []>("SELECT body FROM crews")
    .all()
    .map((r) => CrewRecord.parse(JSON.parse(r.body)))
    .filter((crew) => crew.createdAt <= stamp)
    .map((crew) => ({
      crew,
      project: projectOfLocation(crew.location),
      posts: dbs.app
        .query<{ body: string }, [string, string]>(
          "SELECT body FROM room_posts WHERE crew_id = ? AND created_at <= ? ORDER BY created_at, rowid",
        )
        .all(crew.id, stamp)
        .map((p) => RoomPost.parse(JSON.parse(p.body))),
    }));
}

function goldOf(dbs: ObserveDbs): Gold | null {
  if (!dbs.dataDir) return null;
  const path = join(dbs.dataDir, GOLD_FILE);
  return existsSync(path) ? readJson(path, Gold) : null;
}

const seatsOf = (crew: CrewRecord): Seat[] =>
  crew.slots.map((s, i) => ({ role: s.role, lead: i === 0, sessions: s.sessions }));

type Block = {
  idle: Idle;
  posts: number;
  turn: number;
  crossed: number;
  byProject: Map<string, { idle: Idle; posts: number; turn: number; crossed: number }>;
  crews: number;
};

export function crewBlock(data: CrewData[], turns: Turn[], c: Cut): Block {
  const out: Block = {
    idle: NO_IDLE,
    posts: 0,
    turn: 0,
    crossed: 0,
    byProject: new Map(),
    crews: 0,
  };
  for (const d of data) {
    const idle = crewIdle(seatsOf(d.crew), turns, cardSpans(d.posts), c);
    const m = postMatches(d.posts, c);
    if (!idle.activeMinutes && !m.posts) continue;
    out.crews++;
    out.idle = addIdle(out.idle, idle);
    out.posts += m.posts;
    out.turn += m.turn.length;
    out.crossed += m.crossed.length;
    const p = out.byProject.get(d.project) ?? { idle: NO_IDLE, posts: 0, turn: 0, crossed: 0 };
    out.byProject.set(d.project, {
      idle: addIdle(p.idle, idle),
      posts: p.posts + m.posts,
      turn: p.turn + m.turn.length,
      crossed: p.crossed + m.crossed.length,
    });
  }
  return out;
}

const share = (part: number, whole: number) => (whole ? round1((part / whole) * 100) : null);
const per100 = (n: number, posts: number) => (posts ? round1((n / posts) * 100) : null);

type Measure = {
  id: string;
  title: string;
  value: (idle: Idle, posts: number, turn: number, crossed: number) => number | null;
  action: string;
  coverage: (b: Block, gold: Gold | null) => string;
};

const MEASURES: Measure[] = [
  {
    id: "D9",
    title: "Crew members idle while their crew works",
    value: (i) => share(i.idleMemberMinutes, i.memberMinutes),
    action: "Give every member a queue it can start alone; the lead should not hand out each task",
    coverage: (b) =>
      `${b.idle.activeMinutes} active crew minutes over ${b.crews} crews; minutes with a card waiting on the user are left out. Claude sessions only.`,
  },
  {
    id: "D10",
    title: "Crew idle minutes the lead was busy",
    value: (i) => share(i.halfIdleLeadBusy, i.halfIdleMinutes),
    action: "Members wait on the lead: let them take ready work themselves",
    coverage: (b) =>
      `${b.idle.halfIdleMinutes} minutes with at least half the members idle, over ${b.crews} crews. Claude sessions only.`,
  },
  {
    id: "D11",
    title: "Room posts spent on turns for a shared resource",
    value: (_i, posts, turn) => per100(turn, posts),
    action: "Hand shared runs (e2e, pytest) to a queue, not to the lead",
    coverage: (b, g) =>
      `${b.turn} of ${b.posts} room posts, per 100; a text pattern, ${precisionOf(g?.turn)}.`,
  },
  {
    id: "D12",
    title: "Room replies that crossed an earlier report",
    value: (_i, posts, _t, crossed) => per100(crossed, posts),
    action: "Warn the author of a post when replies arrived since its last read",
    coverage: (b, g) =>
      `${b.crossed} of ${b.posts} room posts, per 100; a text pattern, ${precisionOf(g?.crossed)}.`,
  },
];

export function crewReadings(
  data: CrewData[],
  turns: Turn[],
  gold: Gold | null,
  w: PainWindow,
): PainReading[] {
  const cuts = blocks(w);
  const per = cuts.map((c) => crewBlock(data, turns, c));
  const cur = per[per.length - 1] as Block;
  const prev = per[per.length - 2] as Block;
  return MEASURES.map((m) => {
    const of = (b: Block) => m.value(b.idle, b.posts, b.turn, b.crossed);
    const projects = [...cur.byProject.keys()];
    return {
      id: m.id,
      title: m.title,
      kind: "historical",
      at: new Date(w.until).toISOString(),
      since: new Date(w.since).toISOString(),
      value: of(cur),
      unit: "%",
      previous: of(prev),
      better: "lower",
      series: per.map((b, i) => ({
        weekStart: new Date((cuts[i] as Cut).from).toISOString(),
        value: of(b),
      })),
      verdict: "unknown",
      action: m.action,
      coverage: `${m.coverage(cur, gold)} Baseline only: no target yet.`,
      harnesses: ["claude"],
      byProject: projects
        .map((project) => {
          const p = (b: Block) => {
            const x = b.byProject.get(project);
            return x ? m.value(x.idle, x.posts, x.turn, x.crossed) : null;
          };
          return { project, value: p(cur), previous: p(prev) };
        })
        .sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.project.localeCompare(b.project)),
    };
  });
}

export const pains: PainSource = (dbs, w) => {
  const data = crewsUpTo(dbs, w.until);
  const cuts = blocks(w);
  const from = (cuts[0] as Cut).from;
  const turns: Turn[] = hasSpans(dbs)
    ? spanRows(dbs, from, w.until, ["turn"]).map((r) => ({
        sessionId: r.sessionId,
        startedAt: r.startedAt,
        endedAt: r.endedAt,
      }))
    : [];
  return crewReadings(data, turns, goldOf(dbs), w);
};
