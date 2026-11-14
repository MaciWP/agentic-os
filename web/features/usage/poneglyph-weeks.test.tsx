import { afterEach, expect, test } from "bun:test";
import type { QueryClient } from "@tanstack/react-query";
import type { PoneglyphWeek, PoneglyphWeeks } from "../../../shared/usage-poneglyph.ts";
import { renderWith } from "../../test-render.tsx";
import { PONEGLYPH_HARNESSES, poneglyphView } from "./poneglyph-view.ts";
import { PoneglyphWeeksSection } from "./poneglyph-weeks.tsx";

// 27 Oct: the last week is in progress.
const NOW = Date.parse("2026-10-27T12:00:00.000Z");
const WEEK = 7 * 86_400_000;
const FIRST = Date.parse("2026-09-11T18:00:00.000Z");

// Seven quota weeks: nothing read before the week of 2 Oct, then four weeks of Claude and Codex
// data, with no hook run recorded in the week of 9 Oct; nothing ever read from Grok.
function fixture(): PoneglyphWeeks {
  const weeks: PoneglyphWeek[] = Array.from({ length: 7 }, (_, i) => ({
    from: new Date(FIRST + i * WEEK).toISOString(),
    to: new Date(FIRST + (i + 1) * WEEK).toISOString(),
    sessions: { claude: null, codex: null, grok: null },
    codexStarted: null,
    slash: null,
    skills: null,
    blocks: null,
    hookFaults: null,
    hookRuns: { claude: null, codex: null, grok: null },
    skillUsd: null,
    context: { rules: null, hooks: null, skills: null },
    kept: { doctrine: null, style: null },
    reminders: null,
  }));
  for (const i of [3, 4, 5, 6]) {
    const w = weeks[i];
    if (!w) continue;
    w.sessions = { claude: 40 + i, codex: i - 3, grok: null };
    w.slash = { k: 4, n: 40 + i };
    w.skills = { k: 20, n: 40 + i };
    w.blocks = { k: 30, n: 10_000 };
    w.hookFaults = i === 4 ? null : { k: 2, n: 1_000 };
    w.skillUsd = { k: 200, n: 800 };
    w.codexStarted = 2;
    w.context = { rules: null, hooks: { k: 300 * 50, n: 50 }, skills: { k: 2048 * 10, n: 10 } };
    w.kept = { doctrine: { k: 9, n: 10 }, style: { k: 3, n: 4 } };
  }
  // Codex's runs, recorded from the week of 16 Oct.
  for (const i of [5, 6]) {
    const w = weeks[i];
    if (w) w.hookRuns.codex = { runs: 10, faults: 1, blocks: 2, p95: 40 + i };
  }
  return {
    weeks,
    marks: [
      { at: "2026-09-24T13:56:00.000Z", label: "Output style v5.4: ROBIN line, bold first line" },
      { at: "2026-10-15T22:27:00.000Z", label: "Log Pose replaces the hook" },
      // Outside the span: left out.
      { at: "2026-08-01T00:00:00.000Z", label: "Before the window" },
    ],
    hooks: ["remote-git-gate.ts", "security-gate.ts"],
    runLogFrom: null,
  };
}

const LANES = ["you", "context", "spend", "runs", "quality"];

test("every harness gets the same five lanes", () => {
  for (const h of PONEGLYPH_HARNESSES)
    expect(poneglyphView(fixture(), h, NOW).lanes.map((l) => l.key)).toEqual(LANES);
});

test("Claude: shares with their band, a week with no count a gap, the week in progress hollow", () => {
  const v = poneglyphView(fixture(), "claude", NOW);
  const runs = v.lanes.find((l) => l.key === "runs");
  const faults = runs?.figures.find((f) => f.key === "hookFaults");
  // No hook run recorded in the week of 9 Oct: a gap, never a zero.
  expect(faults?.lines[0]?.points.map((p) => p.week)).toEqual([3, 5, 6]);
  expect(faults?.lines[0]?.points.map((p) => p.open)).toEqual([false, false, true]);
  expect(faults?.counts).toBe(true);
  expect(faults?.sub).toContain("the 2 hooks settings.json runs");
  // Spend is dollars: a share with no band.
  const spend = v.lanes.find((l) => l.key === "spend")?.figures[0];
  expect(spend?.now?.value).toBe(0.25);
  expect(spend?.counts).toBe(false);
  // Sessions are a plain number per week, drawn only from the first week the ingest read.
  const sessions = v.lanes[0]?.figures.find((f) => f.key === "sessions");
  expect(sessions?.unit).toBe("number");
  expect(sessions?.lines[0]?.points.map((p) => [p.week, p.value])).toEqual([
    [3, 43],
    [4, 44],
    [5, 45],
    [6, 46],
  ]);
  // Bytes over what they spread across; the run log's figures wait for a week it covers whole.
  const context = v.lanes.find((l) => l.key === "context");
  expect(context?.figures.map((f) => [f.key, f.now?.value])).toEqual([
    ["skills", 20 / 46],
    ["hookBytes", 300],
    ["skillKb", 2],
  ]);
  expect(context?.text).toBe(
    "Hooks add 300 bytes per prompt; 43.5% of the sessions loaded a skill.",
  );
  expect(context?.missing?.map((m) => m.label)).toEqual([
    "Instruction files loaded, KB per session",
  ]);
  const quality = v.lanes.find((l) => l.key === "quality");
  expect(quality?.figures.map((f) => [f.key, f.now?.value, f.counts])).toEqual([
    ["keptStyle", 0.75, true],
    ["keptDoctrine", 0.9, true],
  ]);
  expect(v.marks.map((m) => [m.n, m.label])).toEqual([
    [1, "Output style v5.4: ROBIN line, bold first line"],
    [2, "Log Pose replaces the hook"],
  ]);
});

test("Codex: its own sessions and those another tool started, its hook runs; the rest not measurable", () => {
  const v = poneglyphView(fixture(), "codex", NOW);
  expect(v.lanes.flatMap((l) => l.figures.map((f) => f.key))).toEqual([
    "sessions",
    "hookP95",
    "runFaults",
  ]);
  const sessions = v.lanes[0]?.figures[0];
  expect(sessions?.lines.map((l) => l.points.map((p) => p.value))).toEqual([
    [0, 1, 2, 3],
    [2, 2, 2, 2],
  ]);
  for (const lane of v.lanes) expect(lane.missing?.length).toBeGreaterThan(0);
  const runs = v.lanes.find((l) => l.key === "runs");
  expect(runs?.figures[0]?.lines[0]?.points.map((p) => [p.week, p.value])).toEqual([
    [5, 45],
    [6, 46],
  ]);
  expect(runs?.figures[1]?.now?.value).toBe(0.1);
  expect(runs?.missing?.[0]?.why).toBe("a hook Codex kills writes no line to the run log");
});

test("Grok, never read: no figure at all, its sessions not measurable", () => {
  const v = poneglyphView(fixture(), "grok", NOW);
  expect(v.lanes.flatMap((l) => l.figures)).toEqual([]);
  expect(v.lanes[0]?.text).toBe("No Grok sessions read yet.");
  expect(v.lanes[0]?.missing?.[0]).toEqual({
    label: "Sessions",
    why: "the ingest has read no Grok call yet",
  });
});

test("the tab opens on Claude, with the harness picker and the changes", async () => {
  const html = await renderWith(<PoneglyphWeeksSection />, [[["usage", "poneglyph"], fixture()]]);
  expect(html).toContain("Cost and effect, week by week");
  expect(html).toMatch(/aria-pressed="true"[^>]*>Claude/);
  expect(html).toContain("Sessions you work in");
  expect(html).toContain("not measurable");
  expect(html).toContain("Output style v5.4");
  expect(html).not.toContain("Before the window");
  // A figure's one line is not named again in its legend: the name shows once, the band stays.
  const [, style = ""] = html.split(">Output style rule checks kept<");
  expect(html.split(">Output style rule checks kept<")).toHaveLength(2);
  expect(style.slice(0, style.indexOf("Opus, Sonnet and Haiku turns that ended"))).toContain(
    "95 % band",
  );
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("the tab reads the weeks through zod: a body that is not weeks is an error", async () => {
  let answer: unknown = fixture();
  globalThis.fetch = (async () => Response.json(answer)) as unknown as typeof fetch;
  let client: QueryClient | undefined;
  await renderWith(<PoneglyphWeeksSection />, [], (c) => {
    client = c;
  });
  const read = () =>
    client
      ?.getQueryCache()
      .find({ queryKey: ["usage", "poneglyph"] })
      ?.fetch();
  expect(((await read()) as PoneglyphWeeks | undefined)?.weeks).toHaveLength(7);
  answer = { weeks: "none" };
  await expect(read()).rejects.toThrow();
});
