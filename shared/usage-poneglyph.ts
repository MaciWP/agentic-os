import { z } from "zod";
import { UsageWeeks } from "./usage-weeks.ts";

// What Poneglyph, the rules, skills and hooks installed in ~/.claude, costs and changes, over
// the same quota weeks as the chart at the foot of General. Counts and dollars only, so the
// page works out each share and its band. A part with nothing to count in a week is null,
// never zero; a part no harness file records is not here at all, and the page says so.

const count = z.number().int().nonnegative();
const usd = z.number().nonnegative();
// `k` of `n`, with `n` above zero.
const Share = z.object({ k: count, n: count.min(1) });
// The runs of Poneglyph's hooks one harness records in a week, async hooks left out: how many,
// how many failed or blocked, and the slowest twentieth's floor (p95, ms).
const HookRuns = z.object({
  runs: count.min(1),
  faults: count,
  blocks: count,
  p95: z.number().nonnegative(),
});

export const PoneglyphWeek = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  // Sessions with a main-agent call in the week outside a temporary folder; for Claude, only
  // those with enough calls to be one you work in, not a headless run. Null for a week that
  // ends before the first call the ingest read from that harness.
  sessions: z.object({
    claude: count.nullable(),
    codex: count.nullable(),
    grok: count.nullable(),
  }),
  // Codex sessions another tool started (Claude Code, `codex exec`), counted apart from
  // `sessions.codex`, which holds those started in Codex's own CLI.
  codexStarted: count.nullable(),
  // Claude only, over the sessions counted above. Of them: those where a slash command was
  // typed, and those that loaded a skill.
  slash: Share.nullable(),
  skills: Share.nullable(),
  // Of the tool calls, those a hook blocked.
  blocks: Share.nullable(),
  // Of the runs of Poneglyph's hooks, those that failed or timed out: from the run log in a
  // week it covers whole (timeouts still from the transcripts: a killed hook writes no run
  // line), else from the hook lines of the transcripts.
  hookFaults: Share.nullable(),
  // From the run records: Poneglyph's own log for Claude (weeks it covers whole) and Codex,
  // Grok's own records for Grok. Null where none.
  hookRuns: z.object({
    claude: HookRuns.nullable(),
    codex: HookRuns.nullable(),
    grok: HookRuns.nullable(),
  }),
  // Priced spend in calls made inside a skill, of all priced spend.
  skillUsd: z.object({ k: usd, n: usd.positive() }).nullable(),
  // Claude, the sessions counted above: the bytes Poneglyph adds to the context, over what they
  // spread across. `rules`: instruction files loaded, per session that loaded one (run log,
  // weeks it covers whole); `hooks`: text hooks added, per prompt; `skills`: skill bodies
  // loaded, per session.
  context: z.object({
    rules: Share.nullable(),
    hooks: Share.nullable(),
    skills: Share.nullable(),
  }),
  // Of the rule checks that applied to the judged turns, those kept: CLAUDE.md's and the
  // output style's (compliance.ts).
  kept: z.object({ doctrine: Share.nullable(), style: Share.nullable() }),
  // turn-nudges' reminders, over the prompts (run log, weeks it covers whole).
  reminders: Share.nullable(),
});

export const PoneglyphWeeks = z.object({
  // Oldest first; the last one is the current week.
  weeks: z.array(PoneglyphWeek),
  // The chart's own changes and Poneglyph's, by date.
  marks: UsageWeeks.shape.marks,
  // The hooks counted as Poneglyph's: those ~/.claude/settings.json runs today.
  hooks: z.array(z.string()),
  // When Poneglyph's own run log starts, null before it has a line.
  runLogFrom: z.iso.datetime().nullable(),
});

export type PoneglyphWeek = z.infer<typeof PoneglyphWeek>;
export type PoneglyphWeeks = z.infer<typeof PoneglyphWeeks>;
