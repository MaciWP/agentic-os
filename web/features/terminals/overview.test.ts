import { afterEach, expect, test } from "bun:test";
import { memoryStorage } from "../../test-storage.ts";
import { deckView } from "./overview.tsx";

let restore = () => {};
afterEach(() => restore());

// Mosaic was retired on 2026-12-07 with no migration: a stored "mosaic" reads as Terminals and
// stays on disk until the next view the user opens overwrites it.
test("a stored mosaic view opens Terminals and is not rewritten; canvas is kept", () => {
  const m = memoryStorage("local", { "aos.mesa.view": "mosaic" });
  restore = m.restore;
  expect(deckView.get()).toBe("terminals");
  expect(m.data.get("aos.mesa.view")).toBe("mosaic");
  m.data.set("aos.mesa.view", "canvas");
  expect(deckView.get()).toBe("canvas");
});
