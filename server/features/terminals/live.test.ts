import { expect, test } from "bun:test";
import { typedInput } from "./live.ts";

test("focus reports are no input; keys, pastes and a report among them are", () => {
  expect(typedInput("\x1b[I")).toBe(false);
  expect(typedInput("\x1b[O\x1b[I")).toBe(false);
  for (const data of ["a", "\r", "\x1b[A", "\x1b[200~x\x1b[201~", "\x1b[Ia", "\x1b"])
    expect(typedInput(data)).toBe(true);
});
