import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PainReading } from "../../../shared/observe/pain.ts";
import { withWeekBefore, writeDaily } from "./snapshots.ts";

const dir = mkdtempSync(join(tmpdir(), "snapshots-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-05T16:00:00.000Z");

const live = (over: Partial<PainReading>): PainReading => ({
  id: "A5",
  title: "Failures between agents",
  kind: "live",
  at: new Date(NOW).toISOString(),
  since: null,
  value: 177,
  unit: "count",
  previous: null,
  better: "lower",
  series: [],
  verdict: "bad",
  action: "Release the orphans",
  coverage: "all terminals",
  harnesses: ["claude"],
  byProject: null,
  ...over,
});

test("the first report of a day writes its live figures once; a week later they are previous", () => {
  writeDaily(dir, [live({})], NOW);
  // A later report the same day leaves the first snapshot.
  writeDaily(dir, [live({ value: 999 })], NOW + 3_600_000);
  const file = join(dir, "observe-snapshots", "2026-12-05.json");
  expect(JSON.parse(readFileSync(file, "utf8")).readings).toEqual([
    { id: "A5", value: 177, at: "2026-12-05T16:00:00.000Z", coverage: "all terminals" },
  ]);
  const later = withWeekBefore(
    dir,
    [live({ value: 131 }), live({ id: "C3", value: 300 })],
    NOW + 7 * DAY,
  );
  expect(later[0]).toMatchObject({
    previous: 177,
    previousAt: "2026-12-05T16:00:00.000Z",
  });
  // No figure for C3 a week before: it stays without one.
  expect(later[1]?.previous).toBeNull();
});

test("a day with no report falls back to the day before or after", () => {
  const own = mkdtempSync(join(tmpdir(), "snapshots-fallback-"));
  try {
    writeDaily(own, [live({})], NOW);
    // Nothing on 12-04 (7 days before 12-11), 12-05 is six days back.
    const later = withWeekBefore(own, [live({ value: 150 })], NOW + 6 * DAY);
    expect(later[0]).toMatchObject({ previous: 177, previousAt: "2026-12-05T16:00:00.000Z" });
    // Nothing on 12-06 or 12-07 (7 and 6 days before 12-13), 12-05 is eight days back.
    const after = withWeekBefore(own, [live({ value: 150 })], NOW + 8 * DAY);
    expect(after[0]).toMatchObject({ previous: 177, previousAt: "2026-12-05T16:00:00.000Z" });
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
});

test("a snapshot that cannot be written never fails the report", () => {
  const blocked = mkdtempSync(join(tmpdir(), "snapshots-blocked-"));
  try {
    // A file where the folder should be: mkdir and the write both fail.
    writeFileSync(join(blocked, "observe-snapshots"), "");
    expect(() => writeDaily(blocked, [live({})], NOW)).not.toThrow();
  } finally {
    rmSync(blocked, { recursive: true, force: true });
  }
});

test("no snapshot a week before changes nothing; a bad one is an error with its path", () => {
  const r = [live({})];
  expect(withWeekBefore(dir, r, NOW + 30 * DAY)).toBe(r);
  rmSync(join(dir, "observe-snapshots", "2026-12-05.json"));
  writeFileSync(join(dir, "observe-snapshots", "2026-11-28.json"), "{");
  expect(() => withWeekBefore(dir, r, NOW)).toThrow("2026-11-28.json is not a snapshot");
});
