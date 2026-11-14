import { expect, test } from "bun:test";
import { renderWith } from "../../test-render.tsx";
import { compareOf, LogPose } from "./logpose.tsx";
import { view } from "./test-fixtures.ts";

test("hook against Log Pose: each row better or worse by its own direction", () => {
  const rows = Object.fromEntries(compareOf(view()).map((r) => [r.name, [r.before, r.after]]));
  expect(rows["Latency (median)"]).toEqual([5000, 1800]);
  expect(rows["Skill hits"]).toEqual([0.3, 0.5]);
  expect(rows.Missed).toEqual([0.3, 0.4]);
  expect(rows["No answer or error"]).toEqual([0.05, 0]);
  // Each by its own rule: the hook's notes with a tool call after them, the mod's answers.
  expect(rows["Arrives on time"]).toEqual([0.9, 1]);
  // The mod's cost comes from its tokens: 0,0312 $ over 12 prompts.
  expect(rows["Cost per prompt"]).toEqual([0.002, 0.0026]);
  // Calls with no level stay out of the share at high or more.
  expect(rows["Calls at high or above"]).toEqual([0.75, 0.1]);
});

test("the view: deltas marked better or worse, targets, the balance and a small-sample warning", async () => {
  const html = await renderWith(<LogPose v={view()} />, []);
  expect(html).toContain("Small sample");
  expect(html).toContain("12 classified prompts");
  // Faster and a better hit are wins; more misses and a dearer prompt are losses.
  expect(html).toMatch(/better<\/span>(<!-- -->)?−(<!-- -->)?3.2\ss/);
  expect(html).toMatch(/better<\/span>(<!-- -->)?\+(<!-- -->)?20 pp/);
  expect(html).toMatch(/worse<\/span>(<!-- -->)?\+(<!-- -->)?10 pp/);
  // Fewer calls at high is a change to read, with no verdict of its own.
  expect(html).toMatch(/<td[^>]*>(<span[^>]*>)?−(<!-- -->)?65 pp/);
  // The mod is on time by construction: no target of its own, its failures go elsewhere.
  expect(html).toMatch(/Arrives on time.*?by construction/s);
  expect(html).not.toMatch(/Arrives on time[^<]*<[^>]*>[^<]*goal/);
  // 7 at gauge 0 and 1 at gauge 3 called the advisor as asked: 8 of 12, with no goal yet.
  expect(html).toMatch(/Gauge followed.*?66.7.*?no goal yet: nothing before Log Pose/s);
  expect(html).toMatch(/8 of 12<\/dt><dd[^>]*>turns that called the advisor/);
  // No pass of the judge yet: its figures say so, and the button says its price.
  expect(html).toMatch(/Effort hit rate.*?no judge verdicts/s);
  expect(html).toContain("0 of 14 turns in this period have a verdict");
  expect(html).toMatch(/Judge this period · ≈\$0.08/);
  expect(html).toContain("a judge pass is missing");
  // The floor is the user's: told apart, neither hit nor miss.
  expect(html).toContain("Your fixed level (high) raised 4 of 12 prompts");
  // Cache breaks moved to Health.
  expect(html).not.toContain("Cache breaks");
  // The balance: 11 prompts at low or medium, 3 at high.
  expect(html).toMatch(/11<\/dt><dd[^>]*>prompts at low or medium/);
  expect(html).toMatch(/3<\/dt><dd[^>]*>prompts at high or above/);
  expect(html).toContain("needs design");
  expect(html).toContain('aria-label="Levels by difficulty"');
  expect(html).toContain("continuation");
});

test("enough prompts drop the warning; no mod run at all says the hook still reads them", async () => {
  expect(await renderWith(<LogPose v={view({ classified: 40 })} />, [])).not.toContain(
    "Small sample",
  );
  expect(await renderWith(<LogPose v={null} />, [])).toContain("the router still runs on the hook");
});
