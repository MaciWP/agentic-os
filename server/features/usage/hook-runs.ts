import { z } from "zod";
import { jsonOrNull } from "../../json.ts";
import { clip, type Parsed } from "./parsed.ts";

// Two records of each hook run, each its own source: the line Poneglyph's hooks write when they
// exit (`~/.claude/learned/hook-runs/<month>.jsonl`, any harness on this machine), and the run
// Grok itself records in a session's `updates.jsonl`. Both become `hook` events whose id starts
// with `run:`, so a reader of the transcripts' own hook lines can keep the two apart.

export const RUN_ID = "run:";

const RunLine = z.looseObject({
  at: z.iso.datetime(),
  host: z.enum(["claude", "codex", "grok"]),
  session: z.string().min(1).optional(),
  hook: z.string().min(1),
  event: z.string().optional(),
  tool: z.string().optional(),
  ms: z.number().nonnegative(),
  outcome: z.enum(["ok", "block", "error"]),
  // The bytes the hook printed.
  out: z.number().int().nonnegative().optional(),
  // InstructionsLoaded: the file's name inside .claude, its memory type and its size.
  file: z.string().min(1).optional(),
  type: z.string().optional(),
  bytes: z.number().int().nonnegative().optional(),
  // turn-nudges: the kinds of nudge it gave.
  nudges: z.array(z.string().min(1)).optional(),
});

// A run line names no folder: the place is the empty one. An instruction file it loaded is a
// `context` event, and each kind of nudge a `nudge` one, under the run's id.
export function hookRunLines(lines: string[]): Parsed {
  const out: Parsed = { usage: [], events: [], drop: [], checks: [] };
  for (const line of lines) {
    const r = RunLine.safeParse(jsonOrNull(line));
    if (!r.success) continue;
    const { at, host, session = "", hook, event = "", tool = "", ms, outcome } = r.data;
    const id = `${RUN_ID}${at}:${session}:${hook}:${event}:${tool}:${ms}`;
    const run = { harness: host, sessionId: session, cwd: "", branch: "", agent: "", at };
    out.events.push({
      ...run,
      id,
      kind: "hook",
      name: clip(hook),
      detail: outcome,
      ms: Math.round(ms),
      size: r.data.out,
    });
    const { file, type = "", bytes, nudges = [] } = r.data;
    if (file && bytes !== undefined)
      out.events.push({
        ...run,
        id: `${id}:file`,
        kind: "context",
        name: clip(file),
        detail: clip(type),
        ms: null,
        size: bytes,
      });
    for (const [i, kind] of nudges.entries())
      out.events.push({
        ...run,
        id: `${id}:nudge:${i}`,
        kind: "nudge",
        name: clip(kind),
        detail: "",
        ms: null,
      });
  }
  return out;
}

const GrokHooks = z.looseObject({
  params: z.looseObject({
    sessionId: z.string().min(1),
    update: z.looseObject({
      sessionUpdate: z.literal("hook_execution"),
      event_name: z.string().min(1),
      runs: z.array(
        z.looseObject({
          name: z.string(),
          status: z.looseObject({ status: z.string(), elapsed_ms: z.number().nonnegative() }),
        }),
      ),
    }),
    _meta: z.looseObject({ eventId: z.string().min(1), agentTimestampMs: z.number() }),
  }),
});

// Poneglyph installs its Grok hooks as the global `poneglyph` file; Grok names each run
// `<scope>/<file>:<event>[i].hooks[j]`, the scope after the folder that holds it.
const PONEGLYPH = /(?:^|\/)global\/poneglyph:/;

// Grok's run time is the host's: spawn, run and the wait for a timeout included.
export function grokHookLines(lines: string[], cwd: string): Parsed {
  const out: Parsed = { usage: [], events: [], drop: [], checks: [] };
  for (const line of lines) {
    if (!line.includes('"hook_execution"')) continue;
    const h = GrokHooks.safeParse(jsonOrNull(line));
    if (!h.success) continue;
    const { sessionId, update, _meta } = h.data.params;
    update.runs.forEach((run, i) => {
      if (!PONEGLYPH.test(run.name)) return;
      out.events.push({
        id: `${RUN_ID}${_meta.eventId}:${i}`,
        kind: "hook",
        sessionId,
        cwd,
        branch: "",
        agent: "",
        name: `poneglyph:${update.event_name}`,
        detail: run.status.status === "success" ? "ok" : "error",
        ms: Math.round(run.status.elapsed_ms),
        at: new Date(_meta.agentTimestampMs).toISOString(),
      });
    });
  }
  return out;
}
