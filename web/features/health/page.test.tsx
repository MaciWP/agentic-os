import { describe, expect, test } from "bun:test";
import type { TelemetryHealthOn } from "../../../shared/telemetry-health.ts";
import { clockTime } from "../../format.ts";
import { failQuery, renderWith } from "../../test-render.tsx";
import { HealthPage } from "./page.tsx";

const KEY = ["telemetry", "health", "24h"];
const NOW = Date.now();
const HOUR = 3_600_000;

const health = (over: Partial<TelemetryHealthOn> = {}): TelemetryHealthOn => ({
  on: true,
  since: "24h",
  from: NOW - 24 * HOUR,
  base: { from: NOW - 8 * 24 * HOUR, to: NOW - 24 * HOUR, days: 7, wanted: 7, enough: true },
  newErrors: [],
  errorBase: 7,
  regressions: [],
  heaviest: [],
  blind: [],
  loop: { p99: 20, worst: 80 },
  space: { bytes: 40 * 1024 * 1024, perDay: null, steady: null, budget: 300 * 1024 * 1024 },
  slowest: [],
  series: [
    { at: NOW - 25 * HOUR, requests: 10, errors: 0, p95: 90 },
    { at: NOW - 24.5 * HOUR, requests: 20, errors: 2, p95: 150 },
  ],
  stepMin: 30,
  ...over,
});

const connections = (status: "connected" | "error" = "connected") => ({
  connections: [{ provider: "github", status, account: "octocat", detail: null }],
});

const page = (data: [unknown[], unknown][] = [], setup?: Parameters<typeof renderWith>[2]) =>
  renderWith(<HealthPage />, data, setup);

// The figure a stat shows, the first value after its label, and whether it is marked bad.
const stat = (html: string, label: string) => {
  const m = html.slice(html.indexOf(`>${label}<`)).match(/tabular-nums([^"]*)">([^<]*)</);
  return { value: m?.[2], bad: m?.[1]?.includes("text-bad") ?? false };
};

describe("HealthPage", () => {
  test("shows a skeleton while the first answer is on its way", async () => {
    const html = await page();
    expect(html).toContain('aria-label="Loading"');
    // The providers do not wait for the telemetry.
    expect(html).toContain('id="health-providers"');
  });

  test("shows the error and its retry when the first read fails", async () => {
    const html = await page([], failQuery(KEY, undefined, "telemetry down"));
    expect(html).toContain("telemetry down");
    expect(html).toContain(">Retry</button>");
    expect(html).not.toContain('aria-label="Loading"');
  });

  test("keeps the last figures and says so when a refetch fails", async () => {
    const html = await page([[KEY, health()]], failQuery(KEY, health(), "refetch failed"));
    expect(html).toContain("refetch failed");
    expect(stat(html, "New errors").value).toBe("0");
  });

  test("says telemetry is off, and why, instead of drawing empty charts", async () => {
    const html = await page([[KEY, { on: false }]]);
    expect(html).toContain("TELEMETRY=off");
    expect(html).not.toContain('id="health-traffic"');
  });

  test("lists a new error group with the command that opens its trace", async () => {
    const html = await page([
      [
        KEY,
        health({
          newErrors: [
            {
              name: "GET /api/prs",
              cause: "GitHub 502",
              error: "bad gateway",
              count: 3,
              last: NOW - 120_000,
              trace: "abcdef0123456789",
            },
          ],
        }),
      ],
    ]);
    expect(html).toContain("GET /api/prs");
    expect(html).toContain("GitHub 502");
    expect(html).toContain("Copy the command for trace abcdef0123456789");
    expect(stat(html, "New errors")).toEqual({ value: "1", bad: true });
  });

  test("says no new errors when there are none", async () => {
    expect(await page([[KEY, health()]])).toContain("No new errors in this window.");
  });

  test("counts the hours before the window while it holds under a day", async () => {
    const html = await page([[KEY, health({ errorBase: 0.25 })]]);
    expect(html).toContain("not seen in the 6 hours before");
  });

  test("judges no slowdown while the baseline is under a day, even with candidates", async () => {
    const short = health({
      base: { from: NOW - HOUR, to: NOW - HOUR / 2, days: 0.02, wanted: 7, enough: false },
      regressions: [
        { metric: "route", key: "GET /api/board", now: 400, base: 200, nNow: 50, nBase: 400 },
      ],
    });
    const html = await page([[KEY, short]]);
    expect(stat(html, "Slower than before").value).toBe("Not judged");
    expect(html).not.toContain("GET /api/board");
  });

  test("lists the calls that got slower with their change", async () => {
    const html = await page([
      [
        KEY,
        health({
          regressions: [
            { metric: "route", key: "GET /api/board", now: 400, base: 200, nNow: 50, nBase: 400 },
          ],
        }),
      ],
    ]);
    expect(html).toContain("GET /api/board");
    expect(html).toContain("▲ 100 %");
    expect(stat(html, "Slower than before").value).toBe("1");
  });

  test("lists where the time goes, a week's total in hours", async () => {
    const html = await page([
      [
        KEY,
        health({
          heaviest: [{ metric: "route", key: "GET /api/prs", total: 5_400_000, n: 1200 }],
        }),
      ],
    ]);
    expect(html).toContain("GET /api/prs");
    expect(html).toContain("1 h 30 min");
  });

  test("writes the times a chart spans under it, with the day when both ends share the clock", async () => {
    const day = health({
      series: [
        { at: NOW - 24 * HOUR, requests: 10, errors: 0, p95: 90 },
        { at: NOW - 0.5 * HOUR, requests: 20, errors: 2, p95: 150 },
      ],
    });
    const html = await page([[KEY, day]]);
    // The last step ends a step after it starts: 24 hours after the first one.
    const [, from, to] = html.match(/<span>([^<]+)<\/span><span>([^<]+)<\/span><\/div>/) ?? [];
    expect(from).toContain(clockTime(NOW - 24 * HOUR));
    expect(to).toContain(clockTime(NOW));
    expect(from).not.toBe(to);
  });

  test("names the steps the server was not running", async () => {
    const html = await page([
      [
        KEY,
        health({
          series: [
            { at: NOW - 25 * HOUR, requests: 3, errors: 0, p95: 40 },
            { at: NOW - 24.5 * HOUR, requests: null, errors: null, p95: null },
          ],
        }),
      ],
    ]);
    expect(html).toContain("1 step of 2 have no reading");
  });

  test("tells telemetry that starts inside the window from a stop", async () => {
    const late = health({ series: [{ at: NOW - HOUR, requests: 4, errors: 0, p95: 40 }] });
    const html = await page([[KEY, late]]);
    expect(html).toMatch(new RegExp(`stored since [^<]*${clockTime(NOW - HOUR)}`));
    expect(html).not.toContain("have no reading");
    expect(await page([[KEY, health({ series: [] })]])).toContain("No traffic stored yet");
  });

  test("shows a provider that fails as down, in words", async () => {
    const html = await page([
      [KEY, health()],
      [["connections"], connections("error")],
    ]);
    expect(html).toContain('<span class="text-bad">Error</span>');
    expect(stat(html, "Providers down")).toEqual({ value: "1", bad: true });
  });

  test("a source that could not be read makes the count unknown, never zero", async () => {
    const html = await page(
      [[KEY, health()]],
      failQuery(["connections"], undefined, "no connections"),
    );
    expect(stat(html, "Providers down")).toEqual({ value: "Unknown", bad: true });
    expect(html).toContain('Connections: <span data-i18n="server">no connections</span>');
    expect(html).toContain("Nothing read yet.");
  });
});
