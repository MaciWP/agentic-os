import { stat } from "node:fs/promises";
import { z } from "zod";
import { ContextUsage } from "../../../shared/context-usage.ts";
import { jsonOrNull } from "../../json.ts";
import type { TerminalInfo } from "../terminals/contract.ts";
import { claudeTranscript } from "../terminals/transcript.ts";
import { scanBackwards } from "./discovery.ts";

// The last `/context` a Claude session ran, read from its transcript: Claude Code writes the
// report there as Markdown, in a record of its own (`isMeta`) that opens with this heading.
// Measured on 2.1.337. The screen draws the same figures as a grid, which is not read.
const HEADING = "## Context Usage";
// A report is read right after it is asked for: the scan stops this far from the end.
const CONTEXT_BYTES = 4 << 20;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const Report = z.looseObject({
  type: z.literal("user"),
  isMeta: z.literal(true),
  isSidechain: z.boolean().optional(),
  timestamp: z.string(),
  message: z.looseObject({ content: z.string() }),
});

const percentOf = (text: string) => Number(/^([\d.]+)\s*%$/.exec(text.trim())?.[1] ?? Number.NaN);

// The report's figures, or null when any part of it is not as measured: a breakdown is shown
// whole or not at all. Tools and skills not loaded ("(deferred)") take no context, and Claude's
// own screen leaves them out too.
export function contextUsageOf(markdown: string, at: string): ContextUsage | null {
  if (!markdown.startsWith(HEADING)) return null;
  const tokens = /^\*\*Tokens:\*\*\s*(\S+)\s*\/\s*(\S+)\s*\(([\d.]+)%\)/m.exec(markdown);
  const table = /^### Estimated usage by category\n+((?:\|.*\n?)+)/m.exec(markdown)?.[1];
  if (!tokens || !table) return null;
  const rows = table
    .trim()
    .split("\n")
    // The header and the rule under it.
    .slice(2)
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .map(([, name, figure, percent]) => ({
      name: name ?? "",
      tokens: figure ?? "",
      percent: percentOf(percent ?? ""),
    }))
    .filter((row) => !row.name.endsWith("(deferred)"));
  const parsed = ContextUsage.safeParse({
    at,
    model: /^\*\*Model:\*\*\s*(\S+)/m.exec(markdown)?.[1],
    used: tokens[1],
    total: tokens[2],
    percent: Number(tokens[3]),
    rows,
  });
  return parsed.success ? parsed.data : null;
}

export function contextLine(line: string): ContextUsage | null {
  if (!line.includes(HEADING)) return null;
  const r = Report.safeParse(jsonOrNull(line));
  if (!r.success || r.data.isSidechain) return null;
  return contextUsageOf(r.data.message.content, r.data.timestamp);
}

const CACHE_SIZE = 64;
const read = new Map<string, { stamp: string; usage: ContextUsage | null }>();
// Nothing for another harness, a session without a transcript, or one that ran no `/context`
// lately. Read again only when the transcript changed.
export async function terminalContext(home: string, t: TerminalInfo): Promise<ContextUsage | null> {
  const id = t.agent?.sessionId;
  if (t.harness !== "claude" || !id || !SESSION_ID.test(id)) return null;
  const path = await claudeTranscript(home, id);
  const s = path ? await stat(path).catch(() => null) : null;
  if (!path || !s) return null;
  const stamp = `${s.size}:${s.mtimeMs}`;
  const hit = read.get(path);
  if (hit?.stamp === stamp) return hit.usage;
  let usage: ContextUsage | null = null;
  await scanBackwards(
    path,
    (text) => {
      // The newest report decides, readable or not: an older one is never shown in its place.
      if (!text.includes(HEADING) || !text.includes('"isMeta":true')) return false;
      usage = contextLine(text);
      return true;
    },
    CONTEXT_BYTES,
  );
  read.delete(path);
  read.set(path, { stamp, usage });
  if (read.size > CACHE_SIZE) read.delete(read.keys().next().value as string);
  return usage;
}
