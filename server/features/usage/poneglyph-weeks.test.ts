import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PoneglyphWeeks } from "../../../shared/usage-poneglyph.ts";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import type { Services } from "../../deps.ts";
import { ObjectiveStore } from "../objectives/store.ts";
import { ruleSource } from "./compliance.ts";
import { RUN_ID } from "./hook-runs.ts";
import { UsageIngest } from "./ingest.ts";
import { PONEGLYPH_MARKS, poneglyphHooks, poneglyphWeeks, WORK_CALLS } from "./poneglyph-weeks.ts";
import { usageRoutes } from "./routes.ts";
import { MARKS, WEEKS } from "./weeks.ts";

// The quota week resets on Fridays at 18:00 UTC; the current one runs to 30 Oct.
const PLAN = { weeklyResetAt: "2026-10-30T18:00:00.000Z", now: new Date("2026-10-27T12:00:00Z") };
// One dollar per million output tokens, for every Claude model.
const config = ConfigSchema.parse({
  pricing: { claude: { input: 0, output: 1, cacheRead: 0, cacheWrite: 0 } },
});

let n = 0;
type Db = ReturnType<typeof openDb>;
function call(
  db: Db,
  at: string,
  session: string,
  { harness = "claude", usd = 0, skill = "", place = 1 },
) {
  db.query(
    `INSERT INTO agent_usage (harness, id, session_id, place_id, agent, skill, model, at, role,
       effort, input, cache_read, cache_write, cache_write_1h, output)
     VALUES (?, ?, ?, ?, '', ?, 'claude-opus-5-5', ?, 'call', '', 0, 0, 0, 0, ?)`,
  ).run(harness, `u${n++}`, session, place, skill, at, usd * 1e6);
}
// A session you work in: WORK_CALLS calls, a dollar in all.
function work(db: Db, at: string, session: string) {
  for (let i = 0; i < WORK_CALLS; i++) call(db, at, session, { usd: 1 / WORK_CALLS });
}
function event(db: Db, at: string, session: string, kind: string, name: string, detail = "") {
  db.query(
    `INSERT INTO agent_events (harness, id, kind, session_id, place_id, agent, name, detail, ms, at)
     VALUES ('claude', ?, ?, ?, 1, '', ?, ?, NULL, ?)`,
  ).run(`e${n++}`, kind, session, name, detail, at);
}

test("each week: Claude's shares of sessions, tool calls, hook runs and spend; an empty one is null", async () => {
  const db = openDb(":memory:");
  db.query("INSERT INTO agent_places (id, cwd, branch) VALUES (1, '/r/app', '')").run();
  db.query("INSERT INTO agent_places (id, cwd, branch) VALUES (2, '/private/tmp/run', '')").run();
  // The week of 16 Oct: four Claude sessions you work in, one Codex and one Grok.
  const at = "2026-10-20T10:00:00.000Z";
  for (const s of ["a", "b", "c", "d"]) work(db, at, s);
  call(db, at, "a", { usd: 3, skill: "dev-workflow" });
  call(db, at, "x", { harness: "codex" });
  call(db, at, "y", { harness: "grok" });
  // Headless runs: one too short, one in a temporary folder, with a Codex consultation there.
  call(db, at, "h", { usd: 5 });
  for (let i = 0; i < WORK_CALLS; i++) call(db, at, "t", { usd: 1, place: 2 });
  call(db, at, "tc", { harness: "codex", place: 2 });
  // A slash command in one session; one in a headless run and one in a session with no call
  // that week are left out.
  event(db, at, "a", "command", "/clear");
  event(db, at, "h", "command", "/clear");
  event(db, at, "z", "command", "/clear");
  // Skills loaded in two sessions, twice in one.
  event(db, at, "a", "skill", "dev-workflow");
  event(db, at, "a", "skill", "natural-writing");
  event(db, at, "b", "skill", "dev-workflow");
  // Four tool calls, one blocked; a headless run's block is left out.
  for (let i = 0; i < 4; i++) event(db, at, "a", "tool", "Bash");
  event(db, at, "a", "hook", "PreToolUse:Bash", "block");
  event(db, at, "t", "tool", "Bash");
  event(db, at, "t", "hook", "PreToolUse:Bash", "block");
  // Runs of an installed hook, one timed out; another harness's hook is not Poneglyph's.
  event(db, at, "a", "hook", "turn-nudges.ts", "ok");
  event(db, at, "a", "hook", "turn-nudges.ts", "timeout");
  event(db, at, "a", "hook", "claude-hook.sh", "error");

  const w = await poneglyphWeeks(db, config, { names: ["turn-nudges.ts"], async: [] }, PLAN);
  expect(PoneglyphWeeks.parse(w)).toEqual(w);
  expect(w.weeks).toHaveLength(WEEKS);
  const week = w.weeks[5];
  expect(week?.from).toBe("2026-10-16T18:00:00.000Z");
  expect(week?.sessions).toEqual({ claude: 4, codex: 1, grok: 1 });
  expect(week?.slash).toEqual({ k: 1, n: 4 });
  expect(week?.skills).toEqual({ k: 2, n: 4 });
  expect(week?.blocks).toEqual({ k: 1, n: 4 });
  expect(week?.hookFaults).toEqual({ k: 1, n: 2 });
  expect(week?.skillUsd).toEqual({ k: 3, n: 7 });
  // Before each harness's first call read, its sessions are unknown; after it, none is zero.
  expect(w.weeks[4]?.sessions).toEqual({ claude: null, codex: null, grok: null });
  // Nothing in the current week: the shares are null, never zero.
  const empty = w.weeks[6];
  expect(empty?.sessions).toEqual({ claude: 0, codex: 0, grok: 0 });
  expect([empty?.slash, empty?.skills, empty?.blocks, empty?.hookFaults, empty?.skillUsd]).toEqual([
    null,
    null,
    null,
    null,
    null,
  ]);
});

// A run record, as hook-runs.ts writes them.
function ran(
  db: Db,
  at: string,
  harness: string,
  session: string,
  name: string,
  detail: string,
  ms: number,
) {
  db.query(
    `INSERT INTO agent_events (harness, id, kind, session_id, place_id, agent, name, detail, ms, at)
     VALUES (?, ?, 'hook', ?, 1, '', ?, ?, ?, ?)`,
  ).run(harness, `run:${n++}`, session, name, detail, ms, at);
}

test("run records: Claude's in a week the log covers whole, Codex's and Grok's; async hooks left out", async () => {
  const db = openDb(":memory:");
  db.query("INSERT INTO agent_places (id, cwd, branch) VALUES (1, '/r/app', '')").run();
  const at = "2026-10-20T10:00:00.000Z";
  work(db, at, "a");
  call(db, at, "h", {});
  // Codex: one session of its own CLI, one Claude Code started.
  call(db, at, "x", { harness: "codex" });
  call(db, at, "y", { harness: "codex" });
  const source = db.query(
    "INSERT INTO agent_sources (path, harness, session_id, read_bytes, size, mtime, state) VALUES (?, 'codex', ?, 1, 1, 1, ?)",
  );
  source.run("/x", "x", JSON.stringify({ originator: "codex_cli_rs" }));
  source.run("/y", "y", JSON.stringify({ originator: "Claude Code" }));
  call(db, at, "g", { harness: "grok" });
  // The log starts in the week of 9 Oct, so the week of 16 Oct is the first it covers whole.
  ran(db, "2026-10-10T10:00:00.000Z", "claude", "a", "turn-nudges.ts", "ok", 10);
  for (const [detail, ms] of [
    ["ok", 10],
    ["ok", 20],
    ["error", 30],
  ] as const)
    ran(db, at, "claude", "a", "turn-nudges.ts", detail, ms);
  ran(db, at, "claude", "a", "prompt-router.ts", "ok", 900);
  ran(db, at, "claude", "h", "turn-nudges.ts", "error", 5);
  ran(db, at, "codex", "x", "native-hook.ts", "block", 5);
  ran(db, at, "grok", "g", "poneglyph:pre_tool_use", "ok", 500);
  // The transcript's lines: a run the log holds too is not counted twice; a timeout, which a
  // killed hook never logs, is.
  event(db, at, "a", "hook", "turn-nudges.ts", "error");
  event(db, at, "a", "hook", "turn-nudges.ts", "timeout");

  const w = await poneglyphWeeks(
    db,
    config,
    { names: ["turn-nudges.ts"], async: ["prompt-router.ts"] },
    PLAN,
  );
  const week = w.weeks[5];
  expect(week?.hookRuns).toEqual({
    claude: { runs: 3, faults: 1, blocks: 0, p95: 30 },
    codex: { runs: 1, faults: 0, blocks: 1, p95: 5 },
    grok: { runs: 1, faults: 0, blocks: 0, p95: 500 },
  });
  expect(week?.hookFaults).toEqual({ k: 2, n: 4 });
  expect([week?.sessions.codex, week?.codexStarted]).toEqual([1, 1]);
  // The week the log starts in is read from the transcripts.
  expect(w.weeks[4]?.hookRuns.claude).toBeNull();
  expect(w.runLogFrom).toBe("2026-10-10T10:00:00.000Z");
  expect(w.marks.map((m) => m.label)).toContain("Hook run log starts: hook faults read from it");
});

// A row of what the ingest reads for the context figures (claude.ts, hook-runs.ts).
function added(
  db: Db,
  at: string,
  session: string,
  kind: string,
  { id = `e${n++}`, agent = "", detail = "", size = null as number | null },
) {
  db.query(
    `INSERT INTO agent_events (harness, id, kind, session_id, place_id, agent, name, detail, ms, at, size)
     VALUES ('claude', ?, ?, ?, 1, ?, 'x', ?, NULL, ?, ?)`,
  ).run(id, kind, session, agent, detail, at, size);
}

test("context, rules kept and reminders: over the prompts of the sessions that have them", async () => {
  const db = openDb(":memory:");
  db.query("INSERT INTO agent_places (id, cwd, branch) VALUES (1, '/r/app', '')").run();
  const at = "2026-10-20T10:00:00.000Z";
  work(db, at, "a");
  // A session with no prompt (an SDK run): its hook text and reminders have no base.
  work(db, at, "s");
  // The run log starts the week before, so this week is whole.
  ran(db, "2026-10-10T10:00:00.000Z", "claude", "a", "turn-nudges.ts", "ok", 10);
  added(db, at, "a", "turn", { detail: JSON.stringify({ "C-STOP": 1, "S-BOLD": 0 }) });
  added(db, at, "a", "turn", { detail: JSON.stringify({ "S-BOLD": 1 }) });
  // A turn not judged still counts as a prompt.
  added(db, at, "a", "turn", {});
  added(db, at, "a", "context", { size: 300 });
  // A subagent's hook text is not the prompt's.
  added(db, at, "a", "context", { agent: "worker", size: 50 });
  added(db, at, "a", "context", { id: `${RUN_ID}1:file`, detail: "User", size: 2_000 });
  added(db, at, "a", "skill_text", { size: 3_000 });
  added(db, at, "a", "nudge", { id: `${RUN_ID}2:nudge:0` });
  added(db, at, "s", "context", { size: 900 });
  added(db, at, "s", "nudge", { id: `${RUN_ID}3:nudge:0` });

  const w = await poneglyphWeeks(db, config, { names: [], async: [] }, PLAN);
  const week = w.weeks[5];
  expect(ruleSource("C-STOP")).toBe("CLAUDE.md");
  expect(week?.context).toEqual({
    rules: { k: 2_000, n: 1 },
    hooks: { k: 300, n: 3 },
    skills: { k: 3_000, n: 2 },
  });
  expect(week?.kept).toEqual({ doctrine: { k: 1, n: 1 }, style: { k: 1, n: 2 } });
  expect(week?.reminders).toEqual({ k: 1, n: 3 });
  // The week the log starts in is not whole: no rules or reminders read from it.
  expect([w.weeks[4]?.context.rules, w.weeks[4]?.reminders]).toEqual([null, null]);
});

test("the marks hold the chart's and Poneglyph's, in date order", async () => {
  const w = await poneglyphWeeks(openDb(":memory:"), config, { names: [], async: [] }, PLAN);
  expect(w.marks).toHaveLength(MARKS.length + PONEGLYPH_MARKS.length);
  const at = w.marks.map((m) => m.at);
  expect(at).toEqual([...at].sort());
});

test("Poneglyph's hooks are the scripts settings.json runs; no file is none, a broken one throws", () => {
  const home = mkdtempSync(join(tmpdir(), "aos-poneglyph-"));
  try {
    expect(poneglyphHooks(home)).toEqual({ names: [], async: [] });
    mkdirSync(join(home, ".claude"));
    const command = (s: string) => ({ type: "command", command: `bun "$HOME/.claude/hooks/${s}"` });
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: "Bash", hooks: [command("remote-git-gate.ts")] }],
          Stop: [{ hooks: [command("security-gate.ts"), { type: "command", command: "true" }] }],
          UserPromptSubmit: [
            {
              hooks: [
                command("remote-git-gate.ts"),
                { ...command("prompt-router.ts"), async: true },
              ],
            },
          ],
        },
      }),
    );
    expect(poneglyphHooks(home)).toEqual({
      names: ["prompt-router.ts", "remote-git-gate.ts", "security-gate.ts"],
      async: ["prompt-router.ts"],
    });
    writeFileSync(join(home, ".claude", "settings.json"), "{ not json");
    expect(() => poneglyphHooks(home)).toThrow();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the route answers the weeks the page parses", async () => {
  const db = openDb(":memory:");
  const home = mkdtempSync(join(tmpdir(), "aos-poneglyph-"));
  try {
    const ingest = new UsageIngest({ db, home, grokUsage: null });
    const app = usageRoutes(
      { config, db, objectives: new ObjectiveStore(db) } as Services,
      ingest,
      undefined,
      async () => ({ windows: [], updatedAt: PLAN.now.toISOString() }),
      home,
    );
    const res = await app.request("/poneglyph");
    expect(res.status).toBe(200);
    const body = PoneglyphWeeks.parse(await res.json());
    expect(body.weeks).toHaveLength(WEEKS);
    // Nothing read from any harness: no session count, not zero of them.
    expect(body.weeks.map((w) => w.sessions.claude)).toEqual(Array(WEEKS).fill(null));
    expect(body.hooks).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
