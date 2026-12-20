import { describe, expect, test } from "bun:test";
import { figures, keepHud, keepRead, lastHuds } from "./hud-strip.tsx";

describe("lastHuds", () => {
  test("keeps the last figures per terminal, past the strip that read them", () => {
    const a = { context: 72 };
    const b = { context: 10 };
    keepHud("t-a", a);
    keepHud("t-b", b);
    expect(lastHuds.get().get("t-a")).toBe(a);
    expect(lastHuds.get().get("t-b")).toBe(b);
    // A screen without the bar drops that terminal's entry, and only that one.
    keepHud("t-a", null);
    expect(lastHuds.get().has("t-a")).toBe(false);
    expect(lastHuds.get().get("t-b")).toBe(b);
  });

  test("the same figures again change nothing, so nothing listening wakes", () => {
    const hud = { context: 5 };
    keepHud("t-c", hud);
    const before = lastHuds.get();
    let woke = 0;
    const stop = lastHuds.subscribe(() => woke++);
    keepHud("t-c", hud);
    // Nor does dropping a terminal that has no entry.
    keepHud("t-none", null);
    stop();
    expect(lastHuds.get()).toBe(before);
    expect(woke).toBe(0);
  });

  test("a strip mounted before its first read, or while an ask is open, keeps the last figures", () => {
    const good = { context: 72 };
    const bar = "CONTEXTO 10 %  GASTO $1,00";
    keepHud("t-d", good);
    keepRead("t-d", false, undefined);
    keepRead("t-d", true, bar);
    expect(lastHuds.get().get("t-d")).toBe(good);
    // A real read replaces them.
    keepRead("t-d", false, bar);
    expect(lastHuds.get().get("t-d")).toEqual({ context: 10, cost: "$1,00" });
  });
});

describe("figures", () => {
  test("a Codex terminal's: the plan windows without a hud, and the context its rollout gives", () => {
    const windows = [
      { minutes: 300, percent: 12, resetAt: null },
      { minutes: 10080, percent: 40, resetAt: null },
    ];
    expect(figures(null, windows).map((f) => f.section)).toEqual(["limits", "limits"]);
    const withContext = figures({ context: 9 }, windows);
    expect(withContext.find((f) => f.key === "context")?.value).toBe("9 %");
    expect(withContext.filter((f) => f.section === "limits")).toHaveLength(2);
  });

  test("the account's windows read in More unless one is about to fill; a renewed one not at all", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    const windows = [
      { minutes: 300, percent: 91, resetAt: "2026-12-15T14:00:00Z" },
      { minutes: 10080, percent: 37, resetAt: "2026-12-19T00:00:00Z" },
    ];
    const shown = figures(null, windows, now);
    expect(shown.map((f) => [f.key, f.value, Boolean(f.aside)])).toEqual([
      ["five", "91 %", false],
      ["w10080", "37 %", true],
    ]);
    // A minute past its reset, the 97 % belongs to the window that ended: no number, as in the
    // status bar, never the old figure.
    const old = [{ minutes: 300, percent: 97, resetAt: "2026-12-15T11:59:00Z" }];
    expect(figures(null, old, now)).toEqual([]);
  });
});
