import type { PoneglyphWeek, PoneglyphWeeks } from "../../../shared/usage-poneglyph.ts";
import { harnessName, pct } from "./charts.tsx";
import { wilson } from "./targets.ts";
import { axisOf, type Figure, type Lane, type Point, type WeeksView } from "./weeks-view.ts";

// The Poneglyph tab as data: what the rules, skills and hooks in ~/.claude add, spend, cost in
// time and change, week by week, for one harness at a time. Every harness gets the same five
// lanes; a figure no file of that harness records is listed as not measurable with the reason,
// never drawn as a zero. No figure has a goal yet: the weeks before each change are the only
// line to read them against.

export const PONEGLYPH_HARNESSES = ["claude", "codex", "grok"] as const;
export type PoneglyphHarness = (typeof PONEGLYPH_HARNESSES)[number];

type Share = { k: number; n: number } | null;

const NO_JUDGE = "a correction is told apart only by a judge reading the prompt, and none runs yet";
const NO_LOG_WEEK = "Poneglyph's run log covers no whole week yet";

export function poneglyphView(
  d: PoneglyphWeeks,
  harness: PoneglyphHarness,
  now: number,
): WeeksView {
  const point = (w: PoneglyphWeek, week: number, k: number, n: number, band: boolean): Point => ({
    week,
    at: (Date.parse(w.from) + Date.parse(w.to)) / 2,
    value: k / n,
    k,
    n,
    band: band ? wilson(k, n) : null,
    open: Date.parse(w.to) > now,
  });
  const shares = (pick: (w: PoneglyphWeek) => Share, band = true) =>
    d.weeks.flatMap((w, i) => {
      const s = pick(w);
      return s && s.n > 0 ? [point(w, i, s.k, s.n, band)] : [];
    });
  const figure = (
    key: string,
    label: string,
    points: Point[],
    sub: string,
    look: Partial<Figure> = {},
  ): Figure => ({
    key,
    label,
    now: points.at(-1) ?? null,
    verdict: null,
    target: null,
    lines: [{ key, label, color: "var(--ink)", points }],
    base: null,
    counts: points.some((p) => p.band),
    sub,
    ...look,
  });
  const sessions = figure(
    "sessions",
    harness === "claude" ? "Sessions you work in" : "Sessions",
    shares((w) => {
      const n = w.sessions[harness];
      return n === null ? null : { k: n, n: 1 };
    }, false),
    harness === "claude"
      ? "outside temporary folders, 10 calls or more: headless runs left out"
      : harness === "codex"
        ? "outside temporary folders; its own sessions and consultations alike"
        : "outside temporary folders; Grok's own usage records are partial",
    { unit: "number", counts: false },
  );
  // Codex: the sessions another tool started, a second line.
  if (harness === "codex") {
    const started = shares(
      (w) => (w.codexStarted === null ? null : { k: w.codexStarted, n: 1 }),
      false,
    );
    sessions.label = "Sessions started in Codex";
    sessions.lines.push({
      key: "codexStarted",
      label: "Started by another tool",
      color: "var(--ink-2)",
      points: started,
    });
    sessions.sub =
      "outside temporary folders; the second line, those Claude Code or codex exec started";
  }
  // From the run records: the time one run of a hook takes, async hooks left out.
  const runs = (w: PoneglyphWeek) => w.hookRuns[harness];
  const runTime = figure(
    "hookP95",
    "Time one hook run takes, p95 ms",
    shares((w) => {
      const r = runs(w);
      return r ? { k: r.p95, n: 1 } : null;
    }, false),
    harness === "grok"
      ? "Grok's own record of each run of Poneglyph's hooks: spawn and wait included"
      : "from Poneglyph's run log: the hook's own process, from start to exit; async hooks left out",
    { unit: "number", counts: false },
  );
  const runFaults = figure(
    "runFaults",
    "Hook runs that failed",
    shares((w) => {
      const r = runs(w);
      return r ? { k: r.faults, n: r.runs } : null;
    }),
    harness === "grok"
      ? "of Poneglyph's hook runs Grok records"
      : "of the runs in Poneglyph's run log",
  );
  const latest = (f: Figure) => (f.now ? pct(f.now.value) : null);
  const view = { ...axisOf(d, now), lanes: [] as Lane[] };
  const name = harnessName(harness);
  // A harness the ingest has read nothing from has no sessions to draw, not zero of them.
  const counted = sessions.now
    ? {
        figures: [sessions],
        missing: [],
        text: `${sessions.now.value} sessions in the latest week`,
      }
    : {
        figures: [],
        missing: [{ label: sessions.label, why: `the ingest has read no ${name} call yet` }],
        text: `No ${name} sessions read yet`,
      };

  if (harness === "claude") {
    const slash = figure(
      "slash",
      "Sessions where you typed a slash command",
      shares((w) => w.slash),
      "of the sessions you work in",
    );
    const skills = figure(
      "skills",
      "Sessions that loaded a skill",
      shares((w) => w.skills),
      "of the sessions you work in; a skill's text joins the context once loaded",
    );
    const spend = figure(
      "skillUsd",
      "Spend inside a skill",
      shares((w) => w.skillUsd, false),
      "of the priced spend of the sessions you work in: calls made while a skill ran",
    );
    const blocks = figure(
      "blocks",
      "Tool calls a hook blocked",
      shares((w) => w.blocks),
      "of the tool calls, subagents included; any hook's block: the transcript names the event, not the script",
    );
    // Bytes over what they spread across; the run log's only in a week it covers whole.
    const per = (pick: (w: PoneglyphWeek) => Share, kb: boolean) =>
      shares((w) => {
        const s = pick(w);
        return s ? { k: kb ? s.k / 1024 : s.k, n: s.n } : null;
      }, false);
    const number = { unit: "number", counts: false } as const;
    const rules = figure(
      "rulesKb",
      "Instruction files loaded, KB per session",
      per((w) => w.context.rules, true),
      "CLAUDE.md and the rules each session loaded, from Poneglyph's run log",
      number,
    );
    const hookText = figure(
      "hookBytes",
      "Text hooks add, bytes per prompt",
      per((w) => w.context.hooks, false),
      "what Claude's transcripts record each hook added, over the prompts typed",
      number,
    );
    const skillText = figure(
      "skillKb",
      "Skill text loaded, KB per session",
      per((w) => w.context.skills, true),
      "the bodies of the skills loaded, subagents included",
      number,
    );
    const doctrine = figure(
      "keptDoctrine",
      "CLAUDE.md rule checks kept",
      shares((w) => w.kept.doctrine),
      "of the checks that applied to the turns judged: Poneglyph's compliance rules, ported",
    );
    const style = figure(
      "keptStyle",
      "Output style rule checks kept",
      shares((w) => w.kept.style),
      "of the checks that applied to the turns judged: Opus, Sonnet and Haiku turns that ended",
    );
    const reminders = figure(
      "reminders",
      "Reminders turn-nudges gave, per 100 prompts",
      shares((w) => (w.reminders ? { k: w.reminders.k * 100, n: w.reminders.n } : null), false),
      "a duty the turn skipped: the router answer, an English note, harness-config, a question as text",
      number,
    );
    const faults = figure(
      "hookFaults",
      "Hook runs that failed or timed out",
      shares((w) => w.hookFaults),
      `of the runs of the ${d.hooks.length} hooks settings.json runs: from the run log in a week it covers whole, else where the transcript records the run`,
    );
    view.lanes = [
      {
        key: "you",
        title: "What you do",
        who: "you change these",
        verdict: null,
        text: `${counted.text}${latest(slash) ? `; ${latest(slash)} with a slash command` : ""}.`,
        figures: [...counted.figures, slash],
        missing: [...counted.missing, { label: "Prompts that correct the agent", why: NO_JUDGE }],
      },
      {
        key: "context",
        title: "What it adds to the context",
        who: "Poneglyph",
        verdict: null,
        text: hookText.now
          ? `Hooks add ${Math.round(hookText.now.value)} bytes per prompt${latest(skills) ? `; ${latest(skills)} of the sessions loaded a skill` : ""}.`
          : "No prompt in these weeks.",
        figures: [skills, hookText, skillText, ...(rules.now ? [rules] : [])],
        missing: rules.now
          ? []
          : [{ label: "Instruction files loaded, KB per session", why: NO_LOG_WEEK }],
      },
      {
        key: "spend",
        title: "What it spends",
        who: "Poneglyph",
        verdict: null,
        text: latest(spend)
          ? `${latest(spend)} of the spend ran inside a skill.`
          : "No priced spend in these weeks.",
        figures: [spend],
        missing: [
          {
            label: "The added context, in dollars",
            why: "its size is read in bytes; pricing it needs tokens, which no file records for it",
          },
        ],
      },
      {
        key: "runs",
        title: "How it runs",
        who: "Poneglyph's hooks",
        verdict: null,
        text: latest(blocks)
          ? `${latest(blocks)} of tool calls blocked by a hook${latest(faults) ? `; ${latest(faults)} of the recorded hook runs failed` : ""}.`
          : "No tool calls in these weeks.",
        figures: [blocks, faults, ...(runTime.now ? [runTime] : [])],
        missing: runTime.now
          ? []
          : [
              {
                label: "Time one hook run takes, p95",
                why: NO_LOG_WEEK,
              },
            ],
      },
      {
        key: "quality",
        title: "What comes out",
        who: "the agent under Poneglyph",
        verdict: null,
        text: style.now
          ? `${latest(style)} of the style checks and ${latest(doctrine) ?? "none"} of the CLAUDE.md checks kept.`
          : "No turn judged in these weeks.",
        figures: [style, doctrine, ...(reminders.now ? [reminders] : [])],
        missing: [
          ...(reminders.now ? [] : [{ label: "Reminders turn-nudges gave", why: NO_LOG_WEEK }]),
          { label: "Turns taken without a correction", why: NO_JUDGE },
        ],
      },
    ];
    return view;
  }

  // Codex and Grok: their sessions and hook runs are read; nothing else Poneglyph does in them is.
  const files = harness === "codex" ? "Codex's rollouts" : "Grok's session files";
  const unread = (what: string) => `nothing reads ${what} from ${files} yet`;
  view.lanes = [
    {
      key: "you",
      title: "What you do",
      who: "you change these",
      verdict: null,
      text: `${counted.text}.`,
      figures: counted.figures,
      missing: [...counted.missing, { label: "Slash commands typed", why: unread("them") }],
    },
    {
      key: "context",
      title: "What it adds to the context",
      who: "Poneglyph",
      verdict: null,
      text: "Not measurable.",
      figures: [],
      missing: [
        { label: "Always-loaded rules, tokens", why: unread("the rules it loaded") },
        { label: "Text hooks add per prompt, tokens", why: unread("hook output") },
        { label: "Skills loaded", why: unread("skill loads") },
      ],
    },
    {
      key: "spend",
      title: "What it spends",
      who: "Poneglyph",
      verdict: null,
      text: "Not measurable.",
      figures: [],
      missing: [{ label: "Spend inside a skill", why: unread("which skill a call ran under") }],
    },
    {
      key: "runs",
      title: "How it runs",
      who: "Poneglyph's hooks",
      verdict: null,
      text: runTime.now
        ? `One hook run takes up to ${runTime.now.value} ms (p95)${latest(runFaults) ? `; ${latest(runFaults)} of the runs failed` : ""}.`
        : `No hook run recorded yet.`,
      figures: runTime.now ? [runTime, runFaults] : [],
      missing: [
        harness === "codex"
          ? {
              label: "Timed-out hook runs",
              why: "a hook Codex kills writes no line to the run log",
            }
          : {
              label: "Tool calls a hook blocked",
              why: "Grok's record says only whether a run succeeded",
            },
        ...(runTime.now
          ? []
          : [{ label: "Hook runs", why: "no run recorded for this harness yet" }]),
      ],
    },
    {
      key: "quality",
      title: "What comes out",
      who: "the agent under Poneglyph",
      verdict: null,
      text: "Not measurable.",
      figures: [],
      missing: [{ label: "Turns that keep the style rules", why: unread("turns") }],
    },
  ];
  return view;
}
