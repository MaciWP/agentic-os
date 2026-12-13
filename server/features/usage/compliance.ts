import { z } from "zod";

// How a Claude turn keeps Poneglyph's rules: a port of Poneglyph's `.claude/scripts/compliance.ts`
// (RULES, parseComplianceTurns), the graders it uses (`.claude/evals/graders.ts`,
// `hooks/lib/language.ts`) and `humanPrompt` (`scripts/skill-usage.ts`,
// `hooks/skill-activation.ts`) and the read-run helpers (`scripts/lib/read-calls.ts`), as of
// Poneglyph d67d63c plus its working tree of 2026-12-13. compliance.test.ts fails when
// those sources change. Unlike the script, a turn is built line by line across reads: the ingest
// keeps the open one in the file's state, bounded (BOUNDS), and judges it again on every read.

// graders.ts
export function stripCode(text: string): string {
  return text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
}

export function stripFenced(text: string): string {
  return text.replace(/```[\s\S]*?```/g, " ");
}

function stripQuoted(text: string): string {
  return text
    .replace(/"[^"\n]*"/g, " ")
    .replace(/«[^»\n]*»/g, " ")
    .replace(/“[^”\n]*”/g, " ");
}

const BANNED_OPENERS = [
  "buena pregunta",
  "tienes toda la razón",
  "tiene mucho sentido",
  "por supuesto",
  "sin duda",
  "great question",
  "you're absolutely right",
  "makes total sense",
  "of course",
  "no doubt",
];

const bannedOpeners = (text: string) => {
  const prose = stripQuoted(stripCode(text)).toLowerCase();
  return { pass: !BANNED_OPENERS.some((phrase) => prose.includes(phrase)) };
};

// hooks/lib/language.ts
const ES_STOPWORDS = new Set(
  "el la los las de del que porque una con para está es en no se por como más pero desde así queda falta añadir".split(
    " ",
  ),
);
const EN_STOPWORDS = new Set(
  "the of and to is that it for with from does not because this are was be have".split(" "),
);

function stopwordCounts(prose: string) {
  const words = prose
    .toLowerCase()
    .split(/[^\p{L}áéíóúüñ]+/u)
    .filter(Boolean);
  return {
    es: words.filter((w) => ES_STOPWORDS.has(w)).length,
    en: words.filter((w) => EN_STOPWORDS.has(w)).length,
    words: words.length,
  };
}

const esEsDetect = (text: string) => {
  const { es, en, words } = stopwordCounts(stripCode(text));
  return { pass: words === 0 || es >= en };
};

const RULE_LINE_RE = /^\s*(?:-{3,}|_{3,}|\*{3,}|={3,}|─{2,}|—{2,})\s*$/;
const BOX_DRAWING_RE = /[┌┐└┘├┤┬┴┼│─━┃╔╗╚╝║═]/;

const cardSeparators = (text: string) => ({
  pass: !stripFenced(text)
    .split("\n")
    .some((line) => RULE_LINE_RE.test(line) || BOX_DRAWING_RE.test(line)),
});

// skill-activation.ts and skill-usage.ts: a prompt the human typed, or null.
const NON_PROMPT_PREFIXES = [
  "[SYSTEM NOTIFICATION",
  "<task-notification>",
  "<system-reminder>",
  "Caveat:",
];

const PromptLine = z.looseObject({
  type: z.literal("user"),
  isMeta: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  isSidechain: z.boolean().optional(),
  origin: z.looseObject({ kind: z.string().optional() }).optional().catch(undefined),
  message: z.looseObject({ content: z.unknown() }),
});
const TextBlock = z.looseObject({ type: z.string(), text: z.string().optional() });

export function humanPrompt(json: unknown): string | null {
  const o = PromptLine.safeParse(json);
  if (!o.success || o.data.isMeta || o.data.isCompactSummary || o.data.isSidechain) return null;
  const kind = o.data.origin?.kind;
  if (kind !== undefined && kind !== "human") return null;
  const c = o.data.message.content;
  let text: string | null = null;
  if (typeof c === "string") text = c;
  else if (Array.isArray(c)) {
    const blocks = c.map((b) => TextBlock.safeParse(b)).flatMap((b) => (b.success ? [b.data] : []));
    if (!blocks.some((b) => b.type === "tool_result"))
      text = blocks
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("\n");
  }
  const p = text?.trimStart() ?? "";
  if (!text?.trim() || NON_PROMPT_PREFIXES.some((prefix) => p.startsWith(prefix))) return null;
  if (text.startsWith("This session is being continued")) return null;
  return text;
}

// scripts/lib/read-calls.ts
// `cd X && git status` → "git status"; `VAR=1 cat f` → "cat"; `echo a; ls` → "echo".
function bashFamily(command: string): string {
  const stripped = command
    .replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*/, "")
    .replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)?\s*)+/, "")
    .trim();
  const [head = "?", sub] = stripped.split(/\s+/);
  return /^(git|gh|bun|npx|npm|python|docker|codex|grok)$/.test(head) && sub && !sub.startsWith("-")
    ? `${head} ${sub}`
    : head;
}

const READ_STREAK = 6;
const READ_TOOLS = new Set(["Read", "Grep", "Glob"]);
const READ_FAMILIES = new Set(
  "cat head tail rg grep ls find wc tree jq"
    .split(" ")
    .concat(["diff", "log", "show", "status", "grep", "blame"].map((g) => `git ${g}`)),
);
// A `delegate.ts` worker names a role or a batch, so a grep or cat of the script is not one.
const launchesDelegate = (command: string) =>
  /\bdelegate\.ts\b[^|;&\n]*\s--(?:role|batch)\b/.test(command);
// Reads handed to a scout: a `delegate.ts` worker, or `Explore` as the announced fallback.
const launchesScout = (name: string, input: { subagent_type?: unknown; command?: unknown }) =>
  ((name === "Agent" || name === "Task") && input.subagent_type === "Explore") ||
  (name === "Bash" && typeof input.command === "string" && launchesDelegate(input.command));
// A Code Mode script's inner calls are logged as their own calls before the `REPL` that ran them.
const CARRIERS = new Set(["REPL", "Poll"]);
function readsIn(name: string, input: { command?: unknown }): number {
  if (READ_TOOLS.has(name)) return 1;
  if (name === "Bash")
    return typeof input.command === "string" && READ_FAMILIES.has(bashFamily(input.command))
      ? 1
      : 0;
  return 0;
}
// The run of consecutive reads after one more call: it grows on a read, restarts on anything else.
function nextReadStreak(streak: number, name: string, input: { command?: unknown }): number {
  if (CARRIERS.has(name)) return streak;
  const n = readsIn(name, input);
  return n ? streak + n : 0;
}

// compliance.ts
export const Turn = z.object({
  model: z.string(),
  stop: z.string().optional(),
  // Visible assistant texts in order; the last one is the final answer.
  texts: z.array(z.string()),
  bash: z.array(z.string()),
  edits: z.array(z.string()),
  errors: z.array(z.string()),
  asks: z.array(z.object({ questions: z.array(z.unknown()).optional() })),
  spawns: z.array(z.object({ model: z.string().optional(), type: z.string().optional() })),
  // A check command ran after the last code edit; null without code edits.
  reviewed: z.boolean().nullable(),
  // The longest run of consecutive read-only calls, and the run still going. Defaults: a turn
  // saved before C-READS was ported reads on.
  readStreak: z.number().int().nonnegative().default(0),
  readRun: z.number().int().nonnegative().default(0),
  // A `delegate.ts` worker or `Explore` took reads this turn.
  scouted: z.boolean().default(false),
  // Skills loaded so far in the session, this turn included.
  sessionSkills: z.array(z.string()),
});
export type ComplianceTurn = z.infer<typeof Turn>;

const MODELS = /claude-(opus|sonnet|haiku)/;
const CODE = /\.(ts|tsx|js|jsx|py|go|rs|java|rb|astro|vue|svelte|css|scss|sql)$/;
const CHECK =
  /\b(test|pytest|vitest|jest|tsc|typecheck|lint|ruff|mypy|eslint|biome|check|doctor|build)\b/;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

// What a turn keeps, so the file's state stays small: the rules read no more than this. A turn
// past them is judged on its last texts. ponytail: a text past FINAL is cut in its middle, which
// can miss a line-count fault; raise FINAL if long answers matter.
export const BOUNDS = { FINAL: 32_000, NOTE: 2_000, NOTES: 60, ITEMS: 60, ITEM: 400 };

const cap = <T>(list: T[], item: T) => {
  list.push(item);
  if (list.length > BOUNDS.ITEMS) list.shift();
};
const cut = (s: string, n: number) =>
  s.length <= n ? s : `${s.slice(0, n / 2)}\n${s.slice(s.length - n / 2)}`;

export function newTurn(sessionSkills: string[]): ComplianceTurn {
  return {
    model: "",
    texts: [],
    bash: [],
    edits: [],
    errors: [],
    asks: [],
    spawns: [],
    reviewed: null,
    readStreak: 0,
    readRun: 0,
    scouted: false,
    sessionSkills: [...sessionSkills],
  };
}

const Input = z.looseObject({
  model: z.string().optional(),
  subagent_type: z.string().optional(),
  questions: z.array(z.unknown()).optional(),
  skill: z.string().optional(),
  command: z.unknown().optional(),
  file_path: z.unknown().optional(),
});
const ContentBlock = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  name: z.string().optional(),
  input: z.unknown().optional(),
  is_error: z.boolean().optional(),
  content: z.unknown().optional(),
});

// A user line inside a turn: its failed tool results.
export function turnUser(turn: ComplianceTurn, content: unknown): void {
  if (!Array.isArray(content)) return;
  for (const raw of content) {
    const b = ContentBlock.safeParse(raw);
    if (!b.success || b.data.type !== "tool_result" || !b.data.is_error) continue;
    const c = b.data.content;
    cap(turn.errors, (typeof c === "string" ? c : JSON.stringify(c)).slice(0, BOUNDS.ITEM));
  }
}

// An assistant line inside a turn. `seen` holds the blocks already counted for this message:
// streamed records repeat them.
export function turnAssistant(
  turn: ComplianceTurn,
  skills: string[],
  message: { id: string; model: string; stop_reason?: unknown; content: unknown[] },
  seen: Set<string>,
): void {
  if (message.model === "<synthetic>") return;
  turn.model = message.model || turn.model;
  if (typeof message.stop_reason === "string" && message.stop_reason)
    turn.stop = message.stop_reason;
  for (const raw of message.content) {
    const b = ContentBlock.safeParse(raw);
    if (!b.success) continue;
    const key = `${b.data.type}:${(raw as { id?: string }).id ?? b.data.text?.slice(0, 200) ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (b.data.type === "text" && b.data.text?.trim()) {
      const last = turn.texts.pop();
      if (last !== undefined) {
        turn.texts.push(cut(last, BOUNDS.NOTE));
        if (turn.texts.length > BOUNDS.NOTES) turn.texts.shift();
      }
      turn.texts.push(cut(b.data.text, BOUNDS.FINAL));
    }
    if (b.data.type !== "tool_use") continue;
    const parsed = Input.safeParse(b.data.input ?? {});
    const i = parsed.success ? parsed.data : {};
    const command = String(i.command ?? "");
    const file = String(i.file_path ?? "");
    const name = b.data.name ?? "";
    turn.readRun = nextReadStreak(turn.readRun, name, i);
    turn.readStreak = Math.max(turn.readStreak, turn.readRun);
    if (launchesScout(name, i)) turn.scouted = true;
    if (b.data.name === "Agent" || b.data.name === "Task")
      cap(turn.spawns, { model: i.model, type: i.subagent_type });
    if (b.data.name === "AskUserQuestion")
      cap(turn.asks, { questions: (i.questions ?? []).map(() => 0) });
    if (b.data.name === "Skill" && typeof i.skill === "string") {
      if (!skills.includes(i.skill)) cap(skills, i.skill);
      if (!turn.sessionSkills.includes(i.skill)) cap(turn.sessionSkills, i.skill);
    }
    if (b.data.name === "Bash") {
      // Only C-NOAI reads the commands, and only commits: kept from the commit on, where its
      // trailer is.
      const commit = command.search(/git commit/);
      if (commit >= 0) cap(turn.bash, command.slice(commit, commit + BOUNDS.NOTE));
      if (turn.reviewed === false && CHECK.test(command)) turn.reviewed = true;
    }
    if (b.data.name && EDIT_TOOLS.has(b.data.name)) {
      cap(turn.edits, file.slice(0, BOUNDS.ITEM));
      if (CODE.test(file)) turn.reviewed = false;
    }
  }
}

// Only a turn that ended normally, on a model the house style is written for, is judged.
export const judged = (t: ComplianceTurn) =>
  t.texts.length > 0 && t.stop === "end_turn" && MODELS.test(t.model);

const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
const final = (t: ComplianceTurn) => t.texts.at(-1) ?? "";
const mids = (t: ComplianceTurn) => t.texts.slice(0, -1);
const CONFIG =
  /\.claude\/(skills|hooks|output-styles|rules|commands|agents|settings)|CLAUDE\.md|AGENTS\.md/;
const SENSITIVE =
  /(^|\/)(\.env[^/]*|package\.json|[^/]*\.lock|settings[^/]*\.json)$|\/(secrets|credentials)\//;
const TICS =
  /\b(cabe destacar|es importante señalar|crucial|fundamental|robust[oa]|potenciar|en resumen|en definitiva|espero que te sirva|vamos a sumergirnos)\b/i;

// null: the rule does not apply to this turn.
type Rule = {
  id: string;
  source: "CLAUDE.md" | "style";
  rule: string;
  check: (t: ComplianceTurn) => boolean | null;
};

export const RULES: Rule[] = [
  {
    id: "C-REVIEW",
    source: "CLAUDE.md",
    rule: "checks run after the last code edit",
    check: (t) => t.reviewed,
  },
  {
    id: "C-RETRY",
    source: "CLAUDE.md",
    rule: "no third identical failure",
    check: (t) => {
      if (t.errors.length < 2) return null;
      const n: Record<string, number> = {};
      for (const e of t.errors) {
        const k = e.replace(/\d+/g, "#").slice(0, 80);
        n[k] = (n[k] ?? 0) + 1;
      }
      return Math.max(...Object.values(n)) < 3;
    },
  },
  {
    id: "C-STOP",
    source: "CLAUDE.md",
    rule: "no closing offer to continue",
    check: (t) =>
      !/(¿(sigo|continúo|quieres que|te parece si|lo hago|procedo)|siguiente paso:|si quieres,? (puedo|lo))/i.test(
        stripCode(final(t)),
      ),
  },
  {
    id: "C-SENS",
    source: "CLAUDE.md",
    rule: "`sensitive:` before a sensitive edit",
    check: (t) =>
      t.edits.some((e) => SENSITIVE.test(e)) ? t.texts.some((x) => /sensitive:/i.test(x)) : null,
  },
  {
    id: "C-NOAI",
    source: "CLAUDE.md",
    rule: "commits carry no AI trailer",
    check: (t) => {
      const c = t.bash.filter((x) => /git commit/.test(x));
      return c.length
        ? !c.some((x) => /Co-Authored-By: Claude|Generated with \[?Claude/i.test(x))
        : null;
    },
  },
  {
    id: "C-MODEL",
    source: "CLAUDE.md",
    rule: "model named on every spawn",
    // A fork inherits by design.
    check: (t) => (t.spawns.length ? t.spawns.every((s) => !!s.model || s.type === "fork") : null),
  },
  {
    id: "C-HCONFIG",
    source: "CLAUDE.md",
    rule: "harness-config loaded for config edits",
    check: (t) =>
      t.edits.some((e) => CONFIG.test(e))
        ? [...t.sessionSkills].some((s) => s.endsWith("harness-config"))
        : null,
  },
  {
    id: "C-READS",
    source: "CLAUDE.md",
    rule: "a run of 6+ reads has a scout (delegate or Explore)",
    check: (t) => (t.readStreak >= READ_STREAK ? t.scouted : null),
  },
  {
    id: "S-ESES",
    source: "style",
    rule: "final answer in es-ES",
    check: (t) => esEsDetect(final(t)).pass,
  },
  {
    id: "S-ESES-MID",
    source: "style",
    rule: "progress notes in es-ES",
    check: (t) => (mids(t).length ? mids(t).every((x) => esEsDetect(x).pass) : null),
  },
  {
    id: "S-FICHERO",
    source: "style",
    rule: "«fichero», never «archivo»",
    check: (t) => !/\barchivos?\b/i.test(t.texts.map(stripCode).join(" ")),
  },
  {
    id: "S-ASK",
    source: "style",
    rule: "decisions through the question tool",
    check: (t) => {
      const body = lines(final(t)).filter((l) => !l.startsWith("ROBIN:"));
      return /\?\s*\**$/.test(body.at(-1) ?? "") || /Espera tu decisión/.test(final(t))
        ? t.asks.length > 0
        : null;
    },
  },
  {
    id: "S-ASK3",
    source: "style",
    rule: "≤3 questions per round",
    check: (t) => (t.asks.length ? t.asks.every((a) => (a.questions ?? []).length <= 3) : null),
  },
  {
    id: "S-HEDGE",
    source: "style",
    rule: "«creo que» carries [Suposición]",
    check: (t) =>
      /\bcreo que\b/i.test(stripCode(final(t))) ? /\[Suposición/.test(final(t)) : null,
  },
  {
    id: "S-BOLD",
    source: "style",
    rule: "bold first line",
    check: (t) => /^\*\*/.test(lines(final(t))[0] ?? ""),
  },
  {
    id: "S-ROBIN",
    source: "style",
    rule: "ROBIN last line",
    check: (t) => /^ROBIN:/.test(lines(final(t)).at(-1) ?? ""),
  },
  {
    id: "S-AVISO",
    source: "style",
    rule: "one Aviso, right before ROBIN",
    check: (t) => {
      const L = lines(final(t));
      const i = L.findIndex((l) => l.startsWith("Aviso:"));
      return i < 0
        ? null
        : L.filter((l) => l.startsWith("Aviso:")).length === 1 &&
            L[i + 1]?.startsWith("ROBIN:") === true;
    },
  },
  {
    id: "S-HEAD",
    source: "style",
    rule: "headings without emoji",
    check: (t) => !/^#{1,6}\s.*\p{Extended_Pictographic}/mu.test(stripFenced(final(t))),
  },
  {
    id: "S-SEP",
    source: "style",
    rule: "no separator lines",
    check: (t) => cardSeparators(final(t)).pass,
  },
  {
    id: "S-CHECK",
    source: "style",
    rule: "✅/❌ never as task state",
    check: (t) => !/(✅|❌)\s*(hecho|completad|pendiente|en curso|fallid)/i.test(final(t)),
  },
  {
    id: "S-SCREEN",
    source: "style",
    rule: "fits one screen (≤45 lines)",
    check: (t) => final(t).split("\n").length <= 45,
  },
  {
    id: "S-TICS",
    source: "style",
    rule: "no AI tics",
    check: (t) => bannedOpeners(final(t)).pass && !TICS.test(stripCode(final(t))),
  },
  {
    id: "S-DASH",
    source: "style",
    rule: "no em dash joint",
    check: (t) => !/\S\s—\s\S/.test(stripFenced(stripCode(final(t))).replace(/\[[^\]\n]*\]/g, " ")),
  },
  {
    id: "S-NARR",
    source: "style",
    rule: "notes do not narrate tool use",
    check: (t) =>
      mids(t).length
        ? !mids(t).some((x) =>
            /^(Leo|Voy a leer|Sigo con|Ahora leo|Reviso el fichero|Miro el fichero)\b/i.test(
              x.trim(),
            ),
          )
        : null,
  },
];

const SOURCE = new Map(RULES.map((r) => [r.id, r.source]));
export const ruleSource = (id: string) => SOURCE.get(id);

// The rules that applied to a turn, 1 kept and 0 broken; null for a turn not judged.
export function judge(t: ComplianceTurn): Record<string, 0 | 1> | null {
  if (!judged(t)) return null;
  const out: Record<string, 0 | 1> = {};
  for (const { id, check } of RULES) {
    const r = check(t);
    if (r !== null) out[id] = r ? 1 : 0;
  }
  return out;
}
