import { describe, expect, test } from "bun:test";
import { dayPlan, hmMinutes, wallMinutes } from "./day-plan.ts";
import { localDay } from "./today-model.ts";

const span = (key: string, from: string, to = from) => ({
  key,
  start: hmMinutes(from),
  end: hmMinutes(to),
});
const item = (plan: ReturnType<typeof dayPlan>, key: string) => {
  const found = plan.items.find((p) => p.key === key);
  if (!found) throw new Error(`no ${key}`);
  return found;
};

describe("the day's time line", () => {
  test("runs 08:00 to 20:00 whatever the day holds and wherever now is", () => {
    for (const plan of [
      dayPlan([], { now: null }),
      dayPlan([span("a", "11:30", "11:45")], { now: hmMinutes("13:49") }),
      dayPlan([span("a", "16:00", "17:00")], { now: hmMinutes("09:00") }),
    ]) {
      expect(plan.from).toBe(hmMinutes("08:00"));
      expect(plan.to).toBe(hmMinutes("20:00"));
      expect(plan.hours).toBe(12);
    }
  });

  test("widens to the whole hour of a meeting before 08:00 or after 20:00", () => {
    const plan = dayPlan([span("a", "07:30", "08:15"), span("b", "19:30", "20:10")], {
      now: null,
    });
    expect(plan.from).toBe(hmMinutes("07:00"));
    expect(plan.to).toBe(hmMinutes("21:00"));
    expect(plan.hours).toBe(14);
  });

  test("every hour takes the same height: the rules are evenly spaced, with no folds", () => {
    const plan = dayPlan([span("a", "09:00", "09:15"), span("b", "17:00", "18:00")], {
      now: hmMinutes("12:00"),
    });
    expect(plan.rules.map((r) => r.minute)).toEqual(
      Array.from({ length: 13 }, (_, i) => hmMinutes("08:00") + i * 60),
    );
    const steps = plan.rules.slice(1).map((r, i) => r.top - (plan.rules[i]?.top ?? 0));
    for (const step of steps) expect(step).toBeCloseTo(1 / 12);
    expect(plan.halves).toHaveLength(12);
    expect(plan.halves[0]?.minute).toBe(hmMinutes("08:30"));
  });

  test("places a meeting by its real time: 15 minutes take a quarter of an hour", () => {
    const plan = dayPlan([span("a", "11:00", "11:15")], { now: null });
    expect(item(plan, "a").top).toBeCloseTo(3 / 12);
    expect(item(plan, "a").size).toBeCloseTo(0.25 / 12);
  });

  test("back-to-back meetings share one lane; only a real overlap goes side by side", () => {
    const plan = dayPlan(
      [
        span("daily", "10:45", "11:00"),
        span("retro", "11:00", "12:00"),
        span("design", "13:00", "14:30"),
        span("planning", "13:30", "14:30"),
        span("later", "15:00", "16:00"),
      ],
      { now: null },
    );
    expect(item(plan, "daily")).toMatchObject({ lane: 0, lanes: 1 });
    expect(item(plan, "retro")).toMatchObject({ lane: 0, lanes: 1 });
    expect(item(plan, "design")).toMatchObject({ lane: 0, lanes: 2 });
    expect(item(plan, "planning")).toMatchObject({ lane: 1, lanes: 2 });
    expect(item(plan, "later")).toMatchObject({ lane: 0, lanes: 1 });
  });

  test("a timed task is a point that reaches a quarter of an hour, beside a meeting it falls in", () => {
    const plan = dayPlan([span("m", "10:00", "11:00"), span("t", "10:30")], { now: null });
    expect(item(plan, "t").size).toBeCloseTo(0.25 / 12);
    expect(item(plan, "t")).toMatchObject({ lane: 1, lanes: 2 });
  });

  test("the now line is on today's range only", () => {
    expect(dayPlan([], { now: hmMinutes("14:00") }).now).toBeCloseTo(0.5);
    expect(dayPlan([], { now: null }).now).toBeNull();
    expect(dayPlan([], { now: hmMinutes("22:00") }).now).toBeNull();
  });

  test("reads the local time, and an instant outside the day sits at its edge", () => {
    const day = localDay(0, new Date(2026, 9, 26, 12));
    expect(wallMinutes(new Date(2026, 9, 26, 9, 30).toISOString(), day)).toBe(570);
    expect(wallMinutes(new Date(2026, 9, 25, 23).toISOString(), day)).toBe(0);
    expect(wallMinutes(new Date(2026, 9, 27, 1).toISOString(), day)).toBe(1440);
  });
});
