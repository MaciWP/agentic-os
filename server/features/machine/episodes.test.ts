import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendEpisode, type Episode, episodes, readEpisodes, type Tick } from "./episodes.ts";

const T0 = Date.parse("2026-12-05T16:00:00Z");
const tick = (s: number, over: Partial<Tick> = {}, claudeMb = 1000): Tick => ({
  at: T0 + s * 1000,
  pressure: 1,
  swapins: 0,
  busyCores: 2,
  cores: 8,
  groups: [
    { group: "agents", label: "claude", kb: claudeMb * 1024, cpuS: 0 },
    { group: "browsers", label: "Brave Browser", kb: 900 * 1024, cpuS: 0 },
  ],
  ...over,
});

describe("episodes", () => {
  test("two bad ticks an hour apart are no episode: the hour between is no data", () => {
    const r = episodes([tick(0, { pressure: 2 }), tick(3600, { pressure: 2 }), tick(3630)]);
    expect(r).toEqual({ closed: [], open: null });
  });

  test("the gap limit is 90 s: 65 s apart is one streak, 91 s apart splits it", () => {
    const bad = { pressure: 2 };
    const r = episodes([tick(0, bad), tick(30, bad), tick(95, bad)]);
    expect(r.closed).toEqual([]);
    expect(r.open?.start).toBe(new Date(T0).toISOString());
    // Two streaks of 30 s and 0 s: neither holds a minute.
    expect(episodes([tick(0, bad), tick(30, bad), tick(121, bad)])).toEqual({
      closed: [],
      open: null,
    });
  });

  test("an open episode ends at the last tick before a gap", () => {
    const bad = { pressure: 2 };
    const r = episodes([tick(0, bad), tick(30, bad), tick(60, bad), tick(3600, bad)]);
    expect(r.closed).toHaveLength(1);
    expect(r.closed[0]?.end).toBe(new Date(T0 + 60_000).toISOString());
    expect(r.open).toBeNull();
  });

  test("the peak and reasons cover the whole streak, the ticks before it opened included", () => {
    const r = episodes([
      tick(0, { pressure: 2 }),
      tick(30, { pressure: 4, swapins: 9000 }, 5000),
      tick(60, { pressure: 2 }),
    ]);
    expect(r.open?.peakAt).toBe(new Date(T0 + 30_000).toISOString());
    expect(r.open?.reasons).toEqual(["pressure", "swap"]);
    expect(r.open?.atPeak[0]).toMatchObject({ label: "claude", mb: 5000 });
  });

  test("a blip shorter than a minute is no episode", () => {
    const r = episodes([tick(0), tick(30, { pressure: 2 }), tick(60), tick(90)]);
    expect(r).toEqual({ closed: [], open: null });
  });

  test("pressure held a minute opens one; a quiet minute closes it, with peak and grower", () => {
    const ticks = [
      tick(0, {}, 1000),
      tick(120, {}, 1000),
      tick(180, { pressure: 2 }, 3000),
      tick(210, { pressure: 2 }, 3500),
      tick(240, { pressure: 4, swapins: 9000 }, 4000),
      tick(270, { pressure: 2 }, 3800),
      tick(300, {}, 3000),
      tick(330, {}, 2000),
      tick(360, {}, 1500),
    ];
    const { closed, open } = episodes(ticks);
    expect(open).toBeNull();
    expect(closed).toHaveLength(1);
    const e = closed[0] as Episode;
    expect(e.start).toBe("2026-12-05T16:03:00.000Z");
    expect(e.end).toBe("2026-12-05T16:05:00.000Z");
    expect(e.peakAt).toBe("2026-12-05T16:04:00.000Z");
    expect(e.reasons.sort()).toEqual(["pressure", "swap"]);
    expect(e.atPeak[0]).toEqual({ group: "agents", label: "claude", mb: 4000 });
    expect(e.grewBefore).toEqual({ group: "agents", label: "claude", mb: 2000 });
  });

  test("saturated cores count; an episode still running comes back open", () => {
    const busy = { busyCores: 8 };
    const { closed, open } = episodes([
      tick(0, busy),
      tick(30, busy),
      tick(60, busy),
      tick(90, busy),
    ]);
    expect(closed).toEqual([]);
    expect(open?.reasons).toEqual(["cpu"]);
    expect(open?.end).toBe("2026-12-05T16:01:30.000Z");
  });
});

describe("the episode file", () => {
  const ep = (i: number): Episode => ({
    start: new Date(T0 + i * 60_000).toISOString(),
    end: new Date(T0 + i * 60_000 + 1).toISOString(),
    reasons: ["pressure"],
    peakAt: new Date(T0 + i * 60_000).toISOString(),
    atStart: [{ group: "agents", label: "claude", mb: 1 }],
    atPeak: [],
    grewBefore: null,
  });

  test("keeps the newest under the cap, newest first; a bad line is skipped, not shown", () => {
    const path = join(mkdtempSync(join(tmpdir(), "episodes-")), "e.jsonl");
    const size = JSON.stringify(ep(0)).length + 1;
    for (let i = 0; i < 10; i++) appendEpisode(path, ep(i), size * 4);
    const { episodes: read } = readEpisodes(path);
    expect(read.length).toBeLessThanOrEqual(4);
    expect(read[0]?.start).toBe(ep(9).start);
    writeFileSync(path, `${JSON.stringify(ep(1))}\nnot json\n{"start":1}\n`);
    expect(readEpisodes(path)).toMatchObject({ skipped: 2, episodes: [{ start: ep(1).start }] });
  });

  test("no file is no episode", () => {
    expect(readEpisodes("/nonexistent/e.jsonl")).toEqual({ episodes: [], skipped: 0 });
  });
});
