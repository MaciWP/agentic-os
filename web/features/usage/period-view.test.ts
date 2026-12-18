import { expect, test } from "bun:test";
import { isDataSeries, OTHER } from "./period-view.ts";

// Only the series seriesLabel() names through t() ("Other", "no folder") are interface text.
test("a series named by its data is data; Other and the folderless project are not", () => {
  expect([OTHER, "p:"].map(isDataSeries)).toEqual([false, false]);
  expect(["p:agentic-os", "m:claude-opus-5-5", "h:claude", "t:K-1"].map(isDataSeries)).toEqual([
    true,
    true,
    true,
    true,
  ]);
});
