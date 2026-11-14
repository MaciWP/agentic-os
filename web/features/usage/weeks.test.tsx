import { afterEach, expect, test } from "bun:test";
import type { QueryClient } from "@tanstack/react-query";
import type { UsageWeeks } from "../../../shared/usage-weeks.ts";
import { renderWith } from "../../test-render.tsx";
import { TARGETS, verdictOf, wilson, withBase } from "./targets.ts";
import { usageWeeks } from "./test-fixtures.ts";
import { WeeklyUse } from "./weeks.tsx";
import { weeksView } from "./weeks-view.ts";

// 27 Oct: the last week of the fixture is in progress.
const NOW = Date.parse("2026-10-27T12:00:00.000Z");
const view = () => weeksView(usageWeeks(), NOW);
const lane = (key: string) => view().lanes.find((l) => l.key === key);
const figure = (laneKey: string, key: string) => lane(laneKey)?.figures.find((f) => f.key === key);

test("the Wilson band: the hook's 71 of 297", () => {
  const [low, high] = wilson(71, 297);
  expect(low).toBeCloseTo(0.194, 3);
  expect(high).toBeCloseTo(0.291, 3);
  expect(wilson(0, 5)[0]).toBe(0);
});

test("against the hook, only a band wholly past its rate leaves watch", () => {
  const hit = withBase(TARGETS.accepted, 0.239, "the hook's");
  expect(verdictOf(61 / 165, hit, 165)).toBe("ok");
  expect(verdictOf(0.3, hit, 10)).toBe("warn");
  expect(verdictOf(0.1, hit, 300)).toBe("bad");
  // No count, or no rate to compare with: no verdict, never a pass.
  expect(verdictOf(0.9, hit)).toBeNull();
  expect(verdictOf(0.9, TARGETS.accepted, 100)).toBeNull();
  expect(verdictOf(0.9, TARGETS.effortFit)).toBeNull();
});

test("the advisor's lane: off, and the rise sits on gauge turns", () => {
  const advisor = lane("advisor");
  // 112 of 790 $ is 14.2 %, past the worst week before Log Pose; 54.3 $ outside gauge turns.
  expect(advisor?.verdict).toBe("bad");
  expect(advisor?.text).toMatch(/Outside gauge turns it is 6.9\s?%, in the old range/);
});

test("the router's lane: hits beyond noise, misses within it", () => {
  const router = lane("router");
  expect(figure("router", "hit")?.verdict).toBe("ok");
  expect(figure("router", "missed")?.verdict).toBe("warn");
  expect(router?.verdict).toBe("ok");
  expect(router?.text).toBe(
    "Hit rate above the hook beyond noise; missed skills level with the hook within noise.",
  );
  expect(figure("router", "hit")?.base?.value).toBeCloseTo(71 / 297, 6);
});

test("the week Log Pose started splits: each engine sits at the middle of its own part", () => {
  const v = view();
  const lines = figure("router", "hit")?.lines ?? [];
  const hook = lines.find((l) => l.key === "hook")?.points.find((p) => p.week === 4);
  const pose = lines.find((l) => l.key === "pose")?.points.find((p) => p.week === 4);
  const since = Date.parse("2026-10-15T22:27:34.914Z");
  expect(hook?.at).toBe((Date.parse("2026-10-09T18:00:00.000Z") + since) / 2);
  expect(pose?.at).toBe((since + Date.parse("2026-10-16T18:00:00.000Z")) / 2);
  expect(v.marks).toEqual([
    { n: 1, at: Date.parse("2026-10-15T22:27:00.000Z"), label: "Log Pose replaces the hook" },
  ]);
});

test("a week with no data is a gap; the week in progress and a thin one are hollow", () => {
  const floor = figure("you", "floor")?.lines[0]?.points ?? [];
  expect(floor.map((p) => p.week)).toEqual([4, 5, 6]);
  expect(floor.map((p) => p.open)).toEqual([false, false, true]);
  const sub = figure("you", "subOff");
  // 1 $ and 5 $ of subagent spend: drawn hollow, never judged.
  expect(sub?.lines[0]?.points.filter((p) => p.open).map((p) => p.week)).toEqual([1, 5, 6]);
  expect(sub?.verdict).toBe("ok");
  const thin = usageWeeks();
  const last = thin.weeks[6];
  if (last?.usd) last.usd = { ...last.usd, subagent: 4, subagentOffOpus: 1 };
  expect(weeksView(thin, NOW).lanes[0]?.verdict).toBeNull();
});

test("the chart draws four lanes, each with its verdict in a word", async () => {
  const html = await renderWith(<WeeklyUse note={null} />, [[["usage", "weeks"], usageWeeks()]]);
  for (const title of [
    "Your decisions",
    "Log Pose calibration",
    "Advisor spend",
    "Skill routing: Log Pose against the hook",
  ])
    expect(html).toContain(title);
  expect(html).toContain("off goal");
  expect(html).toContain("no verdict");
  expect(html).toContain("hook 23.9");
  expect(html).toContain("Log Pose replaces the hook");
  expect(html).not.toContain("Before the window");
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("the page reads the weeks through zod: a body that is not weeks is an error", async () => {
  let answer: unknown = usageWeeks();
  globalThis.fetch = (async () => Response.json(answer)) as unknown as typeof fetch;
  let client: QueryClient | undefined;
  await renderWith(<WeeklyUse note={null} />, [], (c) => {
    client = c;
  });
  const read = () =>
    client
      ?.getQueryCache()
      .find({ queryKey: ["usage", "weeks"] })
      ?.fetch();
  expect(((await read()) as UsageWeeks | undefined)?.weeks).toHaveLength(7);
  answer = { weeks: "none" };
  await expect(read()).rejects.toThrow();
});
