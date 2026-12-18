import { expect, test } from "bun:test";
import { router } from "./app.tsx";
import type { GridSearch } from "./features/terminals/grid-state.ts";

// The Deck page's `?view=`: the Canvas, or Terminals. Old links keep working: "decisions"
// (2026-11-18) is the Canvas; "mosaic" (retired 2026-12-07) and anything unknown open Terminals,
// still read as a link (grid.tsx), so a plain visit is only a URL with no `view` at all.
test("?view= keeps the Canvas, turns decisions into it, and sends mosaic to Terminals", () => {
  const validate = router.routesById["/app/terminals"].options.validateSearch as (
    s: Record<string, unknown>,
  ) => GridSearch;
  const view = (v: unknown) => validate({ deck: "d", view: v }).view;
  expect(view("canvas")).toBe("canvas");
  expect(view("decisions")).toBe("canvas");
  expect(view("mosaic")).toBe("terminals");
  expect(view("nope")).toBe("terminals");
  expect(validate({ deck: "d" }).view).toBeUndefined();
  expect(validate({ deck: "d", view: "mosaic" }).deck).toBe("d");
});
