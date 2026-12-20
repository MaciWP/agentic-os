import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { paceOf, withPace } from "./pace.ts";

const H = 3_600_000;
const AT = Date.parse("2026-12-14T15:00:00.000Z");
const RESET = "2026-12-14T17:50:00.000Z";
const five = (percent: number | null, extra = {}) => ({
  minutes: 300,
  percent,
  resetAt: RESET,
  ...extra,
});
const sample = (hoursAgo: number, percent: number, reset = RESET) => ({
  at: AT - hoursAgo * H,
  percent,
  reset: Date.parse(reset),
});

describe("pace", () => {
  test("what the last hour added, and when it fills at that pace", () => {
    // 10 % an hour ago, 30 % now: 20 %/h, 70 % left, full in 3 h 30 min, after the reset.
    expect(paceOf([sample(2, 5), sample(1, 10)], five(30), AT)).toEqual({
      perHour: 20,
      fullAt: null,
    });
    // 40 %/h from 20 % to 60 %: the last 40 % in one hour, before the 17:50 reset.
    expect(paceOf([sample(1, 20)], five(60), AT)).toEqual({
      perHour: 40,
      fullAt: "2026-12-14T16:00:00.000Z",
    });
  });

  test("a percent that held since before the stretch counts from the stretch's start", () => {
    // 50 % since three hours ago, 60 % now: 10 points over the last hour, not over three.
    expect(paceOf([sample(3, 50)], five(60), AT)?.perHour).toBe(10);
  });

  test("too short a span, another window's readings, or one that is off say nothing", () => {
    expect(paceOf([sample(0.2, 10)], five(30), AT)).toBeUndefined();
    expect(paceOf([sample(1, 10, "2026-12-14T12:00:00.000Z")], five(30), AT)).toBeUndefined();
    expect(paceOf([sample(1, 10)], five(null), AT)).toBeUndefined();
    expect(paceOf([sample(1, 10)], five(30, { off: true }), AT)).toBeUndefined();
  });

  test("a window that does not grow, or is already full, never fills", () => {
    expect(paceOf([sample(1, 30)], five(30), AT)).toEqual({ perHour: 0, fullAt: null });
    expect(paceOf([sample(1, 90)], five(100), AT)).toEqual({ perHour: 10, fullAt: null });
  });

  test("each window reads its own samples, agy's groups by their key", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE plan_samples (harness TEXT, window_minutes INTEGER, at TEXT,
      percent REAL, reset_at TEXT)`);
    const put = db.query("INSERT INTO plan_samples VALUES (?, ?, ?, ?, ?)");
    put.run("agy/Gemini Models", 300, new Date(AT - H).toISOString(), 20, RESET);
    put.run("agy/Claude and GPT models", 300, new Date(AT - H).toISOString(), 50, RESET);
    const plan = withPace(db, "agy", {
      windows: [five(30, { group: "Gemini Models" }), five(60, { group: "Claude and GPT models" })],
      updatedAt: new Date(AT).toISOString(),
    });
    if (!("windows" in plan)) throw new Error("expected windows");
    expect(plan.windows.map((w) => w.pace?.perHour)).toEqual([10, 10]);
    expect(withPace(db, "agy", { error: "failed" })).toEqual({ error: "failed" });
  });
});
