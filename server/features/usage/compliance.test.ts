import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../db.ts";
import { ClaudeState, claudeLines } from "./claude.ts";
import { BOUNDS, humanPrompt } from "./compliance.ts";
import { UsageIngest } from "./ingest.ts";

const T = (s: number) => new Date(Date.UTC(2026, 9, 20, 10, 0, s)).toISOString();
const file = { sessionId: "s-1", agent: "" };
const MODEL = "claude-opus-5-5";

let seq = 0;
const prompt = (text: string, uuid: string) =>
  JSON.stringify({
    type: "user",
    uuid,
    timestamp: T(seq++),
    entrypoint: "cli",
    message: { role: "user", content: text },
  });
const assistant = (id: string, blocks: unknown[], stop: string | null = null) =>
  JSON.stringify({
    type: "assistant",
    uuid: `a-${seq}`,
    timestamp: T(seq++),
    entrypoint: "cli",
    message: { id, model: MODEL, stop_reason: stop, content: blocks },
  });
const text = (t: string) => ({ type: "text", text: t });
const tool = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
const failed = (id: string, content: string) =>
  JSON.stringify({
    type: "user",
    uuid: `r-${seq}`,
    timestamp: T(seq++),
    message: { content: [{ type: "tool_result", tool_use_id: id, is_error: true, content }] },
  });

// Two turns that break or keep most rules, two read runs (C-READS), and a last one cut short.
const LINES = [
  prompt("arregla el login", "p1"),
  assistant("m1", [text("Leo el fichero de configuración del servidor.")]),
  assistant("m1", [tool("t1", "Edit", { file_path: "/r/app/server/login.ts" })]),
  assistant("m2", [tool("t2", "Bash", { command: "bun test ./server" })]),
  assistant("m3", [tool("t3", "Agent", { subagent_type: "Explore", prompt: "x" })]),
  assistant("m4", [tool("t4", "AskUserQuestion", { questions: [1, 2, 3, 4] })]),
  assistant("m5", [tool("t5", "Edit", { file_path: "/r/app/.env" })]),
  assistant("m6", [tool("t6", "Bash", { command: "git commit -m 'x\n\nCo-Authored-By: Claude'" })]),
  failed("t6", "error 1: hook refused"),
  failed("t6", "error 2: hook refused"),
  failed("t6", "error 3: hook refused"),
  assistant(
    "m7",
    [
      text(
        "**Hecho.**\n\nEl archivo de login ya valida — y el test pasa.\n\nAviso: falta probarlo en el móvil.\nROBIN: login arreglado; falta el móvil.",
      ),
    ],
    "end_turn",
  ),
  prompt("<task-notification>done</task-notification>", "n1"),
  prompt("and now the profile page", "p2"),
  assistant("m8", [tool("t8", "Skill", { skill: "harness-config" })]),
  assistant("m8", [tool("t9", "Edit", { file_path: "/r/app/.claude/skills/x/SKILL.md" })]),
  assistant("m9", [text("The profile page is done. Should I deploy it?")], "end_turn"),
  // Six reads in a row (a Code Mode carrier neither adds nor breaks the run), then a scout.
  prompt("revisa los logs", "p4"),
  assistant("m11", [tool("t11", "Bash", { command: "cd /r/app && git status" })]),
  assistant("m11", [tool("t12", "Read", { file_path: "/r/app/a.ts" })]),
  assistant("m12", [tool("t13", "Grep", { pattern: "x" })]),
  assistant("m12", [tool("t14", "REPL", { code: "x" })]),
  assistant("m13", [tool("t15", "Glob", { pattern: "*.ts" })]),
  assistant("m13", [tool("t16", "Bash", { command: "LANG=C cat /r/app/b.ts" })]),
  assistant("m14", [tool("t17", "Read", { file_path: "/r/app/c.ts" })]),
  assistant("m14", [tool("t18", "Agent", { subagent_type: "Explore", model: "haiku" })]),
  assistant("m15", [text("**Los logs están limpios.**\nROBIN: nada que arreglar.")], "end_turn"),
  // Five reads, an edit that ends the run, then six more with no scout.
  prompt("y los de ayer", "p5"),
  ...[1, 2, 3, 4, 5].map((n) =>
    assistant(`m2${n}`, [tool(`t2${n}`, "Read", { file_path: `/r/app/${n}.ts` })]),
  ),
  assistant("m26", [tool("t26", "Write", { file_path: "/r/app/notes.md" })]),
  ...[1, 2, 3, 4, 5, 6].map((n) =>
    assistant(`m3${n}`, [tool(`t3${n}`, "Bash", { command: `git log -n ${n}` })]),
  ),
  assistant("m40", [text("**Ayer tampoco hay errores.**\nROBIN: nada que arreglar.")], "end_turn"),
  prompt("y el logout", "p3"),
  assistant("m10", [text("Miro el fichero.")]),
];

// Reads the lines in two parts, the state saved and read back between them as the ingest does,
// and returns the last row each turn got.
function turnsOf(lines: string[], split: number) {
  const rows = new Map<string, { name: string; detail: string }>();
  let state = ClaudeState.parse({ cwd: "/r/app", branch: "main" });
  for (const part of [lines.slice(0, split), lines.slice(split)]) {
    for (const e of claudeLines(part, file, state).events)
      if (e.kind === "turn") rows.set(e.id, { name: e.name, detail: e.detail });
    state = ClaudeState.parse(JSON.parse(JSON.stringify(state)));
  }
  return [...rows].map(([id, r]) => ({ id, ...r, rules: r.detail ? JSON.parse(r.detail) : null }));
}

describe("turn compliance", () => {
  test("each prompt is a turn; the rules read the same however the reads split", () => {
    const whole = turnsOf(LINES, LINES.length);
    expect(whole.map((t) => [t.id, t.name])).toEqual([
      ["p1", MODEL],
      ["p2", MODEL],
      ["p4", MODEL],
      ["p5", MODEL],
      ["p3", MODEL],
    ]);
    expect(whole[0]?.rules).toEqual({
      "C-REVIEW": 1,
      "C-RETRY": 0,
      "C-STOP": 1,
      "C-SENS": 0,
      "C-NOAI": 0,
      "C-MODEL": 0,
      "S-ESES": 1,
      "S-ESES-MID": 1,
      "S-FICHERO": 0,
      "S-ASK3": 0,
      "S-BOLD": 1,
      "S-ROBIN": 1,
      "S-AVISO": 1,
      "S-HEAD": 1,
      "S-SEP": 1,
      "S-CHECK": 1,
      "S-SCREEN": 1,
      "S-TICS": 1,
      "S-DASH": 0,
      "S-NARR": 0,
    });
    expect(whole[1]?.rules).toMatchObject({ "C-HCONFIG": 1, "S-ESES": 0, "S-ASK": 0 });
    expect(whole[1]?.rules).not.toHaveProperty("C-READS");
    expect(whole[2]?.rules).toMatchObject({ "C-READS": 1 });
    expect(whole[3]?.rules).toMatchObject({ "C-READS": 0 });
    // Still running when the file ends: written, not judged.
    expect(whole[4]?.rules).toBeNull();
    for (let split = 1; split < LINES.length; split++)
      expect({ split, turns: turnsOf(LINES, split) }).toEqual({ split, turns: whole });
  });

  test("a subagent's file and an SDK run have no turns", () => {
    const sdk = LINES.map((l) => l.replaceAll('"entrypoint":"cli"', '"entrypoint":"sdk-cli"'));
    const kinds = (lines: string[], agent: string) =>
      claudeLines(lines, { ...file, agent }, { cwd: "", branch: "" }).events.filter(
        (e) => e.kind === "turn",
      );
    expect(kinds(LINES, "a-1")).toEqual([]);
    expect(kinds(sdk, "")).toEqual([]);
  });

  test("what a prompt cannot be: a notification, a summary, a tool result", () => {
    expect(humanPrompt(JSON.parse(prompt("hola", "x")))).toBe("hola");
    expect(humanPrompt(JSON.parse(prompt("<system-reminder>x", "x")))).toBeNull();
    expect(
      humanPrompt({ type: "user", isCompactSummary: true, message: { content: "x" } }),
    ).toBeNull();
    expect(humanPrompt(JSON.parse(failed("t", "x")))).toBeNull();
  });

  test("a long answer is kept within bounds, and its last line still judged", () => {
    const long = `**Sí.**\n${"línea de la respuesta\n".repeat(5000)}ROBIN: hecho.`;
    const state = ClaudeState.parse({ cwd: "", branch: "" });
    const out = claudeLines(
      [prompt("x", "q1"), assistant("m", [text(long)], "end_turn")],
      file,
      state,
    );
    expect(state.turn?.texts[0]?.length).toBeLessThanOrEqual(BOUNDS.FINAL + 1);
    const rules = JSON.parse(out.events.find((e) => e.kind === "turn")?.detail ?? "{}");
    expect([rules["S-BOLD"], rules["S-ROBIN"], rules["S-SCREEN"]]).toEqual([1, 1, 0]);
  });

  test("a commit at the end of a long command keeps its trailer", () => {
    const command = `${"echo x && ".repeat(400)}git commit -m 'x\n\nCo-Authored-By: Claude'`;
    expect(command.length).toBeGreaterThan(BOUNDS.NOTE);
    const out = claudeLines(
      [
        prompt("x", "q2"),
        assistant(
          "c",
          [tool("tc", "Bash", { command }), text("**Sí.**\nROBIN: hecho.")],
          "end_turn",
        ),
      ],
      file,
      ClaudeState.parse({ cwd: "", branch: "" }),
    );
    const rules = JSON.parse(out.events.find((e) => e.kind === "turn")?.detail ?? "{}");
    expect(rules["C-NOAI"]).toBe(0);
  });
});

describe("context sizes", () => {
  test("a hook's added text and a skill's body: their bytes and names, never the text", () => {
    const body = "Base directory for this skill: /h/.claude/skills/dev-workflow\n\n# dev — ñ";
    const out = claudeLines(
      [
        JSON.stringify({
          type: "attachment",
          uuid: "c1",
          timestamp: T(1),
          attachment: {
            type: "hook_additional_context",
            hookName: "UserPromptSubmit",
            content: ["ab", "cd"],
          },
        }),
        JSON.stringify({
          type: "user",
          uuid: "k1",
          isMeta: true,
          timestamp: T(2),
          message: { content: [{ type: "text", text: body }] },
        }),
      ],
      file,
      { cwd: "", branch: "" },
    );
    expect(out.events.map((e) => [e.kind, e.name, e.detail, e.size])).toEqual([
      ["context", "UserPromptSubmit", "hook", 5],
      ["skill_text", "dev-workflow", "", Buffer.byteLength(body)],
    ]);
  });
});

describe("reading Claude's sources again (migration 016)", () => {
  test("writes no row twice, and a turn read in parts is one row", async () => {
    const home = mkdtempSync(join(tmpdir(), "aos-016-"));
    try {
      // Within the retention window.
      const at = new Date(Date.now() - 3_600_000).toISOString();
      const lines = LINES.map((l) => l.replace(/"timestamp":"[^"]+"/, `"timestamp":"${at}"`));
      const project = join(home, ".claude", "projects", "-r-app");
      mkdirSync(project, { recursive: true });
      const transcript = join(project, "s-1.jsonl");
      writeFileSync(transcript, `${lines.slice(0, 12).join("\n")}\n`);
      const runs = join(home, ".claude", "learned", "hook-runs");
      mkdirSync(runs, { recursive: true });
      const run = (fields: Record<string, unknown>) =>
        JSON.stringify({
          at,
          host: "claude",
          session: "s-1",
          ms: 3,
          exit: 0,
          outcome: "ok",
          out: 40,
          ...fields,
        });
      writeFileSync(
        join(runs, "2026-10.jsonl"),
        `${run({ hook: "instructions-loaded.ts", event: "InstructionsLoaded", file: "CLAUDE.md", type: "User", bytes: 900 })}\n${run({ hook: "turn-nudges.ts", event: "UserPromptSubmit", nudges: ["es-ES", "ROBIN"] })}\n`,
      );
      const db = openDb(":memory:");
      const ingest = new UsageIngest({ db, home, grokUsage: null });
      const counts = () =>
        db
          .query(
            "SELECT kind, count(*) AS n, count(DISTINCT id) AS ids FROM agent_events GROUP BY kind ORDER BY kind",
          )
          .all();
      expect((await ingest.run()).errors).toEqual([]);
      // The rest of the transcript arrives: the open turn is written again, not added.
      appendFileSync(transcript, `${lines.slice(12).join("\n")}\n`);
      expect((await ingest.run()).errors).toEqual([]);
      const before = counts();
      const turns = db
        .query("SELECT id, detail FROM agent_events WHERE kind = 'turn' ORDER BY at")
        .all();
      // What 016 does to make the ingest read Claude's sources again.
      db.run("DELETE FROM agent_sources WHERE harness = 'claude'");
      expect((await ingest.run()).errors).toEqual([]);
      expect(counts()).toEqual(before);
      expect(
        db.query("SELECT id, detail FROM agent_events WHERE kind = 'turn' ORDER BY at").all(),
      ).toEqual(turns);
      expect(before).toContainEqual({ kind: "turn", n: 5, ids: 5 });
      expect(before).toContainEqual({ kind: "context", n: 1, ids: 1 });
      expect(before).toContainEqual({ kind: "nudge", n: 2, ids: 2 });
      // A transcript quiet for a day: its open turn leaves the state; its rows stay.
      const state = () =>
        db
          .query<{ turn: string | null }, []>(
            "SELECT json_extract(state, '$.turn') AS turn FROM agent_sources WHERE path LIKE '%s-1.jsonl'",
          )
          .get()?.turn;
      expect(state()).not.toBeNull();
      const old = new Date(Date.now() - 2 * 86_400_000);
      utimesSync(transcript, old, old);
      expect((await ingest.run()).errors).toEqual([]);
      expect(state()).toBeNull();
      expect(counts()).toEqual(before);
      expect(
        db.query("SELECT size FROM agent_events WHERE kind = 'hook' AND id LIKE 'run:%'").all(),
      ).toEqual([{ size: 40 }, { size: 40 }]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// The port against its source. Poneglyph's repo: PONEGLYPH_SOURCE, else beside this one.
const ROOT = join(import.meta.dir, "..", "..", "..");
const PONEGLYPH = process.env.PONEGLYPH_SOURCE ?? join(ROOT, "..", "poneglyph");
const present = existsSync(join(PONEGLYPH, ".claude", "scripts", "compliance.ts"));

// The declarations ported, by file. A change to any of them changes the hash.
const PORTED: Record<string, string[]> = {
  ".claude/scripts/compliance.ts": [
    "MODELS",
    "CODE",
    "CHECK",
    "EDIT_TOOLS",
    "parseComplianceTurns",
    "lines",
    "final",
    "mids",
    "CONFIG",
    "SENSITIVE",
    "TICS",
    "RULES",
  ],
  ".claude/evals/graders.ts": [
    "stripCode",
    "stripFenced",
    "stripQuoted",
    "BANNED_OPENERS",
    "bannedOpeners",
    "esEsDetect",
    "RULE_LINE_RE",
    "BOX_DRAWING_RE",
    "cardSeparators",
  ],
  ".claude/hooks/lib/language.ts": ["ES_STOPWORDS", "EN_STOPWORDS", "stopwordCounts"],
  ".claude/scripts/skill-usage.ts": ["humanPrompt"],
  ".claude/hooks/skill-activation.ts": ["NON_PROMPT_PREFIXES", "isNonHumanPayload"],
  ".claude/scripts/lib/read-calls.ts": [
    "bashFamily",
    "READ_STREAK",
    "READ_TOOLS",
    "READ_FAMILIES",
    "launchesDelegate",
    "launchesScout",
    "CARRIERS",
    "readsIn",
    "nextReadStreak",
  ],
};
// Poneglyph d67d63c plus its working tree of 2026-12-13.
const PORTED_HASH = "b245c0cd531a5b85d23c91c109b8134ea08d481f1bc027da9b971b8e0892aba7";

// A top-level declaration: its first line, to the line that closes it at column 0.
function declaration(source: string, name: string): string {
  const lines = source.split("\n");
  const start = lines.findIndex((l) =>
    new RegExp(`^(export )?(const|function|interface) ${name}\\b`).test(l),
  );
  if (start < 0) throw new Error(`${name}: not found`);
  const first = lines[start] ?? "";
  if (/;\s*$/.test(first) && !/[[{(]\s*$/.test(first)) return first;
  const end = lines.findIndex((l, i) => i > start && /^(\}|\];|\}\)?;|\] as const;)/.test(l));
  return lines.slice(start, end + 1).join("\n");
}

describe.skipIf(!present)("drift from Poneglyph's source", () => {
  test("the ported declarations are as they were when ported", () => {
    const hash = createHash("sha256");
    for (const [path, names] of Object.entries(PORTED)) {
      const source = readFileSync(join(PONEGLYPH, path), "utf8");
      for (const name of names) hash.update(declaration(source, name));
    }
    expect(hash.digest("hex")).toBe(PORTED_HASH);
  });

  test("the port judges the turns as the script does", async () => {
    const script = await import(join(PONEGLYPH, ".claude", "scripts", "compliance.ts"));
    const theirs = (script.parseComplianceTurns(LINES) as unknown[]).map((t) =>
      Object.fromEntries(
        (script.RULES as { id: string; check: (t: unknown) => boolean | null }[]).flatMap(
          ({ id, check }) => {
            const r = check(t);
            return r === null ? [] : [[id, r ? 1 : 0]];
          },
        ),
      ),
    );
    const ours = turnsOf(LINES, LINES.length).flatMap((t) => (t.rules ? [t.rules] : []));
    expect(ours).toEqual(theirs);
  });
});
