import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, loadavg } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CDPSession, expect, type Page, test } from "@playwright/test";
import { origin, removeTerminals, resetWorkspace, waitReady, workspaceIntent } from "./helpers.ts";

// Slice C's load acceptance (data/evidence/ux/2026-12-17/equipo/decision-C.md:55): the largest
// file (50 MiB) dropped on a Deck tile while six shells print without pause and a second client
// watches one of them. Budgets: under 96 MiB extra per process (browser heap, hub RSS, PTY host
// RSS), under 100 ms browser input delay (asserted on the worst key while the file goes up, not
// the p95), no failed chunk, the stored bytes identical. AOS_UPLOAD_LOAD=1 runs it,
// AOS_UPLOAD_RUNS=<n> repeats the local pass, AOS_UPLOAD_THROTTLE=1 adds the 1 Mbit/s, 50 ms RTT pass;
// AOS_UPLOAD_REPORT names a JSON file for the figures. Local hub only: the worker pass needs
// the PC. Runs under e2e:isolated, never against 4317.
test.skip(!process.env.AOS_UPLOAD_LOAD, "a load measurement: AOS_UPLOAD_LOAD=1 runs it");

const headers = { origin, "content-type": "application/json" };
const MIB = 1 << 20;
const SIZE = 50 * MIB;
const DATA = fileURLToPath(new URL("../data/e2e/data", import.meta.url));
const STORE = join(homedir(), ".cache", "agentic-os", "attachments");
const ids: string[] = [];
const reports: Record<string, unknown>[] = [];
const created: string[] = [];

test.beforeAll(async ({ request }) => {
  // The target, five busy tiles beside it and a sixth busy shell in another Deck.
  for (let n = 0; n < 7; n++) {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: "app" },
    });
    expect(res.ok(), await res.text()).toBe(true);
    ids.push(((await res.json()) as { terminal: { id: string } }).terminal.id);
  }
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
  // The store has no delete route and keeps a file a week: this test's own files go now, by
  // their exact path, so reruns never fill the data dir's 1 GiB.
  for (const file of created) {
    unlinkSync(file);
    rmdirSync(dirname(file));
  }
  if (process.env.AOS_UPLOAD_REPORT)
    writeFileSync(process.env.AOS_UPLOAD_REPORT, `${JSON.stringify(reports, null, 2)}\n`);
});

// The isolated server and its PTY host: the processes whose environment names this data dir.
function pids() {
  const ps = execFileSync("ps", ["eww", "-ax", "-o", "pid=,command="]).toString();
  const find = (script: string) => {
    const line = ps
      .split("\n")
      .find((l) => l.includes(script) && l.includes(`AGENTIC_OS_DATA=${DATA} `));
    if (!line) throw new Error(`no ${script} on ${DATA}`);
    return Number(line.trim().split(/\s+/)[0]);
  };
  return { hub: find("server/index.ts"), host: find("server/host/main.ts") };
}
const rssMiB = (pid: number) =>
  Number(
    execFileSync("ps", ["-o", "rss=", "-p", String(pid)])
      .toString()
      .trim(),
  ) / 1024;

async function heapMiB(cdp: CDPSession) {
  const { usedSize, backingStorageSize } = (await cdp.send("Runtime.getHeapUsage")) as {
    usedSize: number;
    backingStorageSize?: number;
  };
  return (usedSize + (backingStorageSize ?? 0)) / MIB;
}

const p95 = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.floor(0.95 * (s.length - 1))] ?? 0);
};
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1] ?? 0;

const screenText = async (page: Page, id: string) => {
  const res = await page.request.get(`/api/terminals/${encodeURIComponent(id)}/text`);
  if (!res.ok()) throw new Error(`GET /api/terminals/${id}/text: ${res.status()}`);
  return ((await res.json()) as { text: string }).text;
};

// The published file (never the `.upload` partial) of this name written since a time.
function find(name: string, since: number) {
  return (readdirSync(STORE, { recursive: true }) as string[])
    .filter((p) => p.endsWith(`/${name}`))
    .map((p) => join(STORE, p))
    .filter((p) => statSync(p).mtimeMs >= since);
}
const storedSize = (name: string, since: number) => {
  const [file] = find(name, since);
  return file ? statSync(file).size : 0;
};
function stored(name: string, since: number) {
  const found = find(name, since);
  if (found.length !== 1) throw new Error(`expected one stored ${name}, found ${found.length}`);
  return found[0] as string;
}

async function measure(page: Page, label: string, throttle: boolean) {
  const name = `load-50mib-${label}.bin`;
  const { browser, request } = { browser: page.context().browser(), request: page.request };
  if (!browser) throw new Error("no browser");
  const [target, ...busy] = ids as [string, ...string[]];
  await resetWorkspace(request);
  for (const tile of ids.slice(0, 6))
    await workspaceIntent(request, { kind: "add", deck: "deck-1", tile });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/terminals?deck=deck-1`);
  const tileOf = (id: string) => page.locator(`section[data-terminal-id="${id}"]`);
  for (const id of ids.slice(0, 6)) await waitReady(tileOf(id), id);

  // The second client watches the seventh shell, which no tile of the first window shows.
  // A context of its own, with the DOM renderer the config gives every page (waitReady reads rows).
  const other = await (
    await browser.newContext({
      storageState: {
        cookies: [],
        origins: [
          {
            origin: new URL(origin).origin,
            localStorage: [{ name: "aos.terminal-renderer", value: "dom" }],
          },
        ],
      },
    })
  ).newPage();
  await other.goto(`/terminal/${ids[6]}`);
  await waitReady(other.locator("body"), ids[6]);

  for (const id of busy.slice(0, 5)) {
    await tileOf(id).locator(".xterm-helper-textarea").focus();
    await page.keyboard.type(
      "while :; do seq -f 'busy %g lorem ipsum dolor' 1 2000; sleep 0.05; done",
    );
    await page.keyboard.press("Enter");
  }
  await other.locator(".xterm-helper-textarea").focus();
  await other.keyboard.type(
    "while :; do seq -f 'busy %g lorem ipsum dolor' 1 2000; sleep 0.05; done",
  );
  await other.keyboard.press("Enter");
  await page.waitForTimeout(3000);

  const cdp = await page.context().newCDPSession(page);
  if (throttle)
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 50,
      downloadThroughput: 125_000,
      uploadThroughput: 125_000,
    });
  const { hub, host } = pids();
  let failed = 0;
  let appends = 0;
  const isFiles = (url: string) => /\/api\/terminals\/[^/]+\/files(\?|$)/.test(url);
  page.on("response", (r) => {
    if (!isFiles(r.url())) return;
    if (new URL(r.url()).searchParams.has("offset")) appends++;
    if (r.status() >= 400) failed++;
  });
  page.on("requestfailed", (r) => {
    if (isFiles(r.url())) failed++;
  });
  // Every key's delay and every long animation frame, with when it happened, so the upload's
  // own interval can be cut out of the window.
  await page.evaluate(() => {
    const w = window as unknown as { __keys: [number, number][]; __loafs: [number, number][] };
    w.__keys = [];
    w.__loafs = [];
    document.addEventListener(
      "keydown",
      (e) => w.__keys.push([e.timeStamp, performance.now() - e.timeStamp]),
      true,
    );
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) w.__loafs.push([e.startTime, e.duration]);
    }).observe({ type: "long-animation-frame" });
  });

  // The file is made before any figure is taken: a user's file comes from disk, so the 50 MiB
  // this test builds in the page are not the app's.
  const hash = await page.evaluate(
    async ({ size, name }) => {
      const bytes = new Uint8Array(size);
      let x = 0x9e3779b9;
      for (let i = 0; i < size; i++) {
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        bytes[i] = x & 0xff;
      }
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const data = new DataTransfer();
      data.items.add(new File([bytes], name, { type: "application/octet-stream" }));
      (window as unknown as { __drop: DataTransfer }).__drop = data;
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    },
    { size: SIZE, name },
  );
  await cdp.send("HeapProfiler.collectGarbage");

  // Peaks over a window, each in its own loop so one slow probe never thins another: process
  // RSS every 100 ms, browser heap and a hub read every 250 ms, a key every 150 ms into a busy
  // tile. The same window without an upload is the control, so the busy shells' own growth is
  // not counted against the upload.
  const typist = tileOf(busy[1] ?? "").locator(".xterm-helper-textarea");
  const window_ = async (until: () => Promise<unknown>) => {
    const peak = { hub: 0, host: 0, heap: 0, rssSamples: 0 };
    const hubMs: number[] = [];
    let stop = false;
    const loop = async (ms: number, step: () => unknown) => {
      while (!stop) {
        await step();
        await page.waitForTimeout(ms);
      }
    };
    const loops = [
      loop(100, () => {
        peak.hub = Math.max(peak.hub, rssMiB(hub));
        peak.host = Math.max(peak.host, rssMiB(host));
        peak.rssSamples++;
      }),
      loop(250, async () => {
        peak.heap = Math.max(peak.heap, await heapMiB(cdp));
      }),
      loop(250, async () => {
        const t = Date.now();
        await screenText(page, busy[0] ?? "");
        hubMs.push(Date.now() - t);
      }),
      // locator.press focuses its tile first: the drop moves focus to the target.
      loop(150, () => typist.press("x")),
    ];
    try {
      await until();
    } finally {
      stop = true;
      await Promise.all(loops);
    }
    return { ...peak, hubMs };
  };
  const control = await window_(() => page.waitForTimeout(5000));

  const since = Date.now() - 1000;
  let from = 0;
  let to = 0;
  let secs = 0;
  const peak = await window_(async () => {
    from = await tileOf(target)
      .locator("[data-terminal-screen]")
      .evaluate(async (el) => {
        const data = (window as unknown as { __drop: DataTransfer }).__drop;
        const box = el.getBoundingClientRect();
        const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
        const fire = (on: Element, type: string) =>
          on.dispatchEvent(
            new DragEvent(type, { ...at, dataTransfer: data, bubbles: true, cancelable: true }),
          );
        fire(el, "dragenter");
        await new Promise(requestAnimationFrame);
        const under = document.elementFromPoint(at.clientX, at.clientY) ?? el;
        const t = performance.now();
        fire(under, "dragover");
        fire(under, "drop");
        return t;
      });
    const started = Date.now();
    // Done when the store has published the whole file under its own name, then when the path
    // reached the target's prompt. Each pass drops a name of its own, so no earlier pass matches.
    await expect
      .poll(() => storedSize(name, since), {
        timeout: throttle ? 1_500_000 : 300_000,
        intervals: [250],
      })
      .toBe(SIZE);
    await expect
      .poll(async () => (await screenText(page, target)).replace(/\n/g, ""), { timeout: 30_000 })
      .toContain(name);
    secs = Math.round((Date.now() - started) / 100) / 10;
    to = await page.evaluate(() => performance.now());
    // Memory freed late still counts: three more seconds of samples.
    await page.waitForTimeout(3000);
  });
  const { keys, loafs } = await page.evaluate(() => {
    const w = window as unknown as { __keys: [number, number][]; __loafs: [number, number][] };
    return { keys: w.__keys, loafs: w.__loafs };
  });
  const during = (xs: [number, number][]) => xs.filter(([at]) => at >= from && at <= to);
  const keyDelays = during(keys).map(([, d]) => d);
  const loafMs = during(loafs).map(([, d]) => d);
  const file = stored(name, since);
  created.push(file);
  const same = createHash("sha256").update(readFileSync(file)).digest("hex") === hash;

  const report = {
    label,
    throttle,
    loadAvg1m: Math.round((loadavg()[0] ?? 0) * 10) / 10,
    secs,
    appends,
    failed,
    identical: same,
    extraMiB: {
      hub: Math.round(peak.hub - control.hub),
      host: Math.round(peak.host - control.host),
      browserHeap: Math.round(peak.heap - control.heap),
    },
    controlPeakMiB: {
      hub: Math.round(control.hub),
      host: Math.round(control.host),
      browserHeap: Math.round(control.heap),
    },
    rssSamples: { control: control.rssSamples, upload: peak.rssSamples },
    duringUpload: {
      keys: keyDelays.length,
      inputDelayP95Ms: p95(keyDelays),
      inputDelayMaxMs: Math.round(Math.max(0, ...keyDelays)),
      loafCount: loafMs.length,
      loafTotalMs: Math.round(loafMs.reduce((a, d) => a + d, 0)),
      loafMaxMs: Math.round(Math.max(0, ...loafMs)),
    },
    hubReadMs: {
      control: { p95: p95(control.hubMs), median: median(control.hubMs) },
      upload: { p95: p95(peak.hubMs), median: median(peak.hubMs) },
    },
  };
  reports.push(report);
  console.log(`upload-load ${JSON.stringify(report)}`);
  await other.context().close();

  expect(same, "the stored bytes match the dropped file").toBe(true);
  expect(failed, "no failed chunk").toBe(0);
  expect(report.extraMiB.hub).toBeLessThan(96);
  expect(report.extraMiB.host).toBeLessThan(96);
  expect(report.extraMiB.browserHeap).toBeLessThan(96);
  expect(keyDelays.length, "keys pressed while the file went up").toBeGreaterThan(0);
  expect(report.duringUpload.inputDelayMaxMs, "worst input delay during the upload").toBeLessThan(
    100,
  );
}

const runs = Number(process.env.AOS_UPLOAD_RUNS ?? 1);
for (let run = 1; run <= runs; run++)
  test(`a 50 MiB file reaches its tile with six busy shells and a second client · run=${run}`, async ({
    page,
  }) => {
    test.setTimeout(600_000);
    await measure(page, `local-${run}`, false);
  });

test("the same at 1 Mbit/s with 50 ms RTT", async ({ page }) => {
  test.skip(!process.env.AOS_UPLOAD_THROTTLE, "about 10 minutes: AOS_UPLOAD_THROTTLE=1 runs it");
  test.setTimeout(1_800_000);
  await measure(page, "1mbit-50ms", true);
});
