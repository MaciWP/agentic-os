import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agyPlanUsage,
  agyUsageReader,
  backgroundReader,
  codexRpcUsage,
  codexUsageReader,
  readCodexRollouts,
  readPlanUsage,
  rpcOnce,
} from "./plan-usage.ts";

describe("subscription usage", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "aos-plan-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("the statusline's cache gives the session and weekly percent, dated by the file", async () => {
    const file = join(dir, "usage.json");
    writeFileSync(
      file,
      JSON.stringify({
        sessionUsage: 8,
        sessionResetAt: "2026-10-06T17:30:00.311500+00:00",
        weeklyUsage: 29,
        weeklyResetAt: "2026-10-09T18:00:00.311525+00:00",
        weeklySonnetUsage: 0,
        extraUsageEnabled: false,
      }),
    );
    const at = new Date("2026-10-06T14:00:00Z");
    utimesSync(file, at, at);
    expect(await readPlanUsage([file])).toEqual({
      windows: [
        { minutes: 300, percent: 8, resetAt: "2026-10-06T17:30:00.311500+00:00" },
        { minutes: 10_080, percent: 29, resetAt: "2026-10-09T18:00:00.311525+00:00" },
      ],
      updatedAt: "2026-10-06T14:00:00.000Z",
    });
  });

  test("the file written last wins, and a missing one is skipped", async () => {
    const write = (name: string, sessionUsage: number, at: string) => {
      const file = join(dir, name);
      writeFileSync(file, JSON.stringify({ sessionUsage, weeklyUsage: 1 }));
      utimesSync(file, new Date(at), new Date(at));
      return file;
    };
    const hud = write("hud.json", 40, "2026-10-11T10:00:00Z");
    const old = write("old.json", 8, "2026-10-11T09:00:00Z");
    const missing = join(dir, "nope.json");
    const usage = await readPlanUsage([missing, old, hud]);
    expect(usage).toMatchObject({
      updatedAt: "2026-10-11T10:00:00.000Z",
      windows: [{ percent: 40 }, { percent: 1 }],
    });
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{not json");
    expect(await readPlanUsage([missing, bad])).toEqual({ error: "bad_data" });
  });

  test("no file is no source, never zero percent", async () => {
    expect(await readPlanUsage([join(dir, "missing.json")])).toEqual({ error: "no_source" });
  });

  test("a file that is not the expected JSON is bad data", async () => {
    const broken = join(dir, "broken.json");
    writeFileSync(broken, "{not json");
    expect(await readPlanUsage([broken])).toEqual({ error: "bad_data" });
    const wrong = join(dir, "wrong.json");
    writeFileSync(wrong, JSON.stringify({ sessionUsage: "8" }));
    expect(await readPlanUsage([wrong])).toEqual({ error: "bad_data" });
    const empty = join(dir, "empty.json");
    writeFileSync(empty, JSON.stringify({ extraUsageEnabled: false }));
    expect(await readPlanUsage([empty])).toEqual({ error: "bad_data" });
  });
});

describe("Codex usage", () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "aos-codex-"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const limits = (percent: number, at: string, secondary: unknown = null) =>
    JSON.stringify({
      timestamp: at,
      type: "event_msg",
      payload: {
        type: "token_count",
        rate_limits: {
          limit_id: "codex",
          primary: { used_percent: percent, window_minutes: 10080, resets_at: 1791803021 },
          secondary,
          plan_type: "prolite",
        },
      },
    });
  const rollout = (day: string, name: string, lines: string[], mtime: string) => {
    const dir = join(root, ...day.split("/"));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `rollout-${name}.jsonl`);
    writeFileSync(file, `${lines.join("\n")}\n`);
    utimesSync(file, new Date(mtime), new Date(mtime));
  };

  test("no sessions folder is no source", async () => {
    expect(await readCodexRollouts(join(root, "missing"))).toEqual({ error: "no_source" });
  });

  test("the last reading of the rollout written last, even when it started days before", async () => {
    // Started on the 4th but written last: it holds the newest reading.
    rollout(
      "2026/10/04",
      "old-session",
      [
        limits(10, "2026-10-04T10:00:00.000Z"),
        '{"type":"event_msg","payload":{"type":"token_count","rate_limits":null}}',
        limits(13, "2026-10-06T15:31:00.628Z", {
          used_percent: 40,
          window_minutes: 300,
          resets_at: 1791300000,
        }),
        '{"type":"response_item","payload":{"type":"message"}}',
      ],
      "2026-10-06T15:31:00Z",
    );
    rollout(
      "2026/10/06",
      "new-session",
      [limits(99, "2026-10-06T09:00:00.000Z")],
      "2026-10-06T09:00:00Z",
    );
    expect(await readCodexRollouts(root)).toEqual({
      windows: [
        { minutes: 300, percent: 40, resetAt: new Date(1791300000 * 1000).toISOString() },
        { minutes: 10_080, percent: 13, resetAt: new Date(1791803021 * 1000).toISOString() },
      ],
      updatedAt: "2026-10-06T15:31:00.628Z",
    });
  });

  test("a reading in another shape is bad data, never a guess", async () => {
    rollout(
      "2026/10/06",
      "changed-shape",
      [
        '{"timestamp":"2026-10-06T16:00:00.000Z","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":"13"}}}}',
      ],
      "2026-10-06T16:00:00Z",
    );
    expect(await readCodexRollouts(root)).toEqual({ error: "bad_data" });
  });
});

describe("agy's quota", () => {
  let tmp: string;
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "aos-agy-"));
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const AT = new Date("2026-12-08T17:10:00.000Z");
  // `agy usage --json` from agy 1.5.26, trimmed to what is read.
  const out = (status = "SUCCESS") =>
    JSON.stringify({
      conversation_id: "",
      status,
      response: "",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Claude and GPT models",
              buckets: [
                { window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
              ],
            },
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  window: "weekly",
                  remaining_fraction: 0.75,
                  reset_time: "2026-12-15T17:09:43Z",
                },
                {
                  id: "gemini-5h",
                  window: "5h",
                  remaining_fraction: 1,
                  reset_time: "1970-01-01T00:00:00Z",
                },
              ],
            },
          ],
        },
      },
    });

  test("every group's windows as percent used, Gemini first; a window not started has no reset", () => {
    expect(agyPlanUsage(out(), AT)).toEqual({
      windows: [
        { minutes: 300, percent: 0, resetAt: null, group: "Gemini Models" },
        {
          minutes: 10_080,
          percent: 25,
          resetAt: "2026-12-15T17:09:43.000Z",
          group: "Gemini Models",
        },
        { minutes: 10_080, percent: 0, resetAt: null, group: "Claude and GPT models" },
      ],
      updatedAt: AT.toISOString(),
    });
  });

  // agy 1.5.x on 2026-12-14, descriptions trimmed: the Gemini week spent, so its 5 h is disabled
  // and has no reset; the other group's 5 h not started, with no reset at all. Both used to make
  // the whole answer bad data, hiding the spent week.
  test("a disabled window is off, and a window with no reset time is read", () => {
    const real = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  window: "weekly",
                  remaining_fraction: 0,
                  reset_time: "2026-12-15T17:10:06Z",
                },
                { id: "gemini-5h", window: "5h", disabled: true, remaining_fraction: 1 },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                {
                  id: "3p-weekly",
                  window: "weekly",
                  remaining_fraction: 0.9,
                  reset_time: "2026-12-15T19:57:27Z",
                },
                { id: "3p-5h", window: "5h", remaining_fraction: 1 },
              ],
            },
          ],
        },
      },
    });
    const usage = agyPlanUsage(real, AT);
    if (!("windows" in usage)) throw new Error("expected windows");
    expect(
      usage.windows.map((w) => [w.group, w.minutes, w.percent, w.resetAt, w.off ?? false]),
    ).toEqual([
      ["Gemini Models", 300, null, null, true],
      ["Gemini Models", 10_080, 100, "2026-12-15T17:10:06.000Z", false],
      ["Claude and GPT models", 300, 0, null, false],
      ["Claude and GPT models", 10_080, expect.closeTo(10, 5), "2026-12-15T19:57:27.000Z", false],
    ]);
  });

  test("a failed or unreadable answer is bad data, never an empty quota", () => {
    expect(agyPlanUsage(out("ERROR"), AT)).toEqual({ error: "bad_data" });
    expect(agyPlanUsage("not json", AT)).toEqual({ error: "bad_data" });
  });

  test("a poll never waits on a stale reading, and a failed call is a failure retried in a minute", async () => {
    const bin = join(tmp, "agy");
    writeFileSync(bin, "");
    const answers: ({ code: number; stdout: string } | null)[] = [null, { code: 0, stdout: out() }];
    let calls = 0;
    let release = () => {};
    const read = agyUsageReader(async () => {
      calls++;
      if (calls === 2) await new Promise<void>((r) => (release = r));
      return answers[calls - 1] ?? null;
    });
    // The first poll waits for the first answer.
    expect(await read(bin)).toEqual({ error: "failed" });
    // Within a minute it is served as it is, without another call.
    expect(await read(bin, Date.now() + 30_000)).toEqual({ error: "failed" });
    expect(calls).toBe(1);
    // Past it a refresh starts, and the poll still gets the last reading at once.
    expect(await read(bin, Date.now() + 61_000)).toEqual({ error: "failed" });
    expect(calls).toBe(2);
    // Polls during the refresh start no second call.
    await read(bin, Date.now() + 62_000);
    expect(calls).toBe(2);
    release();
    await Bun.sleep(0);
    expect(await read(bin)).toMatchObject({ windows: [{ minutes: 300 }, { percent: 25 }, {}] });
    // A missing binary is no source, never a failure.
    expect(await agyUsageReader(async () => null)(join(tmp, "missing"))).toEqual({
      error: "no_source",
    });
  });
});

describe("background reader", () => {
  test("a read that throws is tried again on the next poll, never left pending", async () => {
    let calls = 0;
    const read = backgroundReader(
      async () => {
        calls++;
        if (calls === 1) throw new Error("boom");
        return "ok";
      },
      60_000,
      1_000,
      () => false,
    );
    await expect(read()).rejects.toThrow("boom");
    expect(await read()).toBe("ok");
    expect(calls).toBe(2);
  });

  test("a slow first answer is not waited for: the poll gets the stand-in, the next one the answer", async () => {
    let release = (_: string) => {};
    let calls = 0;
    const read = backgroundReader(
      () => {
        calls++;
        return new Promise<string>((r) => (release = r));
      },
      60_000,
      1_000,
      () => false,
      { waitMs: 5, meanwhile: "reading" },
    );
    expect(await read()).toBe("reading");
    // Still coming: no second call, the stand-in again.
    expect(await read()).toBe("reading");
    expect(calls).toBe(1);
    release("ok");
    await Bun.sleep(0);
    expect(await read()).toBe("ok");
    expect(calls).toBe(1);
  });

  test("a first answer within the wait is served at once", async () => {
    const read = backgroundReader(
      async () => "ok",
      60_000,
      1_000,
      () => false,
      {
        waitMs: 1_000,
        meanwhile: "reading",
      },
    );
    expect(await read()).toBe("ok");
  });
});

describe("Codex usage without a session", () => {
  let tmp: string;
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "aos-codex-rpc-"));
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  // The app-server reading is dated when it is taken: the rollouts are dated against the real clock.
  const NOW = Date.now();
  // account/rateLimits/read from Codex 0.177.4, trimmed to what is read.
  const answer = {
    rateLimits: {
      primary: { usedPercent: 55, windowDurationMins: 300, resetsAt: 1797275737 },
      secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: 1797670124 },
      planType: "team",
    },
  };
  const rollout = (minutesAgo: number) => async () => ({
    windows: [{ minutes: 300, percent: 18, resetAt: null }],
    updatedAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
  });

  test("the app-server's answer is read with the plan's tier", () => {
    expect(codexRpcUsage(answer, new Date(NOW))).toEqual({
      windows: [
        { minutes: 300, percent: 55, resetAt: new Date(1797275737 * 1000).toISOString() },
        { minutes: 10_080, percent: 60, resetAt: new Date(1797670124 * 1000).toISOString() },
      ],
      updatedAt: new Date(NOW).toISOString(),
      plan: "team",
    });
    expect(codexRpcUsage({ rateLimits: {} }, new Date(NOW))).toEqual({ error: "bad_data" });
  });

  test("a fresh rollout is enough; a stale one asks the app-server, and the later reading wins", async () => {
    const bin = join(tmp, "codex");
    writeFileSync(bin, "");
    let asked = 0;
    const ask = async () => {
      asked++;
      return answer;
    };
    expect(await codexUsageReader(ask, rollout(2))(bin, NOW)).toMatchObject({
      windows: [{ percent: 18 }],
    });
    expect(asked).toBe(0);
    expect(await codexUsageReader(ask, rollout(30))(bin, NOW)).toMatchObject({
      windows: [{ percent: 55 }, { percent: 60 }],
    });
    expect(asked).toBe(1);
  });

  test("an app-server that fails leaves the rollout's reading; with neither, it says failed", async () => {
    const bin = join(tmp, "codex");
    writeFileSync(bin, "");
    const fail = async () => {
      throw new Error("signed out");
    };
    expect(await codexUsageReader(fail, rollout(30))(bin, NOW)).toMatchObject({
      windows: [{ percent: 18 }],
    });
    expect(await codexUsageReader(fail, async () => ({ error: "no_source" }))(bin, NOW)).toEqual({
      error: "failed",
    });
    expect(
      await codexUsageReader(fail, async () => ({ error: "no_source" }))(join(tmp, "none"), NOW),
    ).toEqual({ error: "no_source" });
  });
});

describe("one JSON-RPC exchange", () => {
  let tmp: string;
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "aos-rpc-"));
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  // A stdio server that answers each request by its method: echo, fail, quit or hang.
  const server = () => {
    const file = join(tmp, "server.ts");
    writeFileSync(
      file,
      `for await (const line of console) {
        const m = JSON.parse(line);
        if (m.method === "quit") process.exit(0);
        if (m.method === "hang") continue;
        const reply = m.method === "fail" ? { id: m.id, error: { message: "nope" } } : { id: m.id, result: m.params };
        console.log(JSON.stringify({ method: "noise" }));
        console.log(JSON.stringify(reply));
      }`,
    );
    return [process.execPath, file];
  };

  test("each call waits for its answer; the last one is returned", async () => {
    expect(
      await rpcOnce(
        server(),
        [
          { method: "a", params: 1 },
          { method: "b", params: { x: 2 } },
        ],
        5_000,
      ),
    ).toEqual({ x: 2 });
  });

  test("an error answer, an early exit and the deadline all throw", async () => {
    await expect(rpcOnce(server(), [{ method: "fail", params: null }], 5_000)).rejects.toThrow(
      "nope",
    );
    await expect(rpcOnce(server(), [{ method: "quit", params: null }], 5_000)).rejects.toThrow(
      "exited",
    );
    await expect(rpcOnce(server(), [{ method: "hang", params: null }], 300)).rejects.toThrow(
      "no answer",
    );
  });
});
