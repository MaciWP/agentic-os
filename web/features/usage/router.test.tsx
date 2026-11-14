import { expect, test } from "bun:test";
import type { RouterReport } from "../../../server/features/usage/router.ts";
import { renderWith } from "../../test-render.tsx";
import { Router, trendOf } from "./router.tsx";
import { router, view } from "./test-fixtures.ts";

// Log Pose in the period: 5 of 10 hits and 2 of 5 missed, against the hook's 30 % and 30 %.
const POSE = view();

const week = (w: string, runs = 0) => ({
  week: w,
  runs,
  suggested: runs,
  accepted: runs / 2,
  notes: runs,
  delivered: runs,
  mod: 0,
});
const report = (over: Partial<RouterReport> = {}): RouterReport => ({
  runs: 40,
  agentRuns: 2,
  outcomes: { ok: 20, empty: 15, "bad-output": 0, error: 1, timeout: 3, superseded: 1 },
  latency: { p50: 5200, p90: 7900 },
  suggested: 30,
  accepted: 9,
  early: 2,
  notes: 20,
  delivered: 18,
  loads: 12,
  missed: 3,
  missedTop: [{ name: "dataviz", count: 3 }],
  phase: { loads: 4, missed: 2 },
  fixes: { runs: 4, total: 5 },
  cost: { usd: 0, runs: 0, input: 0, output: 0 },
  bySkill: [{ name: "dev-workflow", suggested: 10, accepted: 4 }],
  trend: [week("2026-09-28"), week("2026-10-05", 10), week("2026-10-12", 8)],
  unjoined: 1,
  unreadable: 0,
  errors: [],
  files: 3,
  ...over,
});

test("each figure answers its question, with its target and what it is for", async () => {
  const html = await renderWith(<Router r={report()} pose={POSE} />, []);
  expect(html).toMatch(/30\s?%/);
  expect(html).toContain("9 of 30 suggestions");
  expect(html).toContain("2 the model had already loaded");
  expect(html).toContain("3 of 12 skills loaded");
  expect(html).toContain("18 of 20 notes");
  expect(html).toContain("dataviz");
  expect(html).toContain("Leaves out prompt-design and natural-writing");
  expect(html).toContain("4 of 10");
  expect(html).toContain("2 times the model launched it as a subagent");
  // Log Pose's 50 % hit and 40 % missed sit within noise of the hook's 30 %; on time has no
  // goal. The period also holds hook runs, so the judged counts are said apart.
  expect(html.match(/watch/g)?.length).toBe(2);
  expect(html).toContain("goal above the hook");
  expect(html).toContain("Judged on Log Pose&#x27;s own: 5 of 10");
  expect(html).toContain("no goal: Log Pose is on time by design");
  expect(html).toContain("What it is for: if it drops, review the rubric");
  // Failures and latency belong to Health, not here.
  expect(html).not.toMatch(/5.2\ss/);
});

test("against the hook, only a band wholly past its rate is on goal or off", async () => {
  const mod = router({ suggested: 300, accepted: 150, loads: 200, missed: 100 });
  const html = await renderWith(<Router r={mod} pose={{ ...POSE, mod }} />, []);
  // 50 % hits against 30 %: on goal; 50 % missed against 30 %: off.
  expect(html).toContain("on goal");
  expect(html).toContain("off goal");
  expect(html).not.toContain("Judged on");
  // A period with only the hook's runs has no Log Pose to judge: no goal, never off.
  for (const pose of [{ ...POSE, mod: router({ runs: 0 }) }, null]) {
    const hookOnly = await renderWith(<Router r={report()} pose={pose} />, []);
    expect(hookOnly).not.toMatch(/watch|on goal|off goal/);
    expect(hookOnly).toContain("no goal: no Log Pose run in this period");
  }
});

test("under each week, the share of its prompts Log Pose read", async () => {
  const trend = [week("2026-10-05", 10), { ...week("2026-10-12", 8), mod: 6 }];
  const html = await renderWith(<Router r={report({ trend })} pose={POSE} />, []);
  expect(html).toContain('aria-label="Engine of each week"');
  expect(html).toMatch(/title="[^"]*6 of 8 prompts with Log Pose"/);
  expect(html).toContain("0 of 10 prompts with Log Pose");
});

test("no runs says so; the trend starts at the router's first week", async () => {
  expect(await renderWith(<Router r={null} pose={null} />, [])).toContain(
    "has not read any prompt",
  );
  expect(trendOf(report()).map((w) => w.week)).toEqual(["2026-10-05", "2026-10-12"]);
});
