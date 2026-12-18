import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { AlwaysOnSampler, type ReadableSpan, TracerProvider } from "@opentelemetry/sdk-trace";
import { openDb } from "../../db.ts";
import { compactionReading, pains as contextPains } from "../observe/context.ts";
import { MEASURED_ONCE, spanRows, pains as waitPains, waitReadings } from "../observe/waits.ts";
import { BACKFILL_FILE, UsageIngest, upsertSpans, WRITE_ROWS } from "./ingest.ts";
import type { Span } from "./spans.ts";

// agent_spans end to end: the ingest writes them, the backfill rereads old files, the measures
// read them back.

const cli = {
  isSidechain: false,
  entrypoint: "cli",
  cwd: "/w/app",
  gitBranch: "main",
  sessionId: "s-1",
};
const line = (o: object) => JSON.stringify({ ...cli, ...o });
const T = "2026-12-01T10:";
const transcript = [
  line({
    type: "user",
    uuid: "p1",
    timestamp: `${T}00:00.000Z`,
    message: { role: "user", content: "go" },
  }),
  line({
    type: "assistant",
    uuid: "a1",
    timestamp: `${T}01:00.000Z`,
    message: {
      id: "m1",
      model: "claude-opus-5-5",
      usage: { input_tokens: 1, output_tokens: 1 },
      content: [
        { type: "tool_use", id: "toolu_q", name: "AskUserQuestion", input: { questions: [] } },
      ],
    },
  }),
  line({
    type: "user",
    uuid: "r1",
    timestamp: `${T}05:00.000Z`,
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_q",
          content: "Your questions have been answered",
        },
      ],
    },
  }),
  line({
    type: "system",
    subtype: "turn_duration",
    durationMs: 360_000,
    uuid: "d1",
    timestamp: `${T}06:00.000Z`,
  }),
  line({
    type: "system",
    subtype: "compact_boundary",
    uuid: "c1",
    timestamp: `${T}30:00.000Z`,
    compactMetadata: {
      trigger: "auto",
      preTokens: 268_000,
      postTokens: 41_000,
      durationMs: 60_000,
    },
  }),
  line({
    type: "system",
    subtype: "informational",
    uuid: "n1",
    timestamp: `${T}30:00.400Z`,
    content: "Compacted while idle, before the prompt cache expired",
  }),
].join("\n");

type Row = {
  kind: string;
  started_at: string;
  ended_at: string | null;
  outcome: string;
  starter: string;
};
const spansIn = (db: ReturnType<typeof openDb>) =>
  db
    .query<Row, []>(
      "SELECT kind, started_at, ended_at, outcome, starter FROM agent_spans ORDER BY started_at",
    )
    .all();

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "aos-spans-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const writeTranscript = () => {
  const dir = join(home, ".claude", "projects", "-w-app");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "s-1.jsonl");
  writeFileSync(file, `${transcript}\n`);
  return file;
};

const expected = [
  {
    kind: "turn",
    started_at: `${T}00:00.000Z`,
    ended_at: `${T}06:00.000Z`,
    outcome: "done",
    starter: "user",
  },
  {
    kind: "wait_question",
    started_at: `${T}01:00.000Z`,
    ended_at: `${T}05:00.000Z`,
    outcome: "answered",
    starter: "",
  },
  {
    kind: "compaction",
    started_at: `${T}29:00.000Z`,
    ended_at: `${T}30:00.000Z`,
    outcome: "idle",
    starter: "",
  },
];

describe("agent_spans", () => {
  test("the ingest writes turns, waits and compactions with their place, and the measures read them", async () => {
    writeTranscript();
    const db = openDb(":memory:");
    await new UsageIngest({ db, home, grokUsage: null }).run();
    expect(spansIn(db)).toEqual(expected);
    expect(db.query("SELECT count(*) AS n FROM agent_spans WHERE place_id IS NULL").get()).toEqual({
      n: 0,
    });

    const dbs = { app: db, telemetry: null, projectOf: () => "app", placeProject: new Map() };
    const until = Date.parse("2026-12-02T00:00:00Z");
    const w = { since: until - 7 * 86_400_000, until, now: until };
    const rows = spanRows(dbs, w.since - 86_400_000, until, [
      "turn",
      "wait_question",
      "compaction",
    ]);
    expect(waitReadings(rows, w)[0]).toMatchObject({
      value: 0.1,
      byProject: [{ project: "app", value: 0.1 }],
    });
    expect(compactionReading(rows, w)).toMatchObject({
      value: 0,
      coverage: expect.stringContaining("1 while idle"),
    });
    // A cut before the answer sees the question still open.
    const early = Date.parse(`${T}03:00.000Z`);
    expect(spanRows(dbs, early - 3_600_000, early, ["wait_question"])[0]?.endedAt).toBeNull();
  });

  test("a span written again keeps its first start and its end", () => {
    const db = openDb(":memory:");
    const span = (o: Partial<Span>): Span => ({
      harness: "claude",
      id: "ask:run-1",
      sessionId: "s-1",
      cwd: "",
      branch: "",
      agentId: "",
      terminalId: "t1",
      kind: "wait_permit",
      startedAt: "2026-12-01T10:00:00.000Z",
      endedAt: null,
      outcome: "open",
      starter: "",
      n1: null,
      n2: null,
      ...o,
    });
    upsertSpans(db, [span({})]);
    // A retry after a restart opens it again later, with no terminal known yet.
    upsertSpans(db, [span({ startedAt: "2026-12-01T10:20:00.000Z", terminalId: "" })]);
    upsertSpans(db, [
      span({
        startedAt: "2026-12-01T10:20:00.000Z",
        endedAt: "2026-12-01T10:30:00.000Z",
        outcome: "answered",
      }),
    ]);
    // A late open write never reopens it.
    upsertSpans(db, [span({ startedAt: "2026-12-01T10:25:00.000Z" })]);
    expect(
      db.query("SELECT started_at, ended_at, outcome, terminal_id FROM agent_spans").all(),
    ).toEqual([
      {
        started_at: "2026-12-01T10:00:00.000Z",
        ended_at: "2026-12-01T10:30:00.000Z",
        outcome: "answered",
        terminal_id: "t1",
      },
    ]);
  });

  test("files read before the table existed are reread for spans alone, and the cursor ends at 0", async () => {
    const file = writeTranscript();
    const data = join(home, "data");
    mkdirSync(data);
    const db = openDb(join(data, "agentic-os.db"));
    // What an older ingest left: the whole file read, nothing of it in agent_spans.
    const s = statSync(file);
    db.query(
      `INSERT INTO agent_sources (path, harness, session_id, read_bytes, size, mtime, state)
       VALUES (?, 'claude', 's-1', ?, ?, ?, '{"cwd":"","branch":""}')`,
    ).run(file, s.size, s.size, s.mtimeMs);
    const ingest = new UsageIngest({ db, home, grokUsage: null });
    const run = await ingest.run();
    expect(spansIn(db)).toEqual(expected);
    expect(run.backfillLeft).toBe(0);
    expect(JSON.parse(readFileSync(join(data, BACKFILL_FILE), "utf8"))).toMatchObject({
      left: 0,
      files: [],
    });
    // Done: a later run reads nothing again.
    expect((await ingest.run()).backfillLeft).toBeUndefined();
    expect(db.query("SELECT count(*) AS n FROM agent_usage").get()).toEqual({ n: 0 });
    db.close();
  });

  test("a run traces each phase under usage.ingest, so a slow run names the one that held it", async () => {
    const ended: ReadableSpan[] = [];
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    trace.setGlobalTracerProvider(
      new TracerProvider({
        sampler: new AlwaysOnSampler(),
        spanProcessors: [
          {
            onStart: () => {},
            onEnd: (s) => void ended.push(s),
            forceFlush: async () => {},
            shutdown: async () => {},
          },
        ],
      }),
    );
    try {
      writeTranscript();
      await new UsageIngest({ db: openDb(":memory:"), home, grokUsage: null }).run();
      const root = ended.find((s) => s.name === "usage.ingest");
      const phases = ended.filter(
        (s) => s.parentSpanContext?.spanId === root?.spanContext().spanId,
      );
      // No backfill phase: an in-memory database keeps no cursor.
      expect(phases.map((s) => s.name)).toEqual([
        "usage.list",
        "usage.cursor",
        "usage.read",
        "usage.originators",
        "usage.prune",
      ]);
    } finally {
      trace.disable();
      context.disable();
    }
  });

  test("weeks before the backfill ends, or before the first stored permission, are not comparable", async () => {
    const db = openDb(":memory:");
    const until = Date.parse("2026-12-05T15:00:00Z");
    const w = { since: until - 7 * 86_400_000, until, now: until };
    const read = async (backfill: Record<string, unknown> | null) => {
      const dbs = {
        app: db,
        telemetry: null,
        projectOf: () => "app",
        placeProject: new Map(),
        backfill,
      };
      const all = [...(await waitPains(dbs, w)), ...(await contextPains(dbs, w))];
      return Object.fromEntries(all.map((r) => [r.id, r.notComparable]));
    };
    expect(await read(null)).toEqual({
      A2a: expect.stringContaining("not started"),
      A2b: expect.stringContaining("not started"),
      A2c: "no permission stored yet",
      A3a: expect.stringContaining("not started"),
      A3b: undefined,
    });
    const started = "2026-12-05T10:00:00.000Z";
    expect((await read({ startedAt: started, left: 3 * 1048576 })).A2a).toContain("3 MiB left");
    expect((await read({ left: 0 })).A2a).toContain("unreadable");
    const permitAt = (at: string): Span => ({
      harness: "claude",
      id: `ask:${at}`,
      sessionId: "s",
      cwd: "",
      branch: "",
      agentId: "",
      terminalId: "",
      kind: "wait_permit",
      startedAt: at,
      endedAt: at,
      outcome: "answered",
      starter: "",
      n1: null,
      n2: null,
    });
    upsertSpans(db, [permitAt("2026-12-04T10:00:00.000Z")]);
    expect(await read({ startedAt: started, left: 0 })).toEqual({
      A2a: undefined,
      A2b: undefined,
      A2c: "permissions stored since 2026-12-04",
      A3a: undefined,
      A3b: undefined,
    });
    // A permit older than the window before: comparable. A window past the backfill's reach: not.
    upsertSpans(db, [permitAt("2026-11-20T10:00:00.000Z")]);
    expect((await read({ startedAt: started, left: 0 })).A2c).toBeUndefined();
    const old = { since: until - 30 * 86_400_000, until, now: until };
    const dbs = {
      app: db,
      telemetry: null,
      projectOf: () => "app",
      placeProject: new Map(),
      backfill: { startedAt: started, left: 0 },
    };
    expect((await waitPains(dbs, old))[0]?.notComparable).toContain(
      "older than the span backfill reaches",
    );
  });
  test("a transcript of more rows than one write batch lands whole, with its offset", async () => {
    const dir = join(home, ".claude", "projects", "-w-app");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "s-1.jsonl");
    const n = WRITE_ROWS * 2 + 7;
    const rows = Array.from({ length: n }, (_, i) =>
      line({
        type: "assistant",
        uuid: `a${i}`,
        timestamp: `${T}00:00.000Z`,
        message: {
          id: `m${i}`,
          model: "claude-opus-5-5",
          usage: { input_tokens: 1, output_tokens: 1 },
          content: [],
        },
      }),
    );
    writeFileSync(file, `${rows.join("\n")}\n`);
    const db = openDb(":memory:");
    // Count the commits that add usage rows: three batches, not one transaction.
    const rowsNow = () =>
      db.query<{ n: number }, []>("SELECT count(*) AS n FROM agent_usage").get()?.n;
    const transaction = db.transaction.bind(db);
    let commits = 0;
    db.transaction = ((fn: (...a: unknown[]) => unknown) => {
      const run = transaction(fn);
      return (...a: unknown[]) => {
        const before = rowsNow();
        const r = run(...a);
        if (rowsNow() !== before) commits++;
        return r;
      };
    }) as unknown as typeof db.transaction;
    await new UsageIngest({ db, home, grokUsage: null }).run();
    expect(commits).toBe(3);
    expect(db.query("SELECT count(*) AS n FROM agent_usage").get()).toEqual({ n });
    expect(db.query("SELECT read_bytes AS b FROM agent_sources").get()).toEqual({
      b: statSync(file).size,
    });
  });
  test("a measured-once figure serves cuts at or after its own, and none before it", async () => {
    const data = join(home, "data");
    mkdirSync(join(data, "evidence", "observability"), { recursive: true });
    const db = new Database(join(data, "agentic-os.db"));
    const at = "2026-12-05T15:00:00.000Z";
    const until = Date.parse(at);
    const w = (u: number) => ({ since: u - 7 * 86_400_000, until: u, now: u });
    const [empty] = waitReadings([], w(until));
    writeFileSync(
      join(data, MEASURED_ONCE),
      JSON.stringify([{ ...empty, value: 26.2, verdict: "bad", coverage: "Measured once" }]),
    );
    const dbs = {
      app: db,
      telemetry: null,
      projectOf: () => "app",
      placeProject: new Map(),
      backfill: null,
    };
    expect((await waitPains(dbs, w(until + 3_600_000)))[0]).toMatchObject({
      value: 26.2,
      notComparable: expect.stringContaining(`measured once at ${at}`),
    });
    const before = (await waitPains(dbs, w(until - 3_600_000)))[0];
    expect(before?.value).toBeNull();
    expect(before?.notComparable).toBeUndefined();
    expect(before?.coverage).toContain("agent_spans does not exist yet");
    db.close();
  });
});
