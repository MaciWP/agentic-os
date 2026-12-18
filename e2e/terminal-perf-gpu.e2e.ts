import { type CDPSession, expect, type Locator, type Page, test } from "@playwright/test";
import {
  addDeck,
  origin,
  READY_MS,
  railOf,
  removeTerminals,
  resetWorkspace,
  workspaceIntent,
} from "./helpers.ts";

// GPU (hardware WebGL2) and DOM load benchmark for six live Deck terminals: two 150,000-line
// bursts and 15 Deck remounts at 1920x1080. Unlike terminal-perf.e2e.ts, readiness and output
// verification do not read DOM `.xterm-rows` in GPU mode: they check the host screen text and a
// deterministic canvas pixel change on screen, plus zero WebGL warnings or context loss.
const headers = { origin, "content-type": "application/json" };
const N = 6;
const LINES = 150_000;
const GAVE_UP = /could not keep up|overflowed the buffer|connection was cut/;

type Frames = { fps: number; p50: number; p95: number; p99: number; max: number; over50: number };
type Loaf = { count: number; totalMs: number; msPerSec: number; maxMs: number };

async function heapMB(cdp: CDPSession) {
  await cdp.send("HeapProfiler.collectGarbage");
  const { usedSize, backingStorageSize } = (await cdp.send("Runtime.getHeapUsage")) as {
    usedSize: number;
    backingStorageSize?: number;
  };
  if (backingStorageSize === undefined) throw new Error("this Chromium reports no array buffers");
  return Math.round((usedSize + backingStorageSize) / 1e5) / 10;
}

async function screenText(page: Page, id: string) {
  const res = await page.request.get(`/api/terminals/${encodeURIComponent(id)}/text`);
  if (!res.ok()) throw new Error(`GET /api/terminals/${id}/text: ${res.status()}`);
  return ((await res.json()) as { text: string }).text;
}

async function waitReadyRenderer(page: Page, tile: Locator, id: string, renderer: "gpu" | "dom") {
  await expect
    .poll(() => screenText(page, id), {
      timeout: READY_MS,
      message: `terminal ${id}: shell produced no text within ${READY_MS / 1000}s`,
    })
    .toMatch(/\S/);
  if (renderer === "gpu") {
    await expect(tile.locator(".xterm-screen canvas").first()).toBeVisible({ timeout: 15_000 });
    await expect(tile.locator(".xterm-rows")).toHaveCount(0);
  } else {
    const rows = tile.locator(".xterm-rows");
    await expect
      .poll(async () => (await rows.innerText()).trim().length, { timeout: 15_000 })
      .toBeGreaterThan(0);
  }
}

async function record(page: Page) {
  await page.evaluate(() => {
    const st = { frames: [] as number[], loafs: [] as number[], run: true, t0: performance.now() };
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (st.run) st.loafs.push(e.duration);
    }).observe({ type: "long-animation-frame" });
    let last = performance.now();
    const tick = (t: number) => {
      st.frames.push(t - last);
      last = t;
      if (st.run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    (window as unknown as { __perf: typeof st }).__perf = st;
  });
  return () =>
    page.evaluate((): { frames: Frames; loaf: Loaf } => {
      const st = (
        window as unknown as {
          __perf: { frames: number[]; loafs: number[]; run: boolean; t0: number };
        }
      ).__perf;
      st.run = false;
      const secs = Math.max(0.001, (performance.now() - st.t0) / 1000);
      const sorted = [...st.frames].sort((a, b) => a - b);
      const at = (p: number) => Math.round(sorted[Math.floor(p * (sorted.length - 1))] ?? 0);
      const totalMs = Math.round(st.loafs.reduce((a, d) => a + d, 0));
      return {
        frames: {
          fps: Math.round(st.frames.length / secs),
          p50: at(0.5),
          p95: at(0.95),
          p99: at(0.99),
          max: at(1),
          over50: st.frames.filter((f) => f > 50).length,
        },
        loaf: {
          count: st.loafs.length,
          totalMs,
          msPerSec: Math.round((totalMs / secs) * 10) / 10,
          maxMs: Math.round(Math.max(0, ...st.loafs)),
        },
      };
    });
}

async function type(tile: Locator, line: string) {
  await tile.locator(".xterm-helper-textarea").focus();
  await tile.page().keyboard.type(line);
  await tile.page().keyboard.press("Enter");
}

async function burst(
  page: Page,
  tiles: Locator,
  ids: string[],
  round: number,
  renderer: "gpu" | "dom",
) {
  // Capture baseline canvas frame outside the timing window to prove real GPU output changed.
  const beforeShot =
    renderer === "gpu" ? await tiles.nth(0).locator(".xterm-screen").screenshot() : null;
  const started = Date.now();
  const stop = await record(page);
  for (let i = 0; i < N; i++) {
    await type(
      tiles.nth(i),
      `seq -f 'line %g lorem ipsum dolor sit amet consectetur' ${LINES}; echo END_$((${round}*100+${i}))x`,
    );
  }
  for (let i = 0; i < N; i++) {
    const marker = `END_${round * 100 + i}x`;
    await expect.poll(() => screenText(page, ids[i] ?? ""), { timeout: 180_000 }).toContain(marker);
  }
  const metrics = await stop();
  const secs = Math.round((Date.now() - started) / 100) / 10;
  await expect(page.getByText(GAVE_UP)).toHaveCount(0);
  if (renderer === "gpu" && beforeShot) {
    await expect
      .poll(async () =>
        (await tiles.nth(0).locator(".xterm-screen").screenshot()).equals(beforeShot),
      )
      .toBe(false);
    await expect(page.locator(".xterm-rows")).toHaveCount(0);
  } else {
    for (let i = 0; i < N; i++) {
      await expect(tiles.nth(i).locator(".xterm-rows")).toContainText(`END_${round * 100 + i}x`);
    }
  }
  return { secs, ...metrics };
}

const requestedRenderers = (process.env.AOS_PERF_RENDERERS ?? "gpu,dom")
  .split(",")
  .map((s) => s.trim())
  .filter((s): s is "gpu" | "dom" => s === "gpu" || s === "dom");
const runs = Math.max(1, Number.parseInt(process.env.AOS_PERF_RUNS ?? "1", 10) || 1);
// "glass" is the shipped look; "opaque" is its prefers-reduced-transparency fallback (slice A's
// Candidate B), emulated through CDP. Several modes interleave inside each run.
type Glass = "glass" | "opaque";
const glassModes = (process.env.AOS_PERF_GLASS ?? "glass")
  .split(",")
  .map((s) => s.trim())
  .filter((s): s is Glass => s === "glass" || s === "opaque");
const emulateGlass = (cdp: CDPSession, mode: Glass) =>
  cdp.send("Emulation.setEmulatedMedia", {
    features: [
      {
        name: "prefers-reduced-transparency",
        value: mode === "opaque" ? "reduce" : "no-preference",
      },
    ],
  });

// Enable hardware Metal WebGL at file level; each test picks "auto" (GPU) or "dom" via localStorage.
test.use({
  storageState: { cookies: [], origins: [] },
  launchOptions: {
    args: ["--enable-gpu", "--use-angle=metal", "--ignore-gpu-blocklist"],
  },
});

function definePerfSuite(renderer: "gpu" | "dom") {
  test.describe(`terminal perf (${renderer})`, () => {
    const ids: string[] = [];

    test.beforeAll(async ({ request }) => {
      for (let i = 0; i < N; i++) {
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
    });

    for (let run = 1; run <= runs; run++) {
      for (const [m, mode] of glassModes.entries()) {
        test(`${renderer} · ${mode} · run=${run}`, async ({ page }) => {
          test.setTimeout(600_000);
          const warnings: string[] = [];
          page.on("console", (m) => {
            if (m.text().includes("WebGL")) warnings.push(m.text());
          });
          await page.setViewportSize({ width: 1920, height: 1080 });
          await page.addInitScript((r) => {
            localStorage.setItem("aos.terminal-renderer", r === "gpu" ? "auto" : "dom");
          }, renderer);
          const cdp = await page.context().newCDPSession(page);
          await emulateGlass(cdp, mode);
          await page.goto(`/terminals?ids=${ids.join(",")}`);
          const tiles = page.locator("section[aria-label^='Shell in ']");
          await expect(tiles).toHaveCount(N);
          for (let i = 0; i < N; i++)
            await waitReadyRenderer(page, tiles.nth(i), ids[i] ?? "", renderer);

          const report: Record<string, unknown> = {
            renderer,
            mode,
            run,
            terminals: N,
            bytesPerBurst: N * LINES * 48,
          };
          report.heapIdleMB = await heapMB(cdp);

          // Markers unique to this test: an earlier mode's END_ lines stay on the same screens.
          const roundBase = ((run - 1) * glassModes.length + m) * 10;
          report.burst1 = await burst(page, tiles, ids, roundBase + 1, renderer);
          report.heapAfterBurst1MB = await heapMB(cdp);
          report.burst2 = await burst(page, tiles, ids, roundBase + 2, renderer);
          report.heapAfterBurst2MB = await heapMB(cdp);

          // 15 Deck remounts: every terminal restores cleanly without context loss.
          for (let i = 1; i <= 15; i++) {
            await page.getByRole("link", { name: "Home", exact: true }).click();
            await expect(page.locator(".xterm")).toHaveCount(0);
            await page.getByRole("link", { name: "Deck", exact: true }).click();
            await expect(tiles).toHaveCount(N);
            for (let t = 0; t < N; t++) {
              await waitReadyRenderer(page, tiles.nth(t), ids[t] ?? "", renderer);
            }
          }
          if (renderer === "gpu") {
            const afterRemount = await tiles.nth(0).locator(".xterm-screen").screenshot();
            await type(tiles.nth(0), `echo REMOUNT_${roundBase}x`);
            await expect
              .poll(() => screenText(page, ids[0] ?? ""))
              .toContain(`REMOUNT_${roundBase}x`);
            await expect
              .poll(async () =>
                (await tiles.nth(0).locator(".xterm-screen").screenshot()).equals(afterRemount),
              )
              .toBe(false);
          }
          report.heapAfterRemountsMB = await heapMB(cdp);
          report.webglWarnings = warnings.length;
          console.log(`terminal-perf-gpu ${JSON.stringify(report)}`);

          expect(warnings).toEqual([]);
          const full = report.heapAfterBurst1MB as number;
          expect(report.heapAfterBurst2MB as number).toBeLessThan(full * 1.5);
          expect(report.heapAfterRemountsMB as number).toBeLessThan(full * 1.5);
        });
      }
    }
  });
}

// AOS_PERF_WORKSPACE=20: that many shells in Decks of five, measured apart from the burst suite
// (decision-A.md:31 asked for 25; the server runs at most 20 terminals at once). Per mode and
// renderer: 10 s at rest with all of them alive, ten Deck switches from the rail, then 20,000
// lines in each tile of the Deck in view.
const WORKSPACE = Number.parseInt(process.env.AOS_PERF_WORKSPACE ?? "0", 10) || 0;

function defineWorkspaceSuite(renderer: "gpu" | "dom") {
  test.describe(`workspace of ${WORKSPACE} terminals (${renderer})`, () => {
    const ids: string[] = [];
    const PER_DECK = 5;
    const decks = Math.ceil(WORKSPACE / PER_DECK);

    test.beforeAll(async ({ request }) => {
      for (let i = 0; i < WORKSPACE; i++) {
        const res = await request.post("/api/terminals", {
          headers,
          data: { harness: "shell", location: "app" },
        });
        expect(res.ok(), await res.text()).toBe(true);
        ids.push(((await res.json()) as { terminal: { id: string } }).terminal.id);
      }
      await resetWorkspace(request);
      for (let d = 0; d < decks; d++) {
        const deck = `deck-${d + 1}`;
        const members = ids.slice(d * PER_DECK, (d + 1) * PER_DECK);
        if (d === 0)
          for (const tile of members) await workspaceIntent(request, { kind: "add", deck, tile });
        else await addDeck(request, { id: deck, name: `Load ${d + 1}`, ids: members });
      }
    });

    test.afterAll(async ({ request }) => {
      await removeTerminals(request, ids);
      await resetWorkspace(request);
    });

    for (let run = 1; run <= runs; run++) {
      for (const [m, mode] of glassModes.entries()) {
        test(`${renderer} · ${mode} · run=${run}`, async ({ page }) => {
          test.setTimeout(600_000);
          const warnings: string[] = [];
          page.on("console", (msg) => {
            if (msg.text().includes("WebGL")) warnings.push(msg.text());
          });
          await page.setViewportSize({ width: 1920, height: 1080 });
          await page.addInitScript((r) => {
            localStorage.setItem("aos.terminal-renderer", r === "gpu" ? "auto" : "dom");
          }, renderer);
          const cdp = await page.context().newCDPSession(page);
          await emulateGlass(cdp, mode);
          const tiles = page.locator("section[aria-label^='Shell in ']");
          const inView = async (d: number) => {
            await expect(tiles).toHaveCount(PER_DECK);
            for (let t = 0; t < PER_DECK; t++) {
              const id = ids[d * PER_DECK + t] ?? "";
              await waitReadyRenderer(
                page,
                page.locator(`section[data-terminal-id="${id}"]`),
                id,
                renderer,
              );
            }
          };
          await page.goto("/terminals?deck=deck-1");
          await inView(0);
          const report: Record<string, unknown> = { renderer, mode, run, terminals: WORKSPACE };
          report.heapIdleMB = await heapMB(cdp);

          let stop = await record(page);
          await page.waitForTimeout(10_000);
          report.rest = await stop();

          stop = await record(page);
          const started = Date.now();
          for (let i = 1; i <= 10; i++) {
            const d = i % decks;
            await railOf(page)
              .locator(`[role=tab][data-deck="deck-${d + 1}"]`)
              .click();
            await inView(d);
          }
          report.switches = {
            secs: Math.round((Date.now() - started) / 100) / 10,
            ...(await stop()),
          };

          const shown = 10 % decks;
          const round = (run - 1) * glassModes.length + m;
          stop = await record(page);
          for (let t = 0; t < PER_DECK; t++)
            await type(
              page.locator(`section[data-terminal-id="${ids[shown * PER_DECK + t]}"]`),
              `seq -f 'line %g lorem ipsum dolor sit amet consectetur' 20000; echo WS_${round}_${t}x`,
            );
          for (let t = 0; t < PER_DECK; t++)
            await expect
              .poll(() => screenText(page, ids[shown * PER_DECK + t] ?? ""), { timeout: 180_000 })
              .toContain(`WS_${round}_${t}x`);
          report.burst = await stop();
          await expect(page.getByText(GAVE_UP)).toHaveCount(0);
          report.heapEndMB = await heapMB(cdp);
          report.webglWarnings = warnings.length;
          console.log(`terminal-perf-workspace ${JSON.stringify(report)}`);
          expect(warnings).toEqual([]);
        });
      }
    }
  });
}

for (const renderer of requestedRenderers) {
  if (WORKSPACE) defineWorkspaceSuite(renderer);
  else definePerfSuite(renderer);
}
