import type { Database } from "bun:sqlite";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { errorMessage } from "../../error-message.ts";
import { jsonOrNull } from "../../json.ts";
import { readJson, writeJson } from "../../json-file.ts";
import { keptSince, USAGE_KEEP_MS } from "../../retention.ts";
import { failed, traced } from "../../telemetry/span.ts";
import { ClaudeState, claudeLines } from "./claude.ts";
import { CodexState, codexLines, originatorOf } from "./codex.ts";
import { GrokUsage, grokLines, grokUsage } from "./grok.ts";
import { grokHookLines, hookRunLines } from "./hook-runs.ts";
import type { Parsed } from "./parsed.ts";
import { claudeSpanLines, type Span, SpanCtx } from "./spans.ts";

const OPEN_TURN_MS = 86_400_000;
// The span backfill rereads the files read before agent_spans existed, newest first, this many
// bytes per run, and only files written in the last BACKFILL_DAYS: the measures look five weeks
// back. Its cursor is a file beside the database (data/agent-spans-backfill.json).
const BACKFILL_BYTES = 128 << 20;
export const BACKFILL_DAYS = 40;
export const BACKFILL_FILE = "agent-spans-backfill.json";
const BackfillFile = z.object({
  path: z.string(),
  harness: z.enum(["claude", "codex"]),
  pos: z.number(),
  end: z.number(),
  ctx: SpanCtx.optional(),
  codex: CodexState.optional(),
});
export const Backfill = z.object({
  startedAt: z.string(),
  // Bytes still to reread; 0 when done.
  left: z.number(),
  files: z.array(BackfillFile),
});
export type Backfill = z.infer<typeof Backfill>;
const leftOf = (c: Backfill) => c.files.reduce((a, f) => a + f.end - f.pos, 0);

import {
  claudeSources,
  codexSources,
  grokSources,
  hookRunSources,
  type Source,
  withAgent,
} from "./sources.ts";

// Reads the transcripts each harness keeps into agent_usage and agent_events (ADR 0008):
// Claude's sessions and subagents, Codex's rollouts and Grok's `grok usage`, and the records
// of hook runs (hook-runs.ts). Every row carries
// the harness's own id, so a file read twice, or read again after it shrank, never counts a
// call twice. Only counters and names are kept, never the text of a conversation.

// Small enough that one slice never holds the server up for long.
const CHUNK = 2 << 20;
// Rows per write transaction (write()), and the pause between two of them: SQLite's busy handler
// retries on a 1, 2, 5, 10… ms schedule, so back-to-back commits would leave another writer
// waiting through all of them.
export const WRITE_ROWS = 500;
export const WRITE_GAP_MS = 5;
export const USAGE_EVERY_MS = 5 * 60_000;

type Reader = { state: unknown; read: (lines: string[]) => Parsed; sessionId: () => string };

function readerFor(source: Source, saved: unknown): Reader {
  if (source.reader === "runs")
    return { state: null, read: hookRunLines, sessionId: () => source.sessionId };
  if (source.reader === "grok-hooks")
    return {
      state: null,
      read: (lines) => grokHookLines(lines, source.cwd ?? ""),
      sessionId: () => source.sessionId,
    };
  if (source.harness === "codex") {
    const state = CodexState.catch({
      sessionId: "",
      cwd: "",
      branch: "",
      model: "",
      records: false,
    }).parse(saved);
    return { state, read: (lines) => codexLines(lines, state), sessionId: () => state.sessionId };
  }
  const state = ClaudeState.catch({ cwd: "", branch: "" }).parse(saved);
  const file = { sessionId: source.sessionId, agent: source.agent ?? "" };
  return {
    state,
    read: (lines) => claudeLines(lines, file, state),
    sessionId: () => source.sessionId,
  };
}

// A span written again keeps its first start (a wait reopened after a restart) and what an
// earlier write knew that this one does not: an end, a terminal, a starter, the counters.
// `place` gives agent_places' id; a span with no cwd has none.
export function upsertSpans(
  db: Database,
  spans: Span[],
  place: (cwd: string, branch: string) => number | null = () => null,
): void {
  const upsert = db.query(
    `INSERT INTO agent_spans (harness, id, kind, session_id, place_id, agent_id, terminal_id,
       started_at, ended_at, outcome, starter, n1, n2)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (harness, id, kind) DO UPDATE SET
       started_at = min(started_at, excluded.started_at),
       ended_at = coalesce(excluded.ended_at, ended_at),
       outcome = CASE WHEN excluded.ended_at IS NULL AND ended_at IS NOT NULL THEN outcome
                      ELSE excluded.outcome END,
       place_id = coalesce(excluded.place_id, place_id),
       terminal_id = CASE WHEN excluded.terminal_id = '' THEN terminal_id
                          ELSE excluded.terminal_id END,
       starter = CASE WHEN excluded.starter = '' THEN starter ELSE excluded.starter END,
       n1 = coalesce(excluded.n1, n1),
       n2 = coalesce(excluded.n2, n2)`,
  );
  for (const s of spans)
    upsert.run(
      s.harness,
      s.id,
      s.kind,
      s.sessionId,
      s.cwd ? place(s.cwd, s.branch) : null,
      s.agentId,
      s.terminalId,
      s.startedAt,
      s.endedAt,
      s.outcome,
      s.starter,
      s.n1,
      s.n2,
    );
}

// Ingest ------------------------------------------------------------------------------------

export type IngestDeps = {
  db: Database;
  home: string;
  // `grok usage <id>` as JSON (null: none recorded); null when Grok is not installed.
  grokUsage: ((sessionId: string) => Promise<unknown>) | null;
};

export type IngestRun = {
  startedAt: string;
  ms: number;
  files: number;
  read: number;
  bytes: number;
  errors: string[];
  // Bytes the span backfill still has to reread; absent without a cursor file.
  backfillLeft?: number;
};

type SourceRow = { read_bytes: number; size: number; mtime: number; state: string | null };

// What the routes and the timer need of an ingest: the one here, or the worker's (ingest-worker.ts).
export type Ingest = {
  run(): Promise<IngestRun>;
  readonly last: IngestRun | undefined;
  // The last run when it failed whole (a worker that could not start or open the database);
  // cleared by the next one that ends.
  readonly failed?: { at: string; message: string };
};

export class UsageIngest {
  private running: Promise<IngestRun> | undefined;
  private readonly places = new Map<string, number>();
  last: IngestRun | undefined;

  constructor(private readonly deps: IngestDeps) {}

  // One run at a time; a caller during one gets that run.
  run(): Promise<IngestRun> {
    // A span of its own: under the request that asked for it, or a trace of its own when timed.
    this.running ??= traced("usage.ingest", "usage", {}, async (span) => {
      const run = await this.ingest();
      span.setAttributes({
        "usage.files": run.files,
        "usage.read": run.read,
        "usage.bytes": run.bytes,
      });
      if (run.errors.length) failed(span, `${run.errors.length} unreadable: ${run.errors[0]}`);
      return run;
    }).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async ingest(): Promise<IngestRun> {
    const started = Date.now();
    const { home } = this.deps;
    const run: IngestRun = {
      startedAt: new Date(started).toISOString(),
      ms: 0,
      files: 0,
      read: 0,
      bytes: 0,
      errors: [],
    };
    // One child span per phase, so a slow run's trace names the phase that held it. Nested
    // under usage.ingest, they add no op timings of their own.
    const phase = <T>(name: string, fn: () => Promise<T>) =>
      traced(`usage.${name}`, "usage", {}, () => fn());
    const sources = await phase("list", async () => [
      ...(await claudeSources(home)),
      ...(await codexSources(home)),
      ...(await grokSources(home)),
      ...(await hookRunSources(home)),
    ]);
    run.files = sources.length;
    // Taken before this run reads on: the bytes past it get their spans from the readers.
    const backfill = await phase("cursor", async () => {
      try {
        return this.backfillCursor(started);
      } catch (err) {
        run.errors.push(`span backfill cursor: ${errorMessage(err)}`);
        return null;
      }
    });
    await phase("read", async () => {
      for (const source of sources) {
        try {
          const bytes = await this.readSource(source);
          if (bytes > 0) run.read++;
          run.bytes += bytes;
        } catch (err) {
          run.errors.push(`${source.path}: ${errorMessage(err)}`);
        }
        // Let requests through between files.
        await Bun.sleep(0);
      }
    });
    await phase("originators", () => this.originators(run));
    if (backfill)
      await phase("backfill", () => this.backfillSpans(backfill, sources, run)).catch((err) => {
        // Spans only: a failed backfill never holds the prune or the run.
        run.errors.push(`span backfill: ${errorMessage(err)}`);
      });
    await phase("prune", () => this.prune(sources));
    run.ms = Date.now() - started;
    this.last = run;
    return run;
  }

  // Rollouts read before the reader kept who started them get it from their first line, once.
  private async originators(run: IngestRun): Promise<void> {
    const { db } = this.deps;
    const rows = db
      .query<{ path: string; state: string }, []>(
        `SELECT path, state FROM agent_sources WHERE harness = 'codex' AND state IS NOT NULL
           AND json_extract(state, '$.originator') IS NULL`,
      )
      .all();
    const save = db.query("UPDATE agent_sources SET state = ? WHERE path = ?");
    for (const { path, state } of rows) {
      try {
        const originator = await originatorOf(path);
        save.run(JSON.stringify({ ...(jsonOrNull(state) as object), originator }), path);
      } catch (err) {
        run.errors.push(`${path}: ${errorMessage(err)}`);
      }
      await Bun.sleep(0);
    }
  }

  // Calls and events older than USAGE_KEEP_MS leave, and the places none of the rest cites. A
  // file's offset stays while the file exists, so it is never read again into the rows just
  // pruned; a gone file's offset goes.
  private async prune(sources: Source[]): Promise<void> {
    const { db } = this.deps;
    const listed = new Set(sources.map((s) => s.path));
    const gone: string[] = [];
    for (const { path } of db.query<{ path: string }, []>("SELECT path FROM agent_sources").all())
      if (!listed.has(path) && !(await stat(path).catch(() => null))) gone.push(path);
    const since = keptSince(Date.now(), USAGE_KEEP_MS);
    const forget = db.query("DELETE FROM agent_sources WHERE path = ?");
    db.transaction(() => {
      db.run("DELETE FROM agent_usage WHERE at < ?", [since]);
      db.run("DELETE FROM agent_events WHERE at < ?", [since]);
      db.run("DELETE FROM agent_cost_checks WHERE start_time < ?", [since]);
      db.run("DELETE FROM plan_samples WHERE at < ?", [since]);
      db.run("DELETE FROM agent_spans WHERE started_at < ?", [since]);
      db.run(
        `DELETE FROM agent_places WHERE id NOT IN (SELECT place_id FROM agent_usage)
           AND id NOT IN (SELECT place_id FROM agent_events)
           AND id NOT IN (SELECT place_id FROM agent_spans WHERE place_id IS NOT NULL)`,
      );
      for (const path of gone) forget.run(path);
      // A transcript quiet for a day keeps no open turn: its texts would wait in the state for a
      // line that may never come.
      db.run(
        `UPDATE agent_sources SET state = json_remove(state, '$.turn')
         WHERE harness = 'claude' AND mtime < ? AND json_extract(state, '$.turn') IS NOT NULL`,
        [Date.now() - OPEN_TURN_MS],
      );
    })();
    // A place written again gets a new id.
    this.places.clear();
  }

  // Reads what is new in one file; returns the bytes read.
  private async readSource(listed: Source): Promise<number> {
    const { db } = this.deps;
    const s = await stat(listed.path).catch(() => null);
    if (!s?.isFile()) return 0;
    const row = db
      .query<SourceRow, [string]>(
        "SELECT read_bytes, size, mtime, state FROM agent_sources WHERE path = ?",
      )
      .get(listed.path);
    if (row && row.size === s.size && row.mtime === s.mtimeMs) return 0;
    const source = await withAgent(listed);
    // A file that shrank was rewritten: read it again; the ids keep the rows unique.
    const begin = row && row.read_bytes <= s.size ? row.read_bytes : 0;
    const reader = readerFor(source, begin > 0 && row?.state ? jsonOrNull(row.state) : null);
    const save = (pos: number) =>
      this.saveSource({ ...source, sessionId: reader.sessionId() }, pos, s, reader.state);
    if (source.harness === "grok" && !source.reader) {
      const parsed = await this.readGrok(source, begin, s.size);
      await this.write("grok", parsed, () => save(s.size));
      return s.size - begin;
    }
    let pos = begin;
    let chunk = CHUNK;
    while (pos < s.size) {
      const buf = new Uint8Array(
        await Bun.file(source.path)
          .slice(pos, pos + chunk)
          .arrayBuffer(),
      );
      const end = buf.lastIndexOf(0x0a);
      if (end < 0) {
        // A line longer than the chunk, or a last line still being written.
        if (pos + buf.length >= s.size) break;
        chunk *= 2;
        continue;
      }
      chunk = CHUNK;
      const parsed = reader.read(new TextDecoder().decode(buf.subarray(0, end)).split("\n"));
      pos += end + 1;
      // The rows and how far they go are written together: a crash between them cannot lose
      // or repeat a line.
      await this.write(source.harness, parsed, () => save(pos));
      await Bun.sleep(0);
    }
    // Only complete lines count as read; size and mtime mark the file as seen.
    save(pos);
    return pos - begin;
  }

  private async readGrok(source: Source, from: number, size: number): Promise<Parsed> {
    const cwd = source.cwd ?? "";
    const text = await Bun.file(source.path).slice(from, size).text();
    const parsed = grokLines(text.split("\n"), { sessionId: source.sessionId, cwd });
    const raw = this.deps.grokUsage ? await this.deps.grokUsage(source.sessionId) : null;
    if (raw !== null) {
      const report = GrokUsage.safeParse(raw);
      if (!report.success) throw new Error("grok usage: unexpected shape");
      parsed.usage = grokUsage(report.data, { cwd, at: new Date().toISOString() });
    }
    return parsed;
  }

  private place(cwd: string, branch: string): number {
    const key = `${cwd}\0${branch}`;
    const known = this.places.get(key);
    if (known !== undefined) return known;
    const { db } = this.deps;
    db.query("INSERT OR IGNORE INTO agent_places (cwd, branch) VALUES (?, ?)").run(cwd, branch);
    const id =
      db
        .query<{ id: number }, [string, string]>(
          "SELECT id FROM agent_places WHERE cwd = ? AND branch = ?",
        )
        .get(cwd, branch)?.id ?? 0;
    this.places.set(key, id);
    return id;
  }

  private async write(harness: string, parsed: Parsed, after: () => void): Promise<void> {
    const { db } = this.deps;
    const usage = db.query(
      `INSERT OR REPLACE INTO agent_usage (harness, id, session_id, place_id, agent, skill, model,
         at, input, cache_read, cache_write, cache_write_1h, output, role, effort)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const event = db.query(
      `INSERT OR REPLACE INTO agent_events (harness, id, kind, session_id, place_id, agent, name,
         detail, ms, at, size)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const drop = db.query("DELETE FROM agent_usage WHERE harness = ? AND id = ?");
    const check = db.query(
      `INSERT OR REPLACE INTO agent_cost_checks (harness, session_id, start_time, total_usd, models)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const spans = parsed.spans ?? [];
    // In file order, committed WRITE_ROWS at a time so another writer (the main thread, while a
    // Worker ingests) never waits on one whole transcript. The read offset moves in the last
    // batch: a crash between batches rereads them, and every write here is idempotent. A reader
    // may see a chunk half written until its last batch; a failed run heals on the next one.
    const ops: (() => void)[] = [];
    for (const u of parsed.usage)
      ops.push(() =>
        usage.run(
          harness,
          u.id,
          u.sessionId,
          this.place(u.cwd, u.branch),
          u.agent,
          u.skill,
          u.model,
          u.at,
          u.input,
          u.cacheRead,
          u.cacheWrite,
          u.cacheWrite1h,
          u.output,
          u.role ?? "call",
          u.effort ?? "",
        ),
      );
    for (const e of parsed.events)
      ops.push(() =>
        event.run(
          e.harness ?? harness,
          e.id,
          e.kind,
          e.sessionId,
          this.place(e.cwd, e.branch),
          e.agent,
          e.name,
          e.detail,
          e.ms,
          e.at,
          e.size ?? null,
        ),
      );
    // After the usage rows: a running total read in the same chunk as the first record it gives
    // way to must not survive its drop.
    for (const id of parsed.drop) ops.push(() => drop.run(harness, id));
    // In file order: the last count read is the one kept.
    for (const c of parsed.checks)
      ops.push(() =>
        check.run(harness, c.sessionId, c.startTime, c.totalUsd, JSON.stringify(c.models)),
      );
    for (const span of spans) ops.push(() => this.writeSpans([span]));
    for (let i = 0; i < ops.length || i === 0; i += WRITE_ROWS) {
      const batch = ops.slice(i, i + WRITE_ROWS);
      const last = i + WRITE_ROWS >= ops.length;
      if (i > 0) await Bun.sleep(WRITE_GAP_MS);
      db.transaction(() => {
        for (const op of batch) op();
        if (last) after();
      })();
    }
  }

  writeSpans(spans: Span[]): void {
    upsertSpans(this.deps.db, spans, (cwd, branch) => this.place(cwd, branch));
  }

  // The cursor of the span backfill: read from its file, or started from what agent_sources has
  // read when the file does not exist yet. null for an in-memory database.
  private backfillCursor(now: number): Backfill | null {
    const path = this.backfillPath();
    if (!path) return null;
    let cursor: Backfill | null = null;
    try {
      cursor = readJson(path, Backfill);
    } catch {
      // A broken cursor starts again below; the upsert keeps a reread from counting twice.
    }
    if (cursor) return cursor.left > 0 ? cursor : null;
    const files = this.deps.db
      .query<{ path: string; harness: "claude" | "codex"; read_bytes: number }, [number]>(
        `SELECT path, harness, read_bytes FROM agent_sources
          WHERE harness IN ('claude', 'codex') AND read_bytes > 0 AND mtime > ?
          ORDER BY mtime DESC`,
      )
      .all(now - BACKFILL_DAYS * 86_400_000)
      .map((f) => ({ path: f.path, harness: f.harness, pos: 0, end: f.read_bytes }));
    const fresh = { startedAt: new Date(now).toISOString(), left: 0, files };
    fresh.left = leftOf(fresh);
    this.saveBackfill(path, fresh);
    return fresh;
  }

  private backfillPath(): string | null {
    const file = this.deps.db.filename;
    return file && file !== ":memory:" ? join(dirname(file), BACKFILL_FILE) : null;
  }

  private saveBackfill(path: string, cursor: Backfill): void {
    writeJson(path, cursor);
  }

  // Rereads up to BACKFILL_BYTES of the next pending part, newest file first, for spans alone. The rows and the
  // cursor move together per slice; a crash between them rereads one slice, and the upsert keeps
  // it from counting twice.
  private async backfillSpans(cursor: Backfill, sources: Source[], run: IngestRun): Promise<void> {
    const path = this.backfillPath();
    if (!path) return;
    const known = new Map(sources.map((s) => [s.path, s]));
    let budget = BACKFILL_BYTES;
    while (budget > 0 && cursor.files.length) {
      const f = cursor.files[0] as Backfill["files"][number];
      const listed = known.get(f.path);
      const source = listed ? await withAgent(listed) : undefined;
      const s = source ? await stat(f.path).catch(() => null) : null;
      // Gone or rewritten shorter: its rows came again through the reader.
      if (!source || !s || s.size < f.end) f.pos = f.end;
      let chunk = CHUNK;
      while (f.pos < f.end && budget > 0) {
        let buf: Uint8Array;
        try {
          buf = new Uint8Array(
            await Bun.file(f.path)
              .slice(f.pos, Math.min(f.end, f.pos + chunk))
              .arrayBuffer(),
          );
        } catch (err) {
          // An unreadable file is skipped, so the cursor never sticks on it.
          run.errors.push(`${f.path}: span backfill: ${errorMessage(err)}`);
          f.pos = f.end;
          break;
        }
        // `end` is where the reader stopped, always after a newline.
        const cut = f.pos + buf.length >= f.end ? buf.length : buf.lastIndexOf(0x0a) + 1;
        if (cut <= 0) {
          chunk *= 2;
          continue;
        }
        chunk = CHUNK;
        const lines = new TextDecoder().decode(buf.subarray(0, cut)).split("\n");
        const spans =
          f.harness === "codex"
            ? this.codexSpans(lines, f)
            : claudeSpanLines(
                lines,
                { sessionId: source?.sessionId ?? "", agent: source?.agent ?? "" },
                this.claudeCtx(f),
              );
        f.pos += cut;
        budget -= cut;
        cursor.left = leftOf(cursor);
        this.deps.db.transaction(() => this.writeSpans(spans))();
        this.saveBackfill(path, cursor);
        await Bun.sleep(0);
      }
      if (f.pos >= f.end) cursor.files.shift();
    }
    cursor.left = leftOf(cursor);
    this.saveBackfill(path, cursor);
    run.backfillLeft = cursor.left;
  }

  private claudeCtx(f: Backfill["files"][number]): SpanCtx {
    f.ctx = f.ctx ?? { cwd: "", branch: "", state: {} };
    return f.ctx;
  }

  private codexSpans(lines: string[], f: Backfill["files"][number]): Span[] {
    f.codex = f.codex ?? { sessionId: "", cwd: "", branch: "", model: "", records: false };
    const state = f.codex;
    return codexLines(lines, state).spans ?? [];
  }

  private saveSource(
    source: Source,
    readBytes: number,
    file: { size: number; mtimeMs: number },
    state: unknown,
  ): void {
    this.deps.db
      .query(
        `INSERT OR REPLACE INTO agent_sources (path, harness, session_id, read_bytes, size, mtime, state)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        source.path,
        source.harness,
        source.sessionId,
        readBytes,
        file.size,
        file.mtimeMs,
        JSON.stringify(state),
      );
  }
}
