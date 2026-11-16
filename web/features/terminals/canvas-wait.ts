import { useEffect, useMemo, useState } from "react";

// How long a terminal must wait before the Canvas marks it: a turn that ends and a new one
// that starts within this does not flash a card (and an edge marker) for nothing. Only the
// Canvas waits; the alerts, the chime and the tab's title keep their own timing.
export const SETTLE_MS = 3000;

// The map for the terminals waiting now: one that keeps waiting keeps its time, a new one
// starts at `start`, one that stopped goes. The same map back when nothing changed.
export function track(
  before: ReadonlyMap<string, number>,
  waiting: ReadonlySet<string>,
  start: number,
): ReadonlyMap<string, number> {
  const same = before.size === waiting.size && [...waiting].every((id) => before.has(id));
  if (same) return before;
  const next = new Map<string, number>();
  for (const id of waiting) next.set(id, before.get(id) ?? start);
  return next;
}

// The ones that have waited past the margin, and when the next one will.
export function settledAt(
  since: ReadonlyMap<string, number>,
  now: number,
): { settled: ReadonlySet<string>; next: number | null } {
  const settled = new Set<string>();
  let next: number | null = null;
  for (const [id, at] of since) {
    const due = at + SETTLE_MS;
    if (due <= now) settled.add(id);
    else next = next === null ? due : Math.min(next, due);
  }
  return { settled, next };
}

// The waiting terminals the Canvas marks: those past the margin. What already waits when the
// Canvas opens has waited long enough; only a wait that starts while it shows takes the margin.
export function useSettled(waiting: ReadonlySet<string>): ReadonlySet<string> {
  const [since, setSince] = useState(() => track(new Map(), waiting, Date.now() - SETTLE_MS));
  const [now, setNow] = useState(Date.now);
  useEffect(() => setSince((before) => track(before, waiting, Date.now())), [waiting]);
  const { settled, next } = useMemo(() => settledAt(since, now), [since, now]);
  useEffect(() => {
    if (next === null) return;
    const wake = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()));
    return () => clearTimeout(wake);
  }, [next]);
  return settled;
}
