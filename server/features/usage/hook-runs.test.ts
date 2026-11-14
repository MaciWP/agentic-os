import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../db.ts";
import { grokHookLines, hookRunLines } from "./hook-runs.ts";
import { UsageIngest } from "./ingest.ts";

// Within the retention window.
const AT = new Date(Date.now() - 3_600_000).toISOString();
const AT_MS = Date.parse(AT);

const run = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    at: AT,
    host: "claude",
    session: "s-1",
    hook: "turn-nudges.ts",
    event: "PostToolUse",
    tool: "Bash",
    ms: 41.6,
    exit: 0,
    outcome: "ok",
    out: 0,
    ...fields,
  });

const grok = (runs: { name: string; status: string; ms: number }[], eventId = "ev-1") =>
  JSON.stringify({
    timestamp: Math.floor(AT_MS / 1000),
    method: "_x.ai/session/update",
    params: {
      sessionId: "g-1",
      update: {
        sessionUpdate: "hook_execution",
        event_name: "pre_tool_use",
        runs: runs.map((r) => ({ name: r.name, status: { status: r.status, elapsed_ms: r.ms } })),
      },
      _meta: { eventId, agentTimestampMs: AT_MS },
    },
  });

test("a run line is a hook event of the harness that ran it, with no place", () => {
  const out = hookRunLines([
    run(),
    run({ host: "codex", hook: "native-hook.ts", outcome: "block", ms: 12 }),
    "not json",
    run({ host: "cursor" }),
    run({ ms: -1 }),
  ]);
  expect(out.events.map((e) => [e.harness, e.name, e.detail, e.ms, e.cwd])).toEqual([
    ["claude", "turn-nudges.ts", "ok", 42, ""],
    ["codex", "native-hook.ts", "block", 12, ""],
  ]);
  expect(out.events.every((e) => e.kind === "hook" && e.id.startsWith("run:"))).toBe(true);
});

test("Grok's runs: only Poneglyph's, failed as an error, at Grok's own time", () => {
  const out = grokHookLines(
    [
      grok([
        {
          name: "/h/.grok/hooks/global/poneglyph:pre_tool_use[0].hooks[0]",
          status: "success",
          ms: 500,
        },
        {
          name: "/h/.grok/hooks/global/poneglyph:pre_tool_use[0].hooks[1]",
          status: "failed",
          ms: 30,
        },
        {
          name: "/h/.grok/hooks/global/orca-status:pre_tool_use[0].hooks[0]",
          status: "success",
          ms: 5,
        },
      ]),
      JSON.stringify({ params: { update: { sessionUpdate: "agent_message_chunk" } } }),
    ],
    "/w",
  );
  expect(out.events.map((e) => [e.id, e.name, e.detail, e.ms, e.at, e.sessionId])).toEqual([
    ["run:ev-1:0", "poneglyph:pre_tool_use", "ok", 500, AT, "g-1"],
    ["run:ev-1:1", "poneglyph:pre_tool_use", "error", 30, AT, "g-1"],
  ]);
});

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "aos-hook-runs-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("the ingest reads both records once, and who started each Codex rollout", async () => {
  const runs = join(home, ".claude", "learned", "hook-runs");
  mkdirSync(runs, { recursive: true });
  writeFileSync(join(runs, "2026-10.jsonl"), `${run()}\n${run({ host: "codex", ms: 9 })}\n`);
  const session = join(home, ".grok", "sessions", encodeURIComponent("/w"), "g-1");
  mkdirSync(session, { recursive: true });
  writeFileSync(
    join(session, "updates.jsonl"),
    `${grok([{ name: "/h/global/poneglyph:pre_tool_use[0].hooks[0]", status: "success", ms: 500 }])}\n`,
  );
  const day = join(home, ".codex", "sessions", "2026", "10", "27");
  mkdirSync(day, { recursive: true });
  const meta = (id: string, originator?: string) =>
    JSON.stringify({ timestamp: AT, type: "session_meta", payload: { id, cwd: "/w", originator } });
  writeFileSync(join(day, "rollout-a.jsonl"), `${meta("c-1", "codex_exec")}\n`);
  writeFileSync(join(day, "rollout-b.jsonl"), `${meta("c-2", "Claude Code")}\n`);

  const db = openDb(":memory:");
  const ingest = new UsageIngest({ db, home, grokUsage: null });
  expect((await ingest.run()).errors).toEqual([]);
  // A rollout read before the originator was kept: filled from its first line.
  db.run(
    "UPDATE agent_sources SET state = json_remove(state, '$.originator') WHERE path LIKE '%rollout-b%'",
  );
  // New lines: only they are read; the old ones are not counted again.
  appendFileSync(join(runs, "2026-10.jsonl"), `${run({ outcome: "error", ms: 3 })}\n`);
  expect((await ingest.run()).errors).toEqual([]);
  await ingest.run();

  const rows = db
    .query<{ harness: string; name: string; detail: string; n: number }, []>(
      `SELECT harness, name, detail, count(*) AS n FROM agent_events WHERE kind = 'hook'
       GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
    )
    .all();
  expect(rows).toEqual([
    { harness: "claude", name: "turn-nudges.ts", detail: "error", n: 1 },
    { harness: "claude", name: "turn-nudges.ts", detail: "ok", n: 1 },
    { harness: "codex", name: "turn-nudges.ts", detail: "ok", n: 1 },
    { harness: "grok", name: "poneglyph:pre_tool_use", detail: "ok", n: 1 },
  ]);
  expect(
    db
      .query(
        `SELECT session_id, json_extract(state, '$.originator') AS originator FROM agent_sources
         WHERE harness = 'codex' ORDER BY session_id`,
      )
      .all(),
  ).toEqual([
    { session_id: "c-1", originator: "codex_exec" },
    { session_id: "c-2", originator: "Claude Code" },
  ]);
});
