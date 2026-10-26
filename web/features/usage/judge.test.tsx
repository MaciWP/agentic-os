import { expect, test } from "bun:test";
import type { JudgeRun } from "../../../server/features/usage/judge.ts";
import { renderWith } from "../../test-render.tsx";
import { AdvisorFit, Dictation, EffortFit, JudgeNote, LevelSignals } from "./judge.tsx";
import { judge, pose } from "./test-fixtures.ts";

const LAST: JudgeRun = {
  id: "r1",
  from: "2026-10-12T22:00:00.000Z",
  to: "2026-10-19T22:00:00.000Z",
  trigger: "auto",
  state: "capped",
  turns: 40,
  judged: 30,
  unmatched: 2,
  usd: 5,
  error: null,
  startedAt: "2026-10-20T08:00:00.000Z",
  finishedAt: "2026-10-20T08:10:00.000Z",
};

const JUDGED = judge({
  judged: 10,
  effort: { chosen: { under: 2, ok: 7, over: 1 }, applied: { under: 0, ok: 5, over: 5 } },
  byChosen: [
    { effort: "medium", under: 2, ok: 4, over: 0 },
    { effort: "high", under: 0, ok: 3, over: 1 },
  ],
  gauge: { under: 1, ok: 6, over: 1 },
  fixes: {
    ok: 2,
    wrong: 1,
    missed: 3,
    missedTop: [
      { word: "pose", count: 2 },
      { word: "zot", count: 1 },
    ],
  },
  worst: [
    {
      at: "2026-10-20T09:00:00.000Z",
      chosen: "medium",
      applied: "high",
      judged: "xhigh",
      why: "A migration with real data.",
      prompt: "migrate the table of",
    },
  ],
  last: LAST,
});

test("effort: a bar per level the mod chose, the level that ran, and the furthest turns", async () => {
  const html = await renderWith(<EffortFit j={JUDGED} floor="high" />);
  expect(html).toContain("4 of 6 · 66.7");
  expect(html).toContain("3 of 4 · 75");
  expect(html).toContain('title="medium · falls short: 2 of 6"');
  expect(html).toMatch(
    /With your level fixed \(high\), the level(<!-- -->)? that ran is on target/,
  );
  expect(html).toMatch(/overshoots in(<!-- -->)? (<!-- -->)?5/);
  expect(html).toContain("The turn furthest from the judge");
  expect(html).toContain("mod medium · ran high · judge xhigh");
  expect(html).toContain("“migrate the table of”");
  expect(await renderWith(<EffortFit j={judge()} floor={null} />)).toContain(
    "No judge verdicts in this period.",
  );
});

test("the judge's note: the last pass, cut at the cap, and the button", async () => {
  const html = await renderWith(<JudgeNote j={JUDGED} />);
  expect(html).toContain("10 of 14 turns in this period have a verdict");
  expect(html).toContain("Each Monday it judges only the previous week");
  expect(html).toContain("(automatic)");
  expect(html).toContain("30 of 40 turns, $5.00");
  expect(html).toContain("Stopped at the $5 cap.");
  expect(html).toContain("2 turns not judged");
  expect(html).toMatch(/<button[^>]*>Repeat · ≈\$0.08<\/button>/);
  // While a pass runs, and on a server that cannot call Claude, the button is off.
  const running = await renderWith(<JudgeNote j={judge({ running: true })} />);
  expect(running).toMatch(/<button[^>]*disabled=""[^>]*>Judging…<\/button>/);
  const off = await renderWith(<JudgeNote j={judge({ available: false, auto: false })} />);
  expect(off).toMatch(/<button[^>]*disabled=""[^>]*title="This server cannot call Claude"/);
  expect(off).toContain("The Monday pass is off");
  const failed = await renderWith(
    <JudgeNote j={judge({ last: { ...LAST, state: "failed", error: "boom" } })} />,
  );
  expect(failed).toContain('role="alert"');
  expect(failed).toContain("Failed: boom.");
});

test("the advisor: as asked per gauge, a dash where a gauge cannot miss, and the judge's gauge", async () => {
  const html = await renderWith(<AdvisorFit r={pose()} j={JUDGED} />);
  expect(html).toContain("before the plan, when stuck and before finishing");
  expect(html).toContain("7 · 87.5");
  // Gauge 0 cannot fall short and gauge 3 cannot go over.
  const cells = [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].slice(1).map((m) => m[1] ?? "");
  expect(cells[0]).toMatch(/>—<\/td><td[^>]*>1<\/td>/);
  expect(cells[1]).toMatch(/>3<\/td><td[^>]*>—<\/td>/);
  expect(html).toContain("$0.40");
  expect(html).toContain("The judge would set the same gauge in 6 of 8 turns");
});

test("dictation: the pairs, the judge's verdict on them and what stayed misheard", async () => {
  const html = await renderWith(<Dictation r={pose()} j={JUDGED} />);
  expect(html).toContain("3 fixes in 2 of 12 classified prompts");
  expect(html).toContain("biom → Biome");
  expect(html).toContain("×2");
  expect(html).toContain("The judge accepts 2 of 3 fixes.");
  expect(html).toContain("3 words were left unfixed: pose ×2, zot.");
  const none = await renderWith(
    <Dictation
      r={pose({ dictation: { prompts: 0, total: 0, logged: 0, pairs: [] } })}
      j={judge()}
    />,
  );
  expect(none).toContain("the mod stores them since its version 0.3.2");
});

test("leads per level, with the rules that make them", async () => {
  const html = await renderWith(<LevelSignals r={pose()} />);
  expect(html).toContain("$0.30");
  expect(html).toContain("low or medium with 20 steps or more");
  expect(html).toContain("high or above with 2 steps or fewer and 1 tool at most");
});
