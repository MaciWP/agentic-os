import { describe, expect, test } from "bun:test";
import type { MachineStatus } from "../../../server/machines.ts";
import type { Connection } from "../../../shared/contracts.ts";
import {
  downCount,
  LOOP_BAD_MS,
  LOOP_WARN_MS,
  loopTone,
  loudChange,
  providerRows,
  spaceTone,
  totalsOf,
} from "./view.ts";

const connection = (over: Partial<Connection> = {}): Connection => ({
  provider: "github",
  status: "connected",
  account: "octocat",
  detail: null,
  ...over,
});

const machine = (over: Partial<MachineStatus> = {}): MachineStatus => ({
  id: "pc",
  label: "PC",
  origin: "https://pc.tail1234.ts.net",
  online: true,
  ms: 12,
  error: null,
  version: null,
  tailscale: null,
  waitingSignIn: false,
  ...over,
});

describe("loopTone", () => {
  test("is quiet under the warn line and louder at each line", () => {
    expect(loopTone(LOOP_WARN_MS - 1)).toBeUndefined();
    expect(loopTone(LOOP_WARN_MS)).toBe("warn");
    expect(loopTone(LOOP_BAD_MS - 1)).toBe("warn");
    expect(loopTone(LOOP_BAD_MS)).toBe("bad");
  });
});

describe("spaceTone", () => {
  const budget = 300;
  test("warns only when the file will settle over its budget", () => {
    expect(spaceTone({ bytes: 900, perDay: 5, steady: 301, budget })).toBe("warn");
    expect(spaceTone({ bytes: 900, perDay: 5, steady: 300, budget })).toBeUndefined();
    // Big today but settling lower: the CLI does not judge it, nor does the page.
    expect(spaceTone({ bytes: 900, perDay: 5, steady: 100, budget })).toBeUndefined();
    expect(spaceTone({ bytes: 900, perDay: null, steady: null, budget })).toBeUndefined();
  });
});

describe("totalsOf", () => {
  test("sums the steps and counts those with no server as down", () => {
    const totals = totalsOf([
      { at: 0, requests: 10, errors: 1, p95: 120 },
      { at: 1, requests: null, errors: null, p95: null },
      { at: 2, requests: 5, errors: 0, p95: 340 },
      { at: 3, requests: 0, errors: 0, p95: null },
    ]);
    expect(totals).toEqual({ requests: 15, errors: 1, peak: 340, down: 1 });
  });

  test("has no peak when no step had a request", () => {
    expect(totalsOf([])).toEqual({ requests: 0, errors: 0, peak: null, down: 0 });
    expect(totalsOf([{ at: 0, requests: null, errors: null, p95: null }]).peak).toBeNull();
  });
});

describe("providerRows", () => {
  test("names each connection with its state in words", () => {
    const rows = providerRows({
      connections: [
        connection({ provider: "atlassian", status: "error", detail: "401" }),
        connection({ provider: "github" }),
        connection({ provider: "google", status: "not_connected", account: null }),
      ],
    });
    expect(rows.map((r) => [r.name, r.state, r.word])).toEqual([
      ["Jira", "bad", "Error"],
      ["GitHub", "ok", "Connected"],
      ["Google", "idle", "Not connected"],
    ]);
    expect(rows[0]?.detail).toBe("401");
    expect(downCount(rows)).toBe(1);
  });

  test("marks a machine that does not answer as down, with its reason", () => {
    const rows = providerRows({
      machines: [
        machine(),
        machine({ id: "mac2", label: "Mac 2", online: false, ms: null, error: "timeout" }),
      ],
    });
    expect(rows.map((r) => [r.word, r.detail])).toEqual([
      ["Online", "12 ms"],
      ["Offline", "timeout"],
    ]);
    expect(downCount(rows)).toBe(1);
  });

  test("warns about a stale terminal host and leaves out a source it has not read", () => {
    expect(providerRows({})).toEqual([]);
    const [stale] = providerRows({ hostStale: true });
    expect(stale).toMatchObject({ id: "pty-host", state: "warn", word: "Old code" });
    const [current] = providerRows({ hostStale: false });
    expect(current).toMatchObject({ state: "ok", word: "Current" });
    // A warning is not a provider that is down.
    expect(downCount([stale as never])).toBe(0);
  });
});

describe("loud change", () => {
  test("only a rise past 200 % is told in amber", () => {
    expect(loudChange(100, 300)).toBe(false);
    expect(loudChange(100, 301)).toBe(true);
    expect(loudChange(60, 150)).toBe(false);
    expect(loudChange(0, 500)).toBe(false);
  });
});
