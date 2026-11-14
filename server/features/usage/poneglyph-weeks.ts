import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { z } from "zod";
import type { PoneglyphWeek, PoneglyphWeeks } from "../../../shared/usage-poneglyph.ts";
import type { Config } from "../../config.ts";
import { jsonOrNull } from "../../json.ts";
import { readJson } from "../../json-file.ts";
import { SCRIPT } from "./claude.ts";
import { ruleSource } from "./compliance.ts";
import { RUN_ID } from "./hook-runs.ts";
import { costOf, priceOf } from "./pricing.ts";
import { type Cut, rowsBetween } from "./report.ts";
import { MARKS, weekCuts } from "./weeks.ts";

// What Poneglyph costs and changes, week by week, from what the ingest keeps (ADR 0008):
// Claude's sessions, slash commands, skill loads, hook runs and blocks, spend inside skills, the
// bytes it adds to the context and the rules its turns keep, and the other harnesses' sessions
// and hook runs.

// Changes to Poneglyph itself, from when each reached ~/.claude (the source repo's reflog, read
// on 2026-10-27). The chart's own MARKS date the router's and Log Pose's.
// ponytail: dated by hand, add the next change to the always-loaded rules or the style.
export const PONEGLYPH_MARKS: PoneglyphWeeks["marks"] = [
  { at: "2026-09-24T13:56:00.000Z", label: "Output style v5.4: ROBIN line, bold first line" },
  { at: "2026-09-25T23:27:00.000Z", label: "natural-writing, time budget and checklist" },
  { at: "2026-10-08T00:46:00.000Z", label: "es-ES rule reinforced, workboard and scouts" },
  {
    at: "2026-10-13T05:54:00.000Z",
    label: "Always-loaded rules cut from ~8.1k to ~3.7k tokens; dock, vista and hud",
  },
  { at: "2026-10-25T15:45:00.000Z", label: "Rules carry their reason" },
];

const Settings = z.looseObject({
  hooks: z
    .record(
      z.string(),
      z.array(
        z.looseObject({
          hooks: z.array(
            z.looseObject({ command: z.string().optional(), async: z.boolean().optional() }),
          ),
        }),
      ),
    )
    .optional(),
});

export type Hooks = { names: string[]; async: string[] };

// The scripts ~/.claude/settings.json runs as hooks, named as the ingest names a hook's run,
// and those it runs async on some event: their time holds no turn up. No file: none; a file
// that does not parse throws.
export function poneglyphHooks(home: string): Hooks {
  const settings = readJson(join(home, ".claude", "settings.json"), Settings);
  const names = new Set<string>();
  const async = new Set<string>();
  for (const groups of Object.values(settings?.hooks ?? {}))
    for (const group of groups)
      for (const hook of group.hooks) {
        const script = SCRIPT.exec(hook.command ?? "")?.[1];
        if (!script) continue;
        names.add(script);
        if (hook.async) async.add(script);
      }
  return { names: [...names].sort(), async: [...async].sort() };
}

// The nearest-rank 95th percentile of a sorted list.
const p95 = (sorted: number[]) => sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0;

const share = (k: number, n: number) => (n > 0 ? { k, n } : null);

// Headless runs (judges, benchmarks, consultations, scratchpads) work in the folders the
// system cleans, or end within a few calls; a session you work in does neither. Measured on
// the week of 9 Oct: of 527 Claude sessions, 256 ran in a temporary folder and 195 of the
// rest made 2 calls or fewer.
// ponytail: a guess from calls. Turns are read only on interactive lines (claude.ts), so the
// context and rule figures already skip SDK runs; store `entrypoint` with the usage rows when
// the session counts must match them.
const TEMP = /^(\/private)?\/(tmp|var\/folders)\//;
export const WORK_CALLS = 10;

type Ctx = {
  hooks: Set<string>;
  async: Set<string>;
  temp: Set<number>;
  // Each harness's first call the ingest read.
  first: Map<string, string>;
  // Who started each Codex session (codex.ts).
  originator: Map<string, string>;
  // Poneglyph's run log's first Claude line.
  runLogFrom: string | null;
};

// The originators seen on 27 Oct: codex-tui, codex_cli_rs and Codex Desktop are you at the
// keyboard; Claude Code is its Codex plugin, and codex_exec is `codex exec`, which the
// consultations (coordination/adapters.ts) also run.
// A judged turn's detail: the rules that applied, 1 kept and 0 broken (compliance.ts).
const Kept = z.record(z.string(), z.union([z.literal(0), z.literal(1)]));

const STARTED = new Set(["Claude Code", "codex_exec"]);

function weekOf(
  db: Database,
  config: Config,
  cut: Cut,
  { hooks, async, temp, first, originator, runLogFrom }: Ctx,
): PoneglyphWeek {
  const sessions = {
    claude: new Map<string, number>(),
    codex: new Set<string>(),
    grok: new Set<string>(),
  };
  const rows = rowsBetween(db, cut).filter((r) => !temp.has(r.place_id));
  for (const r of rows) {
    if (r.agent || r.role === "advisor") continue;
    if (r.harness === "claude")
      sessions.claude.set(r.session_id, (sessions.claude.get(r.session_id) ?? 0) + r.calls);
    else if (r.harness === "codex" || r.harness === "grok") sessions[r.harness].add(r.session_id);
  }
  const work = new Set([...sessions.claude].filter(([, n]) => n >= WORK_CALLS).map(([s]) => s));
  const usd = { skill: 0, total: 0 };
  for (const r of rows) {
    if (r.harness !== "claude" || !work.has(r.session_id)) continue;
    const price = priceOf(config.pricing, r.model, Boolean(r.long));
    if (!price) continue;
    const cost = costOf(price, r);
    usd.total += cost;
    if (r.skill) usd.skill += cost;
  }
  // The week's Claude events by session, counted only for the sessions you work in.
  // `+harness`: without it SQLite walks the primary key for every Claude event instead of the
  // week's range (1.3 s against 17 ms for seven weeks).
  const events = db
    .query<
      { session_id: string; kind: string; name: string; detail: string; n: number },
      [string, string, string]
    >(
      `SELECT session_id, kind, CASE kind WHEN 'hook' THEN name ELSE '' END AS name,
         CASE kind WHEN 'hook' THEN detail ELSE '' END AS detail, count(*) AS n
       FROM agent_events WHERE +harness = 'claude' AND at >= ? AND at < ? AND id NOT LIKE ?
       GROUP BY 1, 2, 3, 4`,
    )
    .all(cut.from, cut.to, `${RUN_ID}%`)
    .filter((e) => work.has(e.session_id));
  const slash = new Set<string>();
  const skilled = new Set<string>();
  const n = { tools: 0, blocks: 0, runs: 0, faults: 0, timeouts: 0 };
  for (const e of events) {
    if (e.kind === "command") slash.add(e.session_id);
    else if (e.kind === "skill") skilled.add(e.session_id);
    else if (e.kind === "tool") n.tools += e.n;
    else if (e.kind === "hook" && e.detail === "block") n.blocks += e.n;
    else if (e.kind === "hook" && hooks.has(e.name)) {
      n.runs += e.n;
      if (e.detail === "error" || e.detail === "timeout") n.faults += e.n;
      if (e.detail === "timeout") n.timeouts += e.n;
    }
  }
  // The run records of the sessions counted above, async hooks left out.
  const counted = {
    claude: work,
    codex: sessions.codex,
    grok: sessions.grok,
  } as const;
  const recorded = { claude: [] as number[], codex: [] as number[], grok: [] as number[] };
  const runs = {
    claude: { faults: 0, blocks: 0 },
    codex: { faults: 0, blocks: 0 },
    grok: { faults: 0, blocks: 0 },
  };
  for (const r of db
    .query<
      {
        harness: "claude" | "codex" | "grok";
        session_id: string;
        name: string;
        detail: string;
        ms: number;
      },
      [string, string, string]
    >(
      `SELECT harness, session_id, name, detail, ms FROM agent_events
       WHERE kind = 'hook' AND at >= ? AND at < ? AND id LIKE ?`,
    )
    .all(cut.from, cut.to, `${RUN_ID}%`)) {
    if (!(r.harness in counted) || !counted[r.harness].has(r.session_id) || async.has(r.name))
      continue;
    recorded[r.harness].push(r.ms);
    if (r.detail === "error") runs[r.harness].faults++;
    if (r.detail === "block") runs[r.harness].blocks++;
  }
  const hookRuns = (harness: keyof typeof recorded) => {
    const ms = recorded[harness].sort((a, b) => a - b);
    return ms.length ? { runs: ms.length, ...runs[harness], p95: p95(ms) } : null;
  };
  // Claude's log counts from 27 Oct: only a week it covers whole is read from it.
  const logged = runLogFrom !== null && runLogFrom <= cut.from ? hookRuns("claude") : null;
  // What Poneglyph adds to the context, the rules the judged turns kept and turn-nudges'
  // reminders, in the sessions you work in. The run log's only in a week it covers whole.
  const whole = runLogFrom !== null && runLogFrom <= cut.from;
  const added = { rules: 0, skills: 0, prompts: 0 };
  const ruled = new Set<string>();
  // Hook text and reminders per session: only sessions with a prompt count, as the prompts are
  // the share's base (an SDK or -p run has none).
  const perPrompt = new Map<string, { hooks: number; reminders: number }>();
  const ofSession = (s: string) => {
    const known = perPrompt.get(s);
    if (known) return known;
    const fresh = { hooks: 0, reminders: 0 };
    perPrompt.set(s, fresh);
    return fresh;
  };
  const prompted = new Set<string>();
  const kept = { doctrine: { k: 0, n: 0 }, style: { k: 0, n: 0 } };
  for (const r of db
    .query<
      {
        session_id: string;
        kind: string;
        id: string;
        agent: string;
        detail: string;
        size: number | null;
      },
      [string, string]
    >(
      `SELECT session_id, kind, id, agent, detail, size FROM agent_events
       WHERE +harness = 'claude' AND kind IN ('context', 'skill_text', 'turn', 'nudge')
         AND at >= ? AND at < ?`,
    )
    .all(cut.from, cut.to)) {
    if (!work.has(r.session_id)) continue;
    if (r.kind === "skill_text") added.skills += r.size ?? 0;
    else if (r.kind === "nudge") ofSession(r.session_id).reminders++;
    else if (r.kind === "context" && r.id.startsWith(RUN_ID)) {
      added.rules += r.size ?? 0;
      ruled.add(r.session_id);
    } else if (r.kind === "context") {
      if (!r.agent) ofSession(r.session_id).hooks += r.size ?? 0;
    } else {
      added.prompts++;
      prompted.add(r.session_id);
      const rules = Kept.safeParse(jsonOrNull(r.detail));
      for (const [id, v] of Object.entries(rules.success ? rules.data : {})) {
        const source = ruleSource(id);
        if (!source) continue;
        const group = source === "CLAUDE.md" ? kept.doctrine : kept.style;
        group.k += v;
        group.n++;
      }
    }
  }
  const fromPrompts = { hooks: 0, reminders: 0 };
  for (const [s, v] of perPrompt) {
    if (!prompted.has(s)) continue;
    fromPrompts.hooks += v.hooks;
    fromPrompts.reminders += v.reminders;
  }
  // A week before a harness's first call read is unknown, not a week with none.
  const read = (harness: string, n: number) => {
    const at = first.get(harness);
    return at !== undefined && at < cut.to ? n : null;
  };
  return {
    ...cut,
    sessions: {
      claude: read("claude", work.size),
      codex: read(
        "codex",
        [...sessions.codex].filter((s) => !STARTED.has(originator.get(s) ?? "")).length,
      ),
      grok: read("grok", sessions.grok.size),
    },
    codexStarted: read(
      "codex",
      [...sessions.codex].filter((s) => STARTED.has(originator.get(s) ?? "")).length,
    ),
    slash: share(slash.size, work.size),
    skills: share(skilled.size, work.size),
    blocks: share(n.blocks, n.tools),
    // A hook the host kills writes no run line: its timeout comes from the transcript.
    hookFaults: logged
      ? share(logged.faults + n.timeouts, logged.runs + n.timeouts)
      : share(n.faults, n.runs),
    hookRuns: { claude: logged, codex: hookRuns("codex"), grok: hookRuns("grok") },
    skillUsd: usd.total > 0 ? { k: usd.skill, n: usd.total } : null,
    context: {
      rules: whole ? share(added.rules, ruled.size) : null,
      hooks: share(fromPrompts.hooks, added.prompts),
      skills: share(added.skills, work.size),
    },
    kept: {
      doctrine: share(kept.doctrine.k, kept.doctrine.n),
      style: share(kept.style.k, kept.style.n),
    },
    reminders: whole ? share(fromPrompts.reminders, added.prompts) : null,
  };
}

// The same quota weeks as the chart at the foot of General. Each `Bun.sleep(0)` lets the
// server answer other requests between weeks: Bun serves on one thread.
export async function poneglyphWeeks(
  db: Database,
  config: Config,
  hooks: Hooks,
  plan: { weeklyResetAt: string | null; now?: Date },
): Promise<PoneglyphWeeks> {
  const runLogFrom =
    db
      // A range on the key's id, not LIKE: SQLite then reads only the run records.
      .query<{ at: string | null }, [string, string]>(
        `SELECT min(at) AS at FROM agent_events
         WHERE harness = 'claude' AND id >= ? AND id < ? AND kind = 'hook'`,
      )
      .get(RUN_ID, `${RUN_ID.slice(0, -1)};`)?.at ?? null;
  const ctx: Ctx = {
    hooks: new Set(hooks.names),
    async: new Set(hooks.async),
    runLogFrom,
    originator: new Map(
      db
        .query<{ session_id: string; originator: string | null }, []>(
          `SELECT session_id, json_extract(state, '$.originator') AS originator FROM agent_sources
           WHERE harness = 'codex'`,
        )
        .all()
        .map((r) => [r.session_id, r.originator ?? ""]),
    ),
    temp: new Set(
      db
        .query<{ id: number; cwd: string }, []>("SELECT id, cwd FROM agent_places")
        .all()
        .filter((p) => TEMP.test(p.cwd))
        .map((p) => p.id),
    ),
    first: new Map(
      db
        .query<{ harness: string; at: string }, []>(
          "SELECT harness, min(at) AS at FROM agent_usage GROUP BY harness",
        )
        .all()
        .map((r) => [r.harness, r.at]),
    ),
  };
  const weeks: PoneglyphWeek[] = [];
  for (const cut of weekCuts(db, plan)) {
    weeks.push(weekOf(db, config, cut, ctx));
    await Bun.sleep(0);
  }
  return {
    weeks,
    marks: [
      ...MARKS,
      ...PONEGLYPH_MARKS,
      ...(runLogFrom
        ? [{ at: runLogFrom, label: "Hook run log starts: hook faults read from it" }]
        : []),
    ].sort((a, b) => a.at.localeCompare(b.at)),
    hooks: hooks.names,
    runLogFrom,
  };
}
