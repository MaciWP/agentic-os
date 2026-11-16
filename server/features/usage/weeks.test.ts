import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageWeeks } from "../../../shared/usage-weeks.ts";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import type { Services } from "../../deps.ts";
import { ObjectiveStore } from "../objectives/store.ts";
import { UsageIngest } from "./ingest.ts";
import { usageRoutes } from "./routes.ts";
import { MARKS, usageWeeks, WEEKS } from "./weeks.ts";

// The quota week resets on Fridays at 18:00 UTC; the current one runs to 30 Oct.
const PLAN = { weeklyResetAt: "2026-10-30T18:00:00.000Z", now: new Date("2026-10-27T12:00:00Z") };
// One dollar per million output tokens, for every Claude model.
const config = ConfigSchema.parse({
  pricing: { claude: { input: 0, output: 1, cacheRead: 0, cacheWrite: 0 } },
});
const NO_LOGS = { runs: [], unreadable: 0, errors: [], files: 0 };
const NO_POSE = { files: [], unreadable: 0, errors: [] };

let n = 0;
function call(
  db: ReturnType<typeof openDb>,
  at: string,
  usd: number,
  { role = "call", agent = "", model = "claude-opus-5-5", effort = "" } = {},
) {
  db.query(
    `INSERT INTO agent_usage (harness, id, session_id, place_id, agent, skill, model, at, role,
       effort, input, cache_read, cache_write, cache_write_1h, output)
     VALUES ('claude', ?, 's-1', 1, ?, '', ?, ?, ?, ?, 0, 0, 0, 0, ?)`,
  ).run(`u${n++}`, agent, model, at, role, effort, usd * 1e6);
}

test("each week: the advisor's and the subagents' spend and the lead's levels; an empty week is null", async () => {
  const db = openDb(":memory:");
  db.query("INSERT INTO agent_places (id, cwd, branch) VALUES (1, '/r/app', '')").run();
  // The week of 16 Oct: 10 $ in all, 2 $ of advisor, 4 $ of subagents, 3 $ of them off Opus.
  call(db, "2026-10-20T10:00:00.000Z", 4, { effort: "high" });
  call(db, "2026-10-20T10:01:00.000Z", 2, { role: "advisor" });
  call(db, "2026-10-20T10:02:00.000Z", 1, { agent: "Explore" });
  call(db, "2026-10-20T10:03:00.000Z", 3, { agent: "Explore", model: "claude-haiku-5-5" });
  call(db, "2026-10-21T10:00:00.000Z", 0, { effort: "xhigh" });
  call(db, "2026-10-21T10:01:00.000Z", 0, { effort: "medium" });
  const w = await usageWeeks(db, config, null, NO_POSE, NO_LOGS, PLAN);
  expect(UsageWeeks.parse(w)).toEqual(w);
  expect(w.weeks).toHaveLength(WEEKS);
  expect(w.weeks.map((x) => x.from.slice(0, 10))).toEqual([
    "2026-09-11",
    "2026-09-18",
    "2026-09-25",
    "2026-10-02",
    "2026-10-09",
    "2026-10-16",
    "2026-10-23",
  ]);
  const week = w.weeks[5];
  expect(week?.usd).toEqual({
    total: 10,
    advisor: 2,
    advisorGauged: 0,
    subagent: 4,
    subagentOffOpus: 3,
  });
  // The main session's calls with a level: high, xhigh and medium.
  expect(week?.lead).toEqual({ calls: 3, high: 2, xhigh: 1 });
  // No Log Pose, judge or router in it: null, never zero.
  expect([week?.floor, week?.gauge, week?.judge, week?.hook, week?.mod]).toEqual([
    null,
    null,
    null,
    null,
    null,
  ]);
  expect(w.weeks[6]?.usd).toBeNull();
  expect(w.weeks[6]?.lead).toBeNull();
  expect([w.logPoseSince, w.baseline]).toEqual([null, null]);
  expect(w.marks.length).toBeGreaterThan(0);
});

test("the route answers the weeks the page parses", async () => {
  const db = openDb(":memory:");
  const home = mkdtempSync(join(tmpdir(), "aos-weeks-"));
  try {
    const ingest = new UsageIngest({ db, home, grokUsage: null });
    const app = usageRoutes(
      { config, db, objectives: new ObjectiveStore(db) } as Services,
      ingest,
      undefined,
      async () => ({ windows: [], updatedAt: PLAN.now.toISOString() }),
      home,
    );
    const res = await app.request("/weeks");
    expect(res.status).toBe(200);
    const body = UsageWeeks.parse(await res.json());
    expect(body.weeks).toHaveLength(WEEKS);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the marks are dated in order, the last one Log Pose 0.3.14–0.3.16", () => {
  const at = MARKS.map((m) => m.at);
  expect(at).toEqual([...at].sort());
  expect(MARKS.at(-1)).toEqual({
    at: "2026-11-15T07:13:00.000Z",
    label: "0.3.14–0.3.16 installed: + and _ prefixes; advisor gauge capped at 1",
  });
});
