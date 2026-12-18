import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { z } from "zod";
import type { Attributed } from "./sample.ts";

// Episodes of C6 (plan 010): stretches when the Mac ran short of memory or CPU, with who used it
// at the start and at the peak, and which group grew just before. Kept in one capped file
// (DECISIONS.md L12) so a restart or a freeze does not lose them. Names and our ids only.

export type Tick = {
  at: number;
  // kern.memorystatus_vm_pressure_level: 1 normal, 2 warning, 4 critical.
  pressure: number;
  // Pages swapped in since the previous tick.
  swapins: number;
  busyCores: number;
  cores: number;
  groups: Attributed[];
};

// Swap-ins per tick that count as the Mac paging back in (16 KiB pages: 64 MiB).
export const SWAPIN_PAGES = 4096;
// A condition must hold this long to open an episode, and be gone this long to close it.
export const HOLD_MS = 60_000;
// Ticks further apart than this have no data between them (server down, Mac asleep, worker
// stuck): a streak never spans them, and an open episode ends at the last tick before.
export const MAX_GAP_MS = 90_000;
const TOP = 3;
const LEAD_MS = 120_000;

const Top = z.object({ group: z.string(), label: z.string(), mb: z.number() });
export const Episode = z.object({
  start: z.string(),
  end: z.string(),
  reasons: z.array(z.enum(["pressure", "swap", "cpu"])),
  peakAt: z.string(),
  atStart: z.array(Top),
  atPeak: z.array(Top),
  // The group whose footprint grew most in the two minutes before the start.
  grewBefore: Top.nullable(),
});
export type Episode = z.infer<typeof Episode>;

const reasonsOf = (t: Tick): Episode["reasons"] => {
  const r: Episode["reasons"] = [];
  if (t.pressure >= 2) r.push("pressure");
  if (t.swapins >= SWAPIN_PAGES) r.push("swap");
  if (t.cores > 0 && t.busyCores >= t.cores * 0.95) r.push("cpu");
  return r;
};
// How bad a tick is, to find the peak: pressure first, then swap, then CPU.
export const weight = (t: Tick) => t.pressure * 1e9 + t.swapins * 1e3 + t.busyCores;
const iso = (ms: number) => new Date(ms).toISOString();
const mb = (kb: number) => Math.round(kb / 1024);
export const top = (t: Tick) =>
  [...t.groups]
    .sort((a, b) => b.kb - a.kb)
    .slice(0, TOP)
    .map((g) => ({ group: g.group, label: g.label, mb: mb(g.kb) }));

function grew(before: Tick | undefined, at: Tick): Episode["grewBefore"] {
  if (!before) return null;
  const was = new Map(before.groups.map((g) => [`${g.group}\0${g.label}`, g.kb]));
  let best: Episode["grewBefore"] = null;
  for (const g of at.groups) {
    const d = g.kb - (was.get(`${g.group}\0${g.label}`) ?? 0);
    if (d > 0 && (!best || mb(d) > best.mb)) best = { group: g.group, label: g.label, mb: mb(d) };
  }
  return best;
}

// The episodes in a run of ticks, oldest first. One still open at the last tick ends there: the
// caller keeps it open and asks again on the next tick.
export function episodes(ticks: Tick[]): { closed: Episode[]; open: Episode | null } {
  const closed: Episode[] = [];
  let since: number | null = null; // first bad tick of the current streak
  let quiet: number | null = null; // first good tick after the episode opened
  let open: { from: number; peak: number; reasons: Set<Episode["reasons"][number]> } | null = null;
  const build = (o: NonNullable<typeof open>, endIdx: number): Episode => {
    const start = ticks[o.from] as Tick;
    const before = ticks.findLast((t) => t.at <= start.at - LEAD_MS) ?? ticks[0];
    return {
      start: iso(start.at),
      end: iso((ticks[endIdx] as Tick).at),
      reasons: [...o.reasons],
      peakAt: iso((ticks[o.peak] as Tick).at),
      atStart: top(start),
      atPeak: top(ticks[o.peak] as Tick),
      grewBefore: before === start ? null : grew(before, start),
    };
  };
  const mark = (o: NonNullable<typeof open>, i: number) => {
    for (const r of reasonsOf(ticks[i] as Tick)) o.reasons.add(r);
    if (weight(ticks[i] as Tick) > weight(ticks[o.peak] as Tick)) o.peak = i;
  };
  ticks.forEach((t, i) => {
    const bad = reasonsOf(t);
    const prev = ticks[i - 1];
    if (prev && t.at - prev.at > MAX_GAP_MS) {
      // No data in between is no evidence the condition held, nor that it cleared.
      if (open) closed.push(build(open, quiet ?? i - 1));
      open = null;
      since = null;
      quiet = null;
    }
    if (!open) {
      if (!bad.length) {
        since = null;
        return;
      }
      since ??= i;
      const first = ticks[since] as Tick;
      if (t.at - first.at < HOLD_MS) return;
      // The whole qualifying streak counts for the peak and the reasons, not only its first tick.
      open = { from: since, peak: since, reasons: new Set() };
      for (let j = since; j < i; j++) mark(open, j);
    }
    if (bad.length) {
      quiet = null;
      mark(open, i);
      return;
    }
    quiet ??= i;
    if (t.at - (ticks[quiet] as Tick).at >= HOLD_MS) {
      closed.push(build(open, quiet));
      open = null;
      since = null;
      quiet = null;
    }
  });
  return { closed, open: open ? build(open, ticks.length - 1) : null };
}

// Beside agentic-os.db, in the data folder.
export const EPISODES_FILE = "machine-episodes.jsonl";

// ponytail: 1 MiB, a few hundred episodes; raise it if a month no longer fits.
export const EPISODES_MAX_BYTES = 1024 * 1024;

export function appendEpisode(path: string, e: Episode, max = EPISODES_MAX_BYTES) {
  appendFileSync(path, `${JSON.stringify(Episode.parse(e))}\n`);
  if (statSync(path).size <= max) return;
  // Past the cap the oldest lines go, keeping the newest that fit in half of it.
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  let size = 0;
  let keep = lines.length;
  while (keep > 0 && size + Buffer.byteLength(lines[keep - 1] as string) + 1 <= max / 2) {
    size += Buffer.byteLength(lines[--keep] as string) + 1;
  }
  writeFileSync(path, `${lines.slice(keep).join("\n")}\n`);
}

// The episode still open, rewritten every tick: only a closed episode reaches the capped file,
// so without this a freeze that ends in a forced restart loses the one episode that mattered
// (2026-12-07: warning pressure from 01:00 to the 08:28 reset, nothing written).
export const openPath = (path: string) => `${path}.open`;

export function writeOpen(path: string, e: Episode | null) {
  const file = openPath(path);
  if (!e) {
    rmSync(file, { force: true });
    return;
  }
  // Written beside and renamed, so a freeze mid-write never leaves half a line.
  writeFileSync(`${file}.tmp`, JSON.stringify(Episode.parse(e)));
  renameSync(`${file}.tmp`, file);
}

// At start: an open episode left by a process that died moves to the capped file, ending at its
// last write. Returns it, or null when there was none or it did not parse.
export function recoverOpen(path: string, max = EPISODES_MAX_BYTES): Episode | null {
  const file = openPath(path);
  if (!existsSync(file)) return null;
  let e: Episode | null = null;
  try {
    e = Episode.parse(JSON.parse(readFileSync(file, "utf8")));
    appendEpisode(path, e, max);
  } catch {
    e = null;
  }
  rmSync(file, { force: true });
  return e;
}

// Newest first; a line that does not parse is skipped and counted, never shown as an episode.
// The open one, when there is one, comes first.
export function readEpisodes(path: string): { episodes: Episode[]; skipped: number } {
  const out: Episode[] = [];
  let skipped = 0;
  const open = openPath(path);
  if (existsSync(open)) {
    try {
      out.push(Episode.parse(JSON.parse(readFileSync(open, "utf8"))));
    } catch {
      skipped++;
    }
  }
  if (!existsSync(path)) return { episodes: out, skipped };
  const closed: Episode[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      closed.push(Episode.parse(JSON.parse(line)));
    } catch {
      skipped++;
    }
  }
  return { episodes: [...out, ...closed.reverse()], skipped };
}
