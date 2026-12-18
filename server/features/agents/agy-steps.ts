import { Database } from "bun:sqlite";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ConversationMessage, ConversationStep } from "../../../shared/terminals.ts";
import { assemble, type Part, redact, userText } from "./turns.ts";

// An agy (Antigravity CLI) conversation, for the reader: its SQLite file holds one row per step,
// and each step's payload is protobuf with no published schema. The field numbers below were
// measured on the owner's local conversations (2026-12-13, 87 files); a field agy moves or
// renames is skipped, never guessed.
//
// steps.step_type | payload field | what it holds
// 14 (user)       | 19.2          | the user's words
// 15 (answer)     | 20.1          | the words shown; 20.3 the thinking summary;
//                 |               | 20.7 each tool call: 1 id, 2 name, 3 arguments as JSON
// 17 (error)      | 24.3.1        | the error's words (a quota reached)
// Any step's 5.1 is when it began: { 1: seconds, 2: nanos }. Other step types (hook notes,
// compaction summaries, tool outputs) are not shown.

const USER = 14;
const ANSWER = 15;
const ERROR = 17;
// The newest steps read: a long conversation's answers are a few hundred.
const STEPS_READ = 2000;
const SUMMARY_CHARS = 120;

type Field = { n: number; varint?: number; bytes?: Uint8Array };

// The fields of one protobuf message: varints and length-delimited values only; fixed-width ones
// are skipped. Null when the bytes are not a message (a length past the end, a bad wire type).
export function protoFields(b: Uint8Array): Field[] | null {
  const out: Field[] = [];
  let i = 0;
  const varint = (): number | null => {
    let v = 0;
    for (let shift = 1, k = 0; k < 10; k++, shift *= 128) {
      const x = b[i++];
      if (x === undefined) return null;
      v += (x & 0x7f) * shift;
      if (x < 0x80) return v;
    }
    return null;
  };
  while (i < b.length) {
    const key = varint();
    if (key === null) return null;
    const n = Math.floor(key / 8);
    const wire = key % 8;
    if (n === 0) return null;
    if (wire === 0) {
      const v = varint();
      if (v === null) return null;
      out.push({ n, varint: v });
    } else if (wire === 2) {
      const len = varint();
      if (len === null || i + len > b.length) return null;
      out.push({ n, bytes: b.subarray(i, i + len) });
      i += len;
    } else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else return null;
  }
  return i === b.length ? out : null;
}

// The message at a path of field numbers, the first of each.
function at(b: Uint8Array, path: number[]): Uint8Array | null {
  let here: Uint8Array | null = b;
  for (const n of path) {
    if (!here) return null;
    here = protoFields(here)?.find((f) => f.n === n)?.bytes ?? null;
  }
  return here;
}
const all = (b: Uint8Array | null, n: number) =>
  (b ? (protoFields(b) ?? []) : []).flatMap((f) => (f.n === n && f.bytes ? [f.bytes] : []));
const decoder = new TextDecoder("utf-8", { fatal: true });
function text(b: Uint8Array | null): string | null {
  if (!b) return null;
  try {
    return decoder.decode(b);
  } catch {
    return null;
  }
}

function began(payload: Uint8Array): string | null {
  const time = at(payload, [5, 1]);
  const secs = time && protoFields(time)?.find((f) => f.n === 1)?.varint;
  return secs ? new Date(secs * 1000).toISOString() : null;
}

const summary = (raw: string) => {
  const line = (raw.split("\n").find((l) => l.trim()) ?? "").trim();
  const short = redact(line.replace(/\/(?:Users|home)\/[^/\s"']+/g, "~"));
  return short.length > SUMMARY_CHARS ? `${short.slice(0, SUMMARY_CHARS - 1)}…` : short;
};
const fileName = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) ?? path;
const strOf = (args: Record<string, unknown>, key: string) =>
  typeof args[key] === "string" ? (args[key] as string) : "";

// A tool call as the reader's row: agy's own tools under the names the other harnesses use.
export function agyTool(name: string, json: string): ConversationStep {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
  } catch {}
  const row = (label: string, about: string): ConversationStep => ({
    type: "tool",
    name: label,
    summary: summary(about),
    state: "ok",
  });
  switch (name) {
    case "read_file":
      return row("Read", fileName(strOf(args, "Path")));
    case "write_file":
      return row("Write", fileName(strOf(args, "Path")));
    case "edit_file":
      return row("Edit", fileName(strOf(args, "Path")));
    case "run_command":
      return row("Bash", strOf(args, "CommandLine"));
    case "search_web":
      return row("WebSearch", strOf(args, "query"));
    case "ask_question": {
      // agy's own question dialog: its first question, which the reader cannot answer.
      const first = Array.isArray(args.questions) ? args.questions[0] : undefined;
      const asked =
        first && typeof first === "object"
          ? strOf(first as Record<string, unknown>, "question")
          : "";
      return row("Question", asked);
    }
    default:
      return row(name, Object.values(args).find((v) => typeof v === "string") ?? "");
  }
}

// One step as the parts the reader assembles; a step it cannot decode gives an `other` row.
export function agyStepParts(type: number, payload: Uint8Array): Part[] {
  const when = protoFields(payload) ? began(payload) : null;
  const other: Part[] = [{ kind: "step", step: { type: "other", kind: `agy-${type}` }, at: when }];
  if (!protoFields(payload)) return other;
  if (type === USER) {
    const raw = text(at(payload, [19, 2]));
    if (raw === null) return other;
    const said = userText(raw);
    return said ? [{ kind: "msg", role: "user", at: when, ...said }] : [];
  }
  if (type === ERROR) {
    const raw = text(at(payload, [24, 3, 1]));
    return raw ? [{ kind: "msg", role: "assistant", text: raw.trim(), at: when }] : other;
  }
  if (type !== ANSWER) return [];
  const answer = at(payload, [20]);
  if (!answer) return other;
  const parts: Part[] = [];
  const thought = text(at(answer, [3]));
  if (thought) parts.push({ kind: "step", step: { type: "thinking", text: thought }, at: when });
  for (const call of all(answer, 7)) {
    const name = text(at(call, [2]));
    if (name)
      parts.push({ kind: "step", step: agyTool(name, text(at(call, [3])) ?? "{}"), at: when });
  }
  const words = text(at(answer, [1]))?.trim();
  if (words) parts.push({ kind: "msg", role: "assistant", text: words, at: when });
  return parts;
}

// The conversation's file: its id names it, and only a session id reaches here.
export const agyConversationPath = (home: string, id: string) =>
  join(home, ".gemini", "antigravity-cli", "conversations", `${id}.db`);

const read = new Map<string, { stamp: string; parts: Part[] }>();
// The last `limit` messages of an agy conversation; null when its file is missing or cannot be
// read (the reader then offers the terminal). Read as an immutable snapshot: agy keeps the file
// open, and a read-only open of it is refused; a torn read fails and is not kept.
export async function agyConversation(
  path: string,
  limit: number,
): Promise<ConversationMessage[] | null> {
  const s = await stat(path).catch(() => null);
  if (!s) return null;
  const stamp = `${s.size}:${s.mtimeMs}`;
  let parts = read.get(path)?.stamp === stamp ? read.get(path)?.parts : undefined;
  if (!parts) {
    let db: Database | null = null;
    try {
      db = new Database(`file:${encodeURI(path)}?immutable=1`, { readonly: true });
      const rows = db
        .query(
          `select step_type as type, step_payload as payload from steps
           where step_type in (${USER}, ${ANSWER}, ${ERROR}) order by idx desc limit ${STEPS_READ}`,
        )
        .all() as { type: number; payload: Uint8Array | null }[];
      parts = rows
        .toReversed()
        .flatMap((r) => (r.payload ? agyStepParts(r.type, new Uint8Array(r.payload)) : []));
    } catch {
      return null;
    } finally {
      db?.close();
    }
    read.delete(path);
    read.set(path, { stamp, parts });
    if (read.size > 16) read.delete(read.keys().next().value as string);
  }
  return assemble(parts, limit);
}
