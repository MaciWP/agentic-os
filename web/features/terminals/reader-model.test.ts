import { expect, test } from "bun:test";
import { aliasOf, modelName, pickOf, runningWith, samePick } from "./reader-model.ts";

test("a model id reads as a name, and maps to the alias the menu lists", () => {
  expect(modelName("claude-opus-5-5")).toBe("Opus 5.5");
  expect(modelName("sonnet")).toBe("Sonnet");
  expect(aliasOf("claude-fable-5-2")).toBe("fable");
  expect(aliasOf("haiku")).toBe("haiku");
  expect(aliasOf("claude-instant-1")).toBeUndefined();
  expect(aliasOf(null)).toBeUndefined();
});

const row = { model: "sonnet", effort: "low", startedAt: "2026-12-07T13:00:00Z" };
const said = { model: "claude-opus-5-5", effort: "high" };

test("a terminal started after its last answer shows its row: the pick is seen at once", () => {
  expect(runningWith(row, { ...said, lastAnswerAt: "2026-12-07T12:59:00Z" })).toEqual({
    model: "sonnet",
    effort: "low",
  });
  // No answer yet, or none read.
  expect(runningWith(row, undefined)).toEqual({ model: "sonnet", effort: "low" });
  // What the row leaves to the default comes from the last answer.
  expect(
    runningWith(
      { model: null, effort: null, startedAt: row.startedAt },
      { ...said, lastAnswerAt: "2026-12-07T12:59:00Z" },
    ),
  ).toEqual({ model: "claude-opus-5-5", effort: "high" });
});

test("an answer after the start wins: it says what really ran", () => {
  expect(runningWith(row, { ...said, lastAnswerAt: "2026-12-07T13:05:00Z" })).toEqual({
    model: "claude-opus-5-5",
    effort: "high",
  });
});

test("the menu opens on what runs, where it lists it", () => {
  expect(pickOf({ model: "claude-opus-5-5", effort: "high" })).toEqual({
    model: "opus",
    effort: "high",
  });
  expect(pickOf({ model: "local", effort: "auto" })).toEqual({ model: undefined });
  expect(samePick({ model: "opus", effort: "high" }, { model: "opus", effort: "high" })).toBe(true);
  expect(samePick({ model: "opus" }, { model: "opus", effort: "high" })).toBe(false);
});
