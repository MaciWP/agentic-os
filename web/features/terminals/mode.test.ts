import { describe, expect, test } from "bun:test";
import { boxText, type Mode, modeOf, walk } from "./mode.ts";

const RULE = "─".repeat(60);
const screen = (footer: string, above = "✻ Worked for 6m 25s") =>
  [above, " Opus 5.5  ctx 19% · 5h 14%", RULE, "❯ ", RULE, footer, "", ""].join("\n");

describe("modeOf", () => {
  test("reads each mode from the footer Claude Code draws", () => {
    for (const [footer, mode] of [
      ["  ⏸ manual mode on (shift+tab to cycle) · ← for agents", "manual"],
      ["  ⏵⏵ accept edits on (shift+tab to cycle)", "accept"],
      ["  ⏸ plan mode on (shift+tab to cycle)", "plan"],
      ["  ⏵⏵ bypass permissions on (shift+tab to cycle) · PR #385", "bypass"],
      ["  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt", "auto"],
      ["  ⏵⏵ don't ask on (shift+tab to cycle)", "dontAsk"],
    ] as const)
      expect(modeOf(screen(footer))).toBe(mode);
  });

  test("a narrow terminal cuts what follows the mode, not the mode", () => {
    expect(modeOf(screen("  ⏵⏵ bypass permissions on (shift+tab"))).toBe("bypass");
    expect(modeOf(screen("  ⏸ plan mode on"))).toBe("plan");
  });

  test("a status line below the footer does not hide it", () => {
    expect(modeOf(`${screen("  ⏸ plan mode on (shift+tab to cycle)")}\n ◆ Opus 5.5 · medio`)).toBe(
      "plan",
    );
  });

  test("no footer, no mode: a dialog, an empty screen, the words quoted in the conversation", () => {
    expect(modeOf(undefined)).toBeNull();
    expect(modeOf("")).toBeNull();
    expect(
      modeOf(
        ["Do you want to proceed?", "❯ 1. Yes", "  2. No", "", "Esc to cancel · Tab to amend"].join(
          "\n",
        ),
      ),
    ).toBeNull();
    // Quoted mid-line, and far above the last lines.
    expect(modeOf(screen("  ? for shortcuts", "it said ⏸ plan mode on and went on"))).toBeNull();
    expect(
      modeOf(["  ⏸ plan mode on", ...Array.from({ length: 9 }, (_, i) => `line ${i}`)].join("\n")),
    ).toBeNull();
  });
});

// A fake Claude: its cycle, where it is, and what a read gives.
function claude(cycle: Mode[], at = 0, opts: { deaf?: boolean; asksAfter?: number } = {}) {
  let presses = 0;
  let hidden = false;
  const io = {
    read: async () => (hidden ? null : (cycle[at] ?? null)),
    press: async () => {
      presses++;
      if (!opts.deaf) at = (at + 1) % cycle.length;
    },
    allowed: async () => opts.asksAfter === undefined || presses < opts.asksAfter,
    wait: async () => {},
  };
  return {
    io,
    presses: () => presses,
    mode: () => cycle[at],
    hide: () => {
      hidden = true;
    },
  };
}
const CYCLE: Mode[] = ["manual", "accept", "plan", "bypass", "auto"];

describe("walk", () => {
  test("presses until the mode asked for, and no more", async () => {
    const c = claude(CYCLE, 4);
    expect(await walk("plan", c.io)).toBe("there");
    expect(c.presses()).toBe(3);
    expect(c.mode()).toBe("plan");
  });

  test("already there: nothing is pressed", async () => {
    const c = claude(CYCLE, 2);
    expect(await walk("plan", c.io)).toBe("there");
    expect(c.presses()).toBe(0);
  });

  test("one step goes to whatever comes next", async () => {
    const c = claude(CYCLE, 4);
    expect(await walk(null, c.io)).toBe("there");
    expect(c.presses()).toBe(1);
    expect(c.mode()).toBe("manual");
  });

  test("a mode the session's cycle lacks: once round, back where it was", async () => {
    const c = claude(["manual", "accept", "plan"], 1);
    expect(await walk("bypass", c.io)).toBe("absent");
    expect(c.presses()).toBe(3);
    expect(c.mode()).toBe("accept");
  });

  test("a screen that cannot be read sends nothing", async () => {
    const c = claude(CYCLE);
    c.hide();
    expect(await walk("plan", c.io)).toBe("unread");
    expect(c.presses()).toBe(0);
  });

  test("an agent that asks gets no key, also when it starts asking half way", async () => {
    const asking = claude(CYCLE, 0, { asksAfter: 0 });
    expect(await walk("plan", asking.io)).toBe("blocked");
    expect(asking.presses()).toBe(0);
    const later = claude(CYCLE, 0, { asksAfter: 1 });
    expect(await walk("plan", later.io)).toBe("blocked");
    expect(later.presses()).toBe(1);
  });

  test("a key that changes nothing stops the walk after one press", async () => {
    const c = claude(CYCLE, 0, { deaf: true });
    expect(await walk("plan", c.io)).toBe("stuck");
    expect(c.presses()).toBe(1);
  });
});

describe("boxText", () => {
  const rule = "─".repeat(60);
  test("the words in Claude's prompt box, wrapped lines joined", () => {
    expect(boxText(["hola", rule, "❯ ", rule, "  ⏸ plan mode on"].join("\n"))).toBe("");
    expect(
      boxText(
        [
          "hola",
          rule,
          "❯ Write an essay about",
          "  terminals, no tools.",
          rule,
          "  ⏸ plan mode on",
        ].join("\n"),
      ),
    ).toBe("Write an essay about terminals, no tools.");
  });
  test("no box on the screen is null, never an empty box", () => {
    expect(boxText(undefined)).toBeNull();
    expect(boxText("Do you want to proceed?\n❯ 1. Yes\n  2. No")).toBeNull();
    expect(boxText([rule, "  1. Yes", rule].join("\n"))).toBeNull();
  });
});
