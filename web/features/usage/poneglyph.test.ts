import { expect, test } from "bun:test";
import { hooksValue } from "./poneglyph.tsx";

test("no hook ran is no data, never 'no failures'", () => {
  expect(hooksValue({ runs: 0, failures: 0 })).toBe("No data");
  expect(hooksValue({ runs: 12, failures: 0 })).toBe("No failures");
  expect(hooksValue({ runs: 12, failures: 3 })).toBe("3 failures");
});
