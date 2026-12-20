import { afterEach, describe, expect, test } from "bun:test";
import { shouldPlay } from "../../chime.ts";
import { isNextKey } from "../../keys.ts";
import type { JobSummary } from "../projects/env-jobs.ts";
import { waitCount } from "../terminals/panel.tsx";
import { ENV_ACTION_LABEL } from "../terminals/queries.ts";
import { terminal } from "../terminals/test-fixtures.ts";
import {
  alerts,
  crewAlert,
  crewChanges,
  dismiss,
  dismissTerminals,
  jobAlert,
  newlyFinished,
  raise,
  replace,
  restore,
  terminalAlert,
} from "./alerts.ts";
import { faviconSvg } from "./favicon.ts";
import { looked, pending, tuneFor, tuneOf } from "./signals.tsx";

const job = (over: Partial<JobSummary>): JobSummary => ({
  id: "j1",
  action: "start",
  env: "abc-732",
  state: "running",
  error: null,
  startedAt: "2026-10-07T09:00:00Z",
  endedAt: null,
  ...over,
});
const needsYou = { sessionId: "s", state: "needs_you" as const };

describe("alert texts", () => {
  test("an agent that asks, one that finished its turn, and a terminal that ended", () => {
    const permission = terminalAlert(
      terminal({ id: "a", agent: { ...needsYou, asks: "permission" } }),
    );
    expect(permission).toMatchObject({ kind: "asks", detail: "asks permission to continue" });
    // Through the hook, while the agent itself works on.
    const permit = { id: "w", tool: "Bash", lead: "", code: "ls", clipped: false, askId: "" };
    const sub = terminalAlert(
      terminal({
        id: "a",
        agent: { sessionId: "s", state: "working", permits: [{ ...permit, sub: "Explore" }] },
      }),
    );
    expect(sub).toMatchObject({ kind: "asks", detail: "has a subagent asking permission" });
    // Its own through the hook, before its state says it asks: not a subagent's.
    const own = terminalAlert(
      terminal({
        id: "a",
        agent: { sessionId: "s", state: "working", permits: [{ ...permit, sub: null }] },
      }),
    );
    expect(own).toMatchObject({ kind: "asks", detail: "asks permission to continue" });
    const asks = terminalAlert(terminal({ id: "a", agent: { ...needsYou, asks: "question" } }));
    expect(asks).toMatchObject({
      key: "terminal:a",
      kind: "asks",
      tone: "warn",
      title: "Claude · work/repo",
      detail: "is asking you something",
      tile: "a",
      terminal: "a",
    });
    expect(terminalAlert(terminal({ agent: needsYou }))).toMatchObject({
      kind: "turn",
      detail: "finished its turn",
    });
    const shell = { harness: "shell" as const, name: "api" };
    expect(terminalAlert(terminal({ ...shell, state: "exited", exitCode: 0 }))).toMatchObject({
      kind: "ended",
      tone: "warn",
      title: "api · work/repo",
      detail: "finished",
    });
    // 129 is Agentic OS's own close (128 + SIGHUP), not a failure.
    expect(terminalAlert(terminal({ ...shell, state: "exited", exitCode: 129 }))).toMatchObject({
      tone: "warn",
      detail: "finished",
    });
    expect(terminalAlert(terminal({ ...shell, state: "exited", exitCode: 2 }))).toMatchObject({
      tone: "bad",
      detail: "finished with code 2",
    });
    expect(terminalAlert(terminal({ ...shell, state: "lost" }))).toMatchObject({
      tone: "bad",
      detail: "was lost",
    });
    expect(terminalAlert(terminal({ ...shell, state: "failed", error: "no zsh" }))).toMatchObject({
      tone: "bad",
      detail: "failed: no zsh",
    });
  });

  test("an env command says what it did, and why it failed", () => {
    expect(jobAlert(job({ state: "ok" }))).toMatchObject({
      key: "job:j1",
      kind: "job_ok",
      tone: "ok",
      title: `${ENV_ACTION_LABEL.start} abc-732`,
      detail: "done",
      tile: "job:abc-732",
    });
    expect(jobAlert(job({ state: "failed", error: "port 8000 in use" }))).toMatchObject({
      kind: "job_failed",
      tone: "bad",
      detail: "failed: port 8000 in use",
    });
    expect(jobAlert(job({ action: "doctor", env: null, state: "ok" }))).toMatchObject({
      title: ENV_ACTION_LABEL.doctor,
      tile: null,
    });
  });

  test("a job counts when it finishes; the first read, or one already finished, does not", () => {
    const now = [job({ id: "a", state: "ok" }), job({ id: "b", state: "running" })];
    expect(newlyFinished(null, now)).toEqual([]);
    const before = new Map([
      ["a", "running" as const],
      ["b", "running" as const],
    ]);
    expect(newlyFinished(before, now).map((j) => j.id)).toEqual(["a"]);
    expect(newlyFinished(new Map([["a", "ok" as const]]), now)).toEqual([]);
    // Started and ended between two reads.
    expect(newlyFinished(new Map(), [job({ id: "c", state: "failed" })]).map((j) => j.id)).toEqual([
      "c",
    ]);
  });
});

describe("alert store", () => {
  afterEach(() => {
    for (const a of alerts.get()) dismiss(a.key);
  });

  test("newest first; a newer alert of the same terminal replaces it; looking at it drops it", () => {
    let calls = 0;
    const stop = alerts.subscribe(() => calls++);
    const turn = terminalAlert(terminal({ id: "a", agent: needsYou }));
    const failed = jobAlert(job({ state: "failed" }));
    raise([turn]);
    raise([failed]);
    raise([]);
    expect(alerts.get().map((a) => a.key)).toEqual(["job:j1", "terminal:a"]);
    const asks = terminalAlert(terminal({ id: "a", agent: { ...needsYou, asks: "question" } }));
    raise([asks]);
    expect(alerts.get()).toEqual([asks, failed]);
    dismissTerminals((id) => id !== "a");
    expect(alerts.get()).toEqual([failed]);
    dismiss("job:j1");
    dismiss("job:j1");
    expect(alerts.get()).toEqual([]);
    // Every change told the listeners once; an empty raise and a second dismiss did not.
    expect(calls).toBe(5);
    stop();
  });
  test("an alert brought back after a reload shows but stays quiet; a newer one sounds", () => {
    const turn = terminalAlert(terminal({ id: "a", agent: needsYou }));
    restore([turn]);
    expect(alerts.get()).toEqual([{ ...turn, quiet: true }]);
    const asks = terminalAlert(terminal({ id: "a", agent: { ...needsYou, asks: "question" } }));
    raise([asks]);
    expect(alerts.get()).toEqual([asks]);
    expect(asks.quiet).toBeUndefined();
  });
});

describe("crew alerts", () => {
  afterEach(() => {
    for (const a of alerts.get()) dismiss(a.key);
  });
  const crew = (id: string, waiting: number) => ({ id, name: `Crew ${id}`, waiting });
  const keys = (l: { id: string }[]) => l.map((c) => c.id);

  test("the first read is quiet; only more waiting chimes; none left dismisses", () => {
    const first = crewChanges(null, [crew("a", 2), crew("b", 0)]);
    expect([keys(first.loud), keys(first.quiet), first.gone]).toEqual([[], ["a"], ["crew:b"]]);
    const seen = new Map([
      ["a", 2],
      ["b", 0],
    ]);
    // The same count read twice: nothing to chime.
    const same = crewChanges(seen, [crew("a", 2), crew("b", 0)]);
    expect([keys(same.loud), keys(same.quiet)]).toEqual([[], []]);
    const more = crewChanges(seen, [crew("a", 3), crew("b", 1)]);
    expect(keys(more.loud)).toEqual(["a", "b"]);
    const fewer = crewChanges(new Map([["a", 3]]), [crew("a", 1)]);
    expect([keys(fewer.loud), keys(fewer.quiet)]).toEqual([[], ["a"]]);
    // A stopped crew leaves the list: its alert goes.
    expect(crewChanges(new Map([["a", 1]]), []).gone).toEqual(["crew:a"]);
  });

  test("a crew's alert opens its room, ranks as asking and stays when looked at", () => {
    const a = crewAlert(crew("a", 2));
    expect(a).toMatchObject({ tile: "room:a", detail: "2 decisions wait for you", tone: "warn" });
    expect(tuneFor(a)).toBe("asks");
    raise([a]);
    looked(a);
    expect(alerts.get()).toEqual([a]);
  });
  test("a count that drops is updated where it stands, behind newer alerts", () => {
    raise([crewAlert(crew("a", 3))]);
    raise([crewAlert(crew("b", 1))]);
    replace([crewAlert(crew("a", 1))]);
    expect(alerts.get().map((x) => [x.key, x.detail, x.quiet ?? false])).toEqual([
      ["crew:b", "1 decision waits for you", false],
      ["crew:a", "1 decision waits for you", true],
    ]);
  });
});

describe("signals", () => {
  const turn = terminalAlert(terminal({ id: "a", agent: needsYou }));
  const asks = terminalAlert(terminal({ id: "b", agent: { ...needsYou, asks: "question" } }));
  const ended = terminalAlert(terminal({ id: "c", state: "exited", exitCode: 0 }));
  const broke = terminalAlert(terminal({ id: "d", state: "exited", exitCode: 2 }));
  const fail = jobAlert(job({ state: "failed", error: "boom" }));
  const ok = jobAlert(job({ id: "j2", state: "ok" }));

  test("each kind has its tune: asking, failing, done with a turn or an exit, a job done", () => {
    expect([asks, fail, broke, turn, ended, ok].map(tuneFor)).toEqual([
      "asks",
      "failed",
      "failed",
      "turn",
      "turn",
      "done",
    ]);
  });

  test("a burst sounds as its most pressing kind", () => {
    expect(tuneOf([ok, turn, fail, asks])).toBe("failed");
    expect(tuneOf([ok, turn, asks])).toBe("asks");
    expect(tuneOf([ok, turn])).toBe("turn");
    expect(tuneOf([ok])).toBe("done");
  });

  test("a finished job is not pending", () => {
    expect(pending([ok, turn, asks, ended, fail])).toBe(4);
  });

  test("within a burst only a more pressing tune sounds again", () => {
    const last = { at: 1000, tune: "turn" as const };
    expect(shouldPlay(2000, "turn", last)).toBe(false);
    expect(shouldPlay(2000, "done", last)).toBe(false);
    expect(shouldPlay(2000, "asks", last)).toBe(true);
    expect(shouldPlay(2000, "failed", last)).toBe(true);
    expect(shouldPlay(4000, "done", last)).toBe(true);
  });

  test("⌘⇧. on a Mac and Ctrl+Shift+. elsewhere, by the key's place", () => {
    const key = { code: "Period", shiftKey: true, altKey: false, metaKey: false, ctrlKey: false };
    expect(isNextKey({ ...key, metaKey: true }, true)).toBe(true);
    expect(isNextKey({ ...key, ctrlKey: true }, true)).toBe(false);
    expect(isNextKey({ ...key, ctrlKey: true }, false)).toBe(true);
    expect(isNextKey({ ...key, metaKey: true, shiftKey: false }, true)).toBe(false);
    expect(isNextKey({ ...key, metaKey: true, code: "Comma" }, true)).toBe(false);
  });

  test("a Deck counts what waits by kind", () => {
    const list = [
      terminal({ id: "a", agent: needsYou }),
      terminal({ id: "b", agent: { ...needsYou, asks: "question" } }),
      terminal({ id: "c", state: "failed" }),
      terminal({ id: "e", agent: needsYou }),
    ];
    const count = waitCount(list, new Set(["a", "b", "c"]));
    expect(count).toEqual({ asks: 1, failed: 1, turn: 1 });
  });
});

test("the tab icon carries the count, capped at 9+", () => {
  expect(faviconSvg(0)).not.toContain("#f2a93b");
  expect(faviconSvg(2)).toContain("#f2a93b");
  expect(faviconSvg(2)).toContain(">2</text>");
  expect(faviconSvg(12)).toContain(">9+</text>");
});
