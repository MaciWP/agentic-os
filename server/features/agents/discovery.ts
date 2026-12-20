import { readdir } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { z } from "zod";
import { AGENT_HARNESSES } from "../../../shared/harness-capabilities.ts";
import { jsonOrNull } from "../../json.ts";
import { run } from "../../run.ts";
import { ClaudeFile, FreehandMeta, GrokFile, readSmall } from "../sessions/scan.ts";
import type { AgentInfo, AgentState, TerminalInfo } from "../terminals/contract.ts";

// A record started this long before the terminal belongs to an earlier process with its pid.
export const START_SLACK_MS = 10_000;
const CODEX_TAIL_BYTES = 256 * 1024;

export const AGENTS = new Set<TerminalInfo["harness"]>(AGENT_HARNESSES);

// Busy is working; a permission asked or a finished turn both wait for the user.
const CLAUDE_STATE = new Map<string, AgentState>([
  ["busy", "working"],
  ["waiting", "needs_you"],
  ["idle", "needs_you"],
]);

export async function claudeSession(
  home: string,
  pid: number,
  startedMs: number,
): Promise<AgentInfo | null> {
  const raw = await readSmall(join(home, ".claude", "sessions", `${pid}.json`));
  const file = raw && ClaudeFile.safeParse(jsonOrNull(raw.text));
  if (!file?.success || file.data.pid !== pid) return null;
  if (file.data.startedAt !== undefined && file.data.startedAt < startedMs - START_SLACK_MS)
    return null;
  const info: AgentInfo = {
    sessionId: file.data.sessionId,
    state: CLAUDE_STATE.get(file.data.status ?? "") ?? null,
  };
  // "waiting" is Claude stopped mid-turn, on a permission ("permission prompt") or on a
  // question ("input needed"); "idle" is a finished turn.
  if (file.data.status !== "waiting") return info;
  return {
    ...info,
    asks: file.data.waitingFor === "permission prompt" ? "permission" : "question",
  };
}

// Grok's open sessions by pid.
export async function grokSessions(home: string): Promise<Map<number, string>> {
  const raw = await readSmall(join(home, ".grok", "active_sessions.json"));
  const file = raw && GrokFile.safeParse(jsonOrNull(raw.text));
  return new Map(file?.success ? file.data.map((s) => [s.pid, s.session_id]) : []);
}

// agy writes one log per process, `cli-YYYYMMDD_HHMMSS.log` stamped in local time when it starts,
// and holds it open on stderr and more descriptors (three on 1.5.26). It may also hold another
// process's log open once, read-only, so its own is the one held most often; a tie goes to the
// newest stamped by the time the terminal started.
const AGY_LOG = /^cli-(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.log$/;
const AGY_STREAMING =
  /\bStreaming conversation ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;
// ponytail: reads at most this much of one log back, enough for hours of a session; read a
// longer tail if a long-lived terminal ever loses its id.
const AGY_LOG_MAX_BYTES = 4 * 1024 * 1024;

export function agyLog(home: string, files: string[], startedMs: number): string | null {
  const root = join(home, ".gemini", "antigravity-cli", "log") + sep;
  const held = new Map<string, { at: number; times: number }>();
  for (const path of files) {
    if (!path.startsWith(root)) continue;
    const m = AGY_LOG.exec(basename(path));
    if (!m) continue;
    const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const at = new Date(y, mo - 1, d, h, mi, s).getTime();
    if (at > startedMs + START_SLACK_MS) continue;
    held.set(path, { at, times: (held.get(path)?.times ?? 0) + 1 });
  }
  let best: { path: string; at: number; times: number } | null = null;
  for (const [path, l] of held)
    if (best === null || l.times > best.times || (l.times === best.times && l.at > best.at))
      best = { path, ...l };
  return best?.path ?? null;
}

// The conversation an agy log streams: it names each one its process opens (new, resumed or
// switched to), so the last named is the one in use.
export async function agyStreamed(log: string): Promise<string | null> {
  let id: string | null = null;
  await scanBackwards(
    log,
    (line) => {
      id = AGY_STREAMING.exec(line)?.[1]?.toLowerCase() ?? null;
      return id !== null;
    },
    AGY_LOG_MAX_BYTES,
  );
  return id;
}

// FreeHand holds no session file open. Each interactive process writes
// `~/.freehand/sessions/<id>/session.json` with its folder as it starts, and the id begins with
// that local time (0.1.3). `-p` runs write one too, marked not interactive.
const FREEHAND_ID = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-[0-9a-f]{6}$/;
// Its session starts after the terminal does and its id is floored to the second, so a session
// stamped a full second or more before a terminal started belongs to an earlier one.
const FREEHAND_SLACK_MS = 1_000;
export type FreehandSession = { id: string; cwd: string; at: number };

// The interactive FreeHand sessions started since `sinceMs`, oldest first.
export async function freehandSessions(home: string, sinceMs: number): Promise<FreehandSession[]> {
  const root = join(home, ".freehand", "sessions");
  const names = await readdir(root).catch(() => [] as string[]);
  const out: FreehandSession[] = [];
  for (const name of names) {
    const m = FREEHAND_ID.exec(name);
    if (!m) continue;
    const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const at = new Date(y, mo - 1, d, h, mi, s).getTime();
    if (at < sinceMs) continue;
    const raw = await readSmall(join(root, name, "session.json"));
    const meta = raw && FreehandMeta.safeParse(jsonOrNull(raw.text));
    if (meta?.success && meta.data.id === name && meta.data.interactive)
      out.push({ id: name, cwd: meta.data.cwd, at });
  }
  return out.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

export type FreehandTerminal = { id: string; cwd: string; startedMs: number; known: string | null };

// Which session each running FreeHand terminal is in, as no pid ties them. A session goes to one
// terminal: the newest terminal first takes the oldest session of its folder started since it
// did. A terminal that has one moves to a newer one (`/new`) only while it is the only FreeHand
// terminal in its folder. `claimed`: sessions other terminals' rows name, ended ones included.
// ponytail: two FreeHand terminals in one folder keep their first session after a `/new`, and a
// terminal alone in its folder moves to a `freehand` started there from another app; read the
// session's own log if either ever matters.
export function claimFreehand(
  terminals: FreehandTerminal[],
  sessions: FreehandSession[],
  claimed: Iterable<string> = [],
): Map<string, string | null> {
  const taken = new Set([...claimed, ...terminals.flatMap((t) => (t.known ? [t.known] : []))]);
  const out = new Map<string, string | null>();
  for (const t of [...terminals].sort((a, b) => b.startedMs - a.startedMs)) {
    // Only a session newer than the one it has: the one it left with `/new` is no one's now.
    const after = sessions.find((s) => s.id === t.known)?.at ?? Number.NEGATIVE_INFINITY;
    const mine = sessions.filter(
      (s) =>
        s.cwd === t.cwd &&
        s.at > t.startedMs - FREEHAND_SLACK_MS &&
        s.at >= after &&
        !taken.has(s.id),
    );
    const alone = terminals.filter((o) => o.cwd === t.cwd).length === 1;
    const pick = t.known === null ? mine[0] : alone ? mine.at(-1) : undefined;
    if (pick) taken.add(pick.id);
    out.set(t.id, pick?.id ?? t.known);
  }
  return out;
}

export type Rollout = { path: string; id: string };

// The files each pid holds open, from `lsof -Fn`: a `p` line per process, then an `n` line
// per file name. Other lines are skipped.
export function parseLsof(text: string): Map<number, string[]> {
  const out = new Map<number, string[]>();
  let files: string[] | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) {
      files = [];
      out.set(Number(line.slice(1)), files);
    } else if (line.startsWith("n")) files?.push(line.slice(1));
  }
  return out;
}

export type OpenFiles = (pids: number[]) => Promise<Map<number, string[]>>;

// One lsof call for every pid asked about. A pid that has gone is simply missing.
export const lsofOpenFiles: OpenFiles = async (pids) => {
  if (pids.length === 0) return new Map();
  const res = await run(["/usr/sbin/lsof", "-a", "-p", pids.join(","), "-Fn"], {
    env: { LC_ALL: "C", PATH: "/usr/bin:/bin:/usr/sbin" },
    timeoutMs: 5_000,
  });
  return parseLsof(res.stdout);
};

const ROLLOUT_NAME =
  /^rollout-.+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

// The Codex rollouts among a process's open files, oldest first: the name starts with the
// time Codex created it, and ends with the session id `codex resume` takes.
export function codexRollouts(home: string, files: string[]): Rollout[] {
  const root = join(home, ".codex", "sessions") + sep;
  const out: Rollout[] = [];
  for (const path of files) {
    if (!path.startsWith(root)) continue;
    const id = ROLLOUT_NAME.exec(basename(path))?.[1];
    if (id) out.push({ path, id });
  }
  return out.sort((a, b) => basename(a.path).localeCompare(basename(b.path)));
}

const CodexEvent = z.looseObject({
  type: z.literal("event_msg"),
  payload: z.looseObject({ type: z.string() }),
});

// Visits a JSONL file's lines from the last one back until `visit` returns true, a tail at a
// time: one turn's output can push what is looked for out of the last tail. A tail is cut at
// a newline byte, which never sits inside a UTF-8 character, so each line is decoded whole.
// False when the file cannot be read; it stops after `maxBytes` read.
export async function scanBackwards(
  path: string,
  visit: (line: string) => boolean,
  maxBytes = Number.POSITIVE_INFINITY,
): Promise<boolean> {
  const file = Bun.file(path);
  if (!(await file.exists())) return false;
  let end = file.size;
  let carry = new Uint8Array(0);
  while (end > 0 && file.size - end < maxBytes) {
    const start = Math.max(0, end - CODEX_TAIL_BYTES);
    const chunk = await file
      .slice(start, end)
      .bytes()
      .catch(() => null);
    if (chunk === null) return false;
    let bytes = new Uint8Array(chunk.length + carry.length);
    bytes.set(chunk);
    bytes.set(carry, chunk.length);
    // The first line may begin in the tail before this one; a tail with no newline is all one line.
    const newline = bytes.indexOf(0x0a);
    const cut = start === 0 ? 0 : newline === -1 ? bytes.length : newline + 1;
    carry = bytes.slice(0, cut);
    bytes = bytes.subarray(cut);
    const lines = new TextDecoder().decode(bytes).split("\n");
    for (let i = lines.length - 1; i >= 0; i--) if (visit(lines[i] ?? "")) return true;
    end = start;
  }
  return true;
}

// The last turn event of a rollout. Codex records no approval request, so a permission it
// waits on still reads as working.
export async function codexState(path: string): Promise<AgentState | null> {
  // No turn yet: it waits for the first prompt.
  let state: AgentState = "needs_you";
  const read = await scanBackwards(path, (line) => {
    if (!line.includes('"event_msg"')) return false;
    const event = CodexEvent.safeParse(jsonOrNull(line));
    const type = event.success ? event.data.payload.type : "";
    if (type === "task_started") state = "working";
    else if (type !== "task_complete" && type !== "turn_aborted") return false;
    return true;
  });
  return read ? state : null;
}
