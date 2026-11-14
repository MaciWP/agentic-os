import type { Day } from "./today-model.ts";

// Home's day as a calendar's day view, as plain data: a fixed working range (08:00 to 20:00,
// widened to the whole hour of anything outside it), where each meeting and timed task sits,
// side by side only when their times really overlap, and the "now" line. Every hour takes the
// same height, so the hour rules stay evenly spaced. Minutes count from the day's local
// midnight; positions are fractions of the range, so the line takes any height.

const DAY_FROM = 8 * 60;
const DAY_TO = 20 * 60;
const DAY_END = 24 * 60;
// A timed task is a point; for sharing lanes it counts as this many minutes.
const POINT = 15;

// The local wall-clock minute of an instant on that day; an instant before or after the day
// sits at its edge.
export function wallMinutes(iso: string, day: Day): number {
  const at = Date.parse(iso);
  if (at <= Date.parse(day.from)) return 0;
  if (at >= Date.parse(day.to)) return DAY_END;
  const d = new Date(at);
  return d.getHours() * 60 + d.getMinutes();
}

// "16:30" as minutes.
export const hmMinutes = (hm: string) => {
  const [h = 0, m = 0] = hm.split(":").map(Number);
  return h * 60 + m;
};

// A meeting spans its time; a task is a point at its time.
export type Span = { key: string; start: number; end: number };

export type Placed = Span & {
  // Fractions of the range: where the row starts, how tall it is, its lane among `lanes`.
  top: number;
  size: number;
  lane: number;
  lanes: number;
};

export type Plan = {
  from: number;
  to: number;
  // How many hours the range holds: the line is this many hours tall.
  hours: number;
  items: Placed[];
  // The whole hours from `from` to `to` and the half hours between, where the line marks them.
  rules: { minute: number; top: number }[];
  halves: { minute: number; top: number }[];
  // The "now" line as a fraction, or null when now is outside the range or the day.
  now: number | null;
};

// `now`: the minute now, or null on a day that is not today.
export function dayPlan(spans: Span[], { now }: { now: number | null }): Plan {
  const clean = spans.map((s) => {
    const start = Math.max(0, Math.min(s.start, DAY_END));
    return { ...s, start, end: Math.max(start, Math.min(s.end, DAY_END)) };
  });
  // The reach of each row in time: a point reaches POINT minutes on, within the day.
  const reach = (s: Span) => Math.min(DAY_END, Math.max(s.end, s.start + POINT));
  const from = Math.min(DAY_FROM, ...clean.map((s) => Math.floor(s.start / 60) * 60));
  const to = Math.max(DAY_TO, ...clean.map((s) => Math.ceil(reach(s) / 60) * 60));
  const at = (m: number) => (m - from) / (to - from);

  const items: Placed[] = [];
  // Rows whose times overlap, through each other, share their lanes.
  let cluster: Placed[] = [];
  let clusterEnd = Number.NEGATIVE_INFINITY;
  const laneEnds: number[] = [];
  const flush = () => {
    const lanes = Math.max(1, ...cluster.map((p) => p.lane + 1));
    for (const p of cluster) items.push({ ...p, lanes });
    cluster = [];
    laneEnds.length = 0;
  };
  for (const s of [...clean].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (s.start >= clusterEnd) flush();
    const end = reach(s);
    const free = laneEnds.findIndex((e) => e <= s.start);
    const lane = free === -1 ? laneEnds.length : free;
    laneEnds[lane] = end;
    cluster.push({ ...s, top: at(s.start), size: at(end) - at(s.start), lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, end);
  }
  flush();

  const rules: Plan["rules"] = [];
  const halves: Plan["halves"] = [];
  for (let m = from; m <= to; m += 30)
    (m % 60 === 0 ? rules : halves).push({ minute: m, top: at(m) });

  return {
    from,
    to,
    hours: (to - from) / 60,
    items,
    rules,
    halves,
    now: now !== null && now >= from && now <= to ? at(now) : null,
  };
}
