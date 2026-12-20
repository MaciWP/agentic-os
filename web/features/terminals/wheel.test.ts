import { describe, expect, test } from "bun:test";
import { reportsThisFrame, wheelReport, wheelRows } from "./wheel.ts";

describe("wheelRows", () => {
  test("a trackpad's small pixel steps add up to one row per cell of travel", () => {
    let carry = 0;
    let rows = 0;
    for (let i = 0; i < 17; i++) {
      const r = wheelRows(carry, 4, 0, 17, 40);
      carry = r.carry;
      rows += r.rows;
    }
    expect(rows).toBe(4);
  });
  test("up is negative and keeps its own fraction", () => {
    expect(wheelRows(0, -40, 0, 20, 40)).toEqual({ rows: -2, carry: 0 });
    expect(wheelRows(0.5, -0.4, 1, 20, 40)).toEqual({ rows: 0, carry: -0.4 });
    expect(wheelRows(-0.9, 1, 1, 20, 40).rows).toBe(1);
  });
  test("a line delta is rows and a page delta is the screen", () => {
    expect(wheelRows(0, 3, 1, 17, 40).rows).toBe(3);
    expect(wheelRows(0, 1, 2, 17, 40).rows).toBe(40);
  });
});

describe("reportsThisFrame", () => {
  test("one at a time while little waits, a third of a long fling", () => {
    expect(reportsThisFrame(1)).toBe(1);
    expect(reportsThisFrame(-2)).toBe(1);
    expect(reportsThisFrame(30)).toBe(10);
    expect(reportsThisFrame(0)).toBe(0);
  });
});

describe("wheelReport", () => {
  test("SGR names the button and the cell", () => {
    expect(wheelReport(true, 3, 7, true)).toBe("\x1b[<64;3;7M");
    expect(wheelReport(false, 3, 7, true)).toBe("\x1b[<65;3;7M");
  });
  test("the legacy encoding offsets by 32", () => {
    expect(wheelReport(false, 1, 1, false)).toBe("\x1b[Ma!!");
    expect(wheelReport(false, 224, 1, false)).toBe("");
  });
});
