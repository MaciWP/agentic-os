import { afterEach, describe, expect, test } from "bun:test";
import { askDrafts, dictateInto, pruneDrafts } from "./ask-panel.tsx";

const ask = (key: string) => ({ id: "a1", key, kind: "questions", questions: [] }) as never;

describe("pruneDrafts", () => {
  afterEach(() => askDrafts.set({}));

  test("keeps the draft while its terminal still asks the same, or waits with no ask", () => {
    askDrafts.set({ "t1:k1": { step: 1 }, "t2:k2": { step: 0 } });
    pruneDrafts([
      { id: "t1", agent: { state: "waiting", ask: ask("k1") } },
      { id: "t2", agent: { state: "waiting" } },
    ]);
    expect(Object.keys(askDrafts.get()).sort()).toEqual(["t1:k1", "t2:k2"]);
  });

  test("drops it when the terminal is gone, asks something else or went back to work", () => {
    askDrafts.set({ "t1:k1": {}, "t2:k2": {}, "t3:k3": {}, "t4:k4": {} });
    pruneDrafts([
      { id: "t2", agent: { state: "waiting", ask: ask("other") } },
      { id: "t3", agent: { state: "working" } },
      { id: "t4", agent: { state: "waiting", ask: { kind: "decision" } as never } },
    ]);
    expect(askDrafts.get()).toEqual({});
  });

  test("a terminal id with a colon in the ask key splits at the first colon", () => {
    askDrafts.set({ "t1:a:b": {} });
    pruneDrafts([{ id: "t1", agent: { state: "waiting", ask: ask("a:b") } }]);
    expect(Object.keys(askDrafts.get())).toEqual(["t1:a:b"]);
  });
});

describe("dictateInto", () => {
  afterEach(() => askDrafts.set({}));

  test("adds to an open field after what it holds", () => {
    askDrafts.set({ "t1:k": { other: "ya" } });
    expect(dictateInto("t1:k", "other")("hola ")).toBe(true);
    expect(askDrafts.get()["t1:k"]?.other).toBe("ya hola ");
  });

  test("a closed field or a dropped draft takes nothing", () => {
    askDrafts.set({ "t1:k": { other: null, change: "x" } });
    expect(dictateInto("t1:k", "other")("hola")).toBe(false);
    expect(dictateInto("t2:k", "change")("hola")).toBe(false);
    expect(askDrafts.get()).toEqual({ "t1:k": { other: null, change: "x" } });
  });
});
