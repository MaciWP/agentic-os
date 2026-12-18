import type { Tick } from "./episodes.ts";

// How pressed the Mac's memory is, from the sampler's ticks: what stops agents at rest sooner
// (terminals/hibernate.ts).
export type Level = "ok" | "warn" | "critical";

// kern.memorystatus_vm_pressure_level: 1 normal, 2 warning, 4 critical.
const raw = (t: Pick<Tick, "pressure">): Level =>
  t.pressure >= 4 ? "critical" : t.pressure >= 2 ? "warn" : "ok";
const RANK: Record<Level, number> = { ok: 0, warn: 1, critical: 2 };

// Ticks in a row that must read lower before the level comes down: pressure that flickers
// around a threshold does not flap the level.
export const CALM_TICKS = 2;

// The level with hysteresis: one tick raises it, CALM_TICKS lower ones in a row bring it down to
// the worst of them. With no tick newer than `staleMs` there is no reading, and no reading is
// "ok": nothing is braked on data nobody has.
export function memoryLevel(staleMs: number) {
  let level: Level = "ok";
  let calm: Level[] = [];
  let at = Number.NEGATIVE_INFINITY;
  return {
    feed(t: Pick<Tick, "at" | "pressure">): void {
      // After a gap the old level is no reading either: start from this tick.
      if (t.at - at > staleMs) {
        level = "ok";
        calm = [];
      }
      at = t.at;
      const now = raw(t);
      if (RANK[now] >= RANK[level]) {
        level = now;
        calm = [];
        return;
      }
      calm.push(now);
      if (calm.length < CALM_TICKS) return;
      level = calm.reduce((a, b) => (RANK[a] >= RANK[b] ? a : b));
      calm = [];
    },
    get(now = Date.now()): Level {
      return now - at <= staleMs ? level : "ok";
    },
  };
}
