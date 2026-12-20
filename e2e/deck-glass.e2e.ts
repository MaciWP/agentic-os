import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type CDPSession, expect, type Locator, type Page, test } from "@playwright/test";
import {
  noClippedControls,
  origin,
  READY_MS,
  removeTerminals,
  resetWorkspace,
  screenText,
  waitReady,
  workspaceIntent,
} from "./helpers.ts";

// What the glass Deck must hold that the
// load benchmark (terminal-perf-gpu.e2e.ts) does not cover: the Deck chip at 1439, 1440 and 1728
// px, the size a tile keeps when the window changes while it is hidden under Read, and the glass's
// contrast and glyph edges read from real pixels on both renderers, against the opaque fallback
// (prefers-reduced-transparency). AOS_GATE_SHOTS names a folder for the captures. Runs under
// e2e:isolated, never against 4317.
const headers = { origin, "content-type": "application/json" };
const SHOTS = process.env.AOS_GATE_SHOTS;
const ids: string[] = [];

test.use({
  launchOptions: { args: ["--enable-gpu", "--use-angle=metal", "--ignore-gpu-blocklist"] },
});

test.beforeAll(async ({ request }) => {
  for (let n = 0; n < 6; n++) {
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
// The terminals' poll can be inside agentsAre's route.fetch when a test ends: that is no failure.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

async function shoot(target: Page | Locator, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await target.screenshot({ path: join(SHOTS, `${name}.png`) });
}

// The first `count` of this file's shells read as idle Claude agents; the rest stay shells.
async function agentsAre(page: Page, count: () => number) {
  await page.route("**/api/terminals", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      response,
      json: {
        ...data,
        terminals: data.terminals.map((t: { id: string }) => {
          const i = ids.indexOf(t.id);
          return i >= 0 && i < count()
            ? { ...t, harness: "claude", agent: { sessionId: null, state: "idle", asks: null } }
            : t;
        }),
      },
    });
  });
}

test("the Deck chip hides below 1440 px and fits whole at 1440 and 1728 px, with 0 to 6 agents", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  await resetWorkspace(request);
  for (const tile of ids) await workspaceIntent(request, { kind: "add", deck: "deck-1", tile });
  let agents = 0;
  await agentsAre(page, () => agents);
  const chip = page.getByRole("button", { name: "Deck stack" });
  const names = [
    { name: "Revisión", block: null },
    { name: "Integraciones de facturación del cliente", block: "Esta semana" },
  ];
  for (const deck of names) {
    await workspaceIntent(request, { kind: "rename", deck: "deck-1", name: deck.name });
    if (deck.block)
      await workspaceIntent(request, {
        kind: "block-create",
        block: "b-week",
        name: deck.block,
        color: "green",
        decks: ["deck-1"],
      });
    for (const width of [1439, 1440, 1728]) {
      await page.setViewportSize({ width, height: 900 });
      for (const n of [0, 1, 4, 6]) {
        agents = n;
        await page.goto("/terminals?deck=deck-1");
        await expect(page.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);
        if (width < 1440) {
          await expect(chip).toBeHidden();
          continue;
        }
        await expect(chip).toBeVisible();
        // The count comes with the terminals' list, after the chip shows the Deck's name.
        if (n > 0) await expect(chip).toHaveAttribute("aria-description", new RegExp(`${n} agent`));
        const summary = (await chip.getAttribute("aria-description")) ?? "";
        expect(summary).toContain(deck.name);
        if (deck.block) expect(summary).toContain(deck.block);
        if (n > 0) expect(summary).toContain(`${n} agent`);
        else expect(summary).not.toContain("agent");
        // The count is the one thing the chip never drops: dots only from 1600 px on a short name.
        if (n > 0) {
          const dots = width >= 1600 && deck.name.length <= 22;
          if (dots && n > 4) await expect(chip.getByText(`+${n - 4}`)).toBeVisible();
          if (!dots) await expect(chip.getByText(String(n), { exact: true })).toBeVisible();
        }
        const box = await chip.boundingBox();
        expect(box?.height).toBe(32);
        expect((box?.x ?? -1) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
        await noClippedControls(page);
        await shoot(
          page.locator("header").first(),
          `chip-${width}-${deck.block ? "long" : "short"}-${n}`,
        );
      }
    }
  }
});

test("a tile resized while hidden under Read keeps the size a fresh fit gives it", async ({
  page,
  request,
}) => {
  const [a, b] = ids as [string, string];
  await resetWorkspace(request);
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: a });
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: b });
  await agentsAre(page, () => 1);
  await page.route(/\/api\/agents\/[^/]+\/conversation\?steps=1$/, (route) =>
    route.fulfill({
      json: { messages: [{ role: "user", text: "Size check", at: "2026-12-17T09:00:00.000Z" }] },
    }),
  );
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`/terminals?ids=${a},${b}`);
  const tile = page.locator(`section[data-terminal-id="${a}"]`);
  await waitReady(tile, a);
  const size = async () => {
    const mark = `S${Date.now()}`;
    await tile.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type(`clear; echo ${mark} $(stty size)`);
    await page.keyboard.press("Enter");
    let found = "";
    await expect
      .poll(async () => {
        found =
          new RegExp(`${mark} (\\d+ \\d+)`).exec(await screenText(page.request, a))?.[1] ?? "";
        return found;
      })
      .not.toBe("");
    return found;
  };
  const wide = await size();

  await tile.getByRole("button", { name: "Read the conversation" }).click();
  await expect(tile.locator("[data-conversation]")).toBeVisible();
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.waitForTimeout(500);
  await tile.getByRole("button", { name: "Show the terminal" }).click();
  await waitReady(tile, a);
  const afterRead = await size();
  expect(afterRead, "the window shrank, so the shell must have been resized").not.toBe(wide);

  await page.reload();
  await waitReady(tile, a);
  expect(await size(), "a fresh fit at the same window size").toBe(afterRead);
});

type Line = {
  name: string;
  glyphs: number;
  contrast: number;
  fringe: number;
  fg: number[];
  bg: number[];
};

// Each text line of a terminal screenshot: its background (the blank right side of the line),
// its glyph colour (the pixel of greatest contrast against it) and the share of glyph pixels that
// are no blend of the two (colour fringes from subpixel antialiasing or a broken atlas).
function measure(page: Page, png: Buffer, names: string[]) {
  return page.evaluate(
    async ({ b64, names }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const img = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = new OffscreenCanvas(img.width, img.height);
      const g = canvas.getContext("2d");
      if (!g) throw new Error("no 2d context");
      g.drawImage(img, 0, 0);
      const { data, width, height } = g.getImageData(0, 0, img.width, img.height);
      const at = (x: number, y: number) => {
        const i = (y * width + x) * 4;
        return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
      };
      const diff = (p: number[], q: number[]) =>
        Math.abs((p[0] ?? 0) - (q[0] ?? 0)) +
        Math.abs((p[1] ?? 0) - (q[1] ?? 0)) +
        Math.abs((p[2] ?? 0) - (q[2] ?? 0));
      const lum = (p: number[]) => {
        const [r, gg, b] = p.map((v) => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        }) as [number, number, number];
        return 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      };
      const ratio = (p: number[], q: number[]) => {
        const [hi, lo] = [lum(p), lum(q)].sort((x, y) => y - x) as [number, number];
        return (hi + 0.05) / (lo + 0.05);
      };
      const blankX = Math.floor(width * 0.9);
      const textW = Math.floor(width * 0.6);
      const isText = (y: number) => {
        const bg = at(blankX, y);
        for (let x = 0; x < textW; x++) if (diff(at(x, y), bg) > 40) return true;
        return false;
      };
      const bands: [number, number][] = [];
      for (let y = 0; y < height; y++) {
        if (!isText(y)) continue;
        const last = bands.at(-1);
        if (last && y - last[1] <= 3) last[1] = y;
        else bands.push([y, y]);
      }
      return names.map((name, i) => {
        const [top, bottom] = bands[i] ?? [0, -1];
        const column: number[][] = [];
        for (let y = top; y <= bottom; y++) column.push(at(blankX, y));
        const bg = [0, 1, 2].map(
          (c) => column.map((p) => p[c] ?? 0).sort((x, y) => x - y)[column.length >> 1] ?? 0,
        );
        let fg = bg;
        for (let y = top; y <= bottom; y++)
          for (let x = 0; x < textW; x++) {
            const p = at(x, y);
            if (ratio(p, bg) > ratio(fg, bg)) fg = p;
          }
        const span = fg.map((v, c) => v - (bg[c] ?? 0));
        const len2 = span.reduce((s, v) => s + v * v, 0) || 1;
        let glyph = 0;
        let fringe = 0;
        for (let y = top; y <= bottom; y++)
          for (let x = 0; x < textW; x++) {
            const p = at(x, y);
            if (diff(p, bg) <= 40) continue;
            glyph++;
            const d = p.map((v, c) => v - (bg[c] ?? 0));
            const t = Math.min(
              1,
              Math.max(0, d.reduce((s, v, c) => s + v * (span[c] ?? 0), 0) / len2),
            );
            const off = Math.hypot(...d.map((v, c) => v - t * (span[c] ?? 0)));
            if (off > 30) fringe++;
          }
        return {
          name,
          glyphs: glyph,
          contrast: Math.round(ratio(fg, bg) * 100) / 100,
          fringe: glyph ? Math.round((fringe / glyph) * 1000) / 1000 : 1,
          fg,
          bg,
        };
      });
    },
    { b64: png.toString("base64"), names },
  );
}

const LINES = ["ink", "brightBlack", "red", "blue", "black"];

// Headless Chromium hands back an empty WebGL canvas in screenshots (both modes, no glyph at
// all), so the GPU pass needs a headed browser: AOS_GATE_RENDERERS=dom,gpu with headed Playwright.
const renderers = (process.env.AOS_GATE_RENDERERS ?? "dom")
  .split(",")
  .filter((r): r is "gpu" | "dom" => r === "gpu" || r === "dom");

for (const renderer of renderers) {
  test.describe(`glass contrast and glyph edges (${renderer})`, () => {
    test.use({ deviceScaleFactor: 2, viewport: { width: 1728, height: 1117 } });

    test(`${renderer}: the glass keeps app text at 4.5:1 and adds no colour fringes`, async ({
      page,
      request,
    }) => {
      test.setTimeout(180_000);
      const [a] = ids as [string];
      await resetWorkspace(request);
      await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: a });
      await page.addInitScript((r) => {
        localStorage.setItem("aos.terminal-renderer", r === "gpu" ? "auto" : "dom");
      }, renderer);
      const cdp: CDPSession = await page.context().newCDPSession(page);
      const report: Record<string, Line[]> = {};
      for (const mode of ["glass", "opaque"] as const) {
        await cdp.send("Emulation.setEmulatedMedia", {
          features: [
            {
              name: "prefers-reduced-transparency",
              value: mode === "opaque" ? "reduce" : "no-preference",
            },
          ],
        });
        await page.goto(`/terminals?ids=${a}`);
        expect(
          await page.evaluate(() => matchMedia("(prefers-reduced-transparency: reduce)").matches),
        ).toBe(mode === "opaque");
        const tile = page.locator(`section[data-terminal-id="${a}"]`);
        await expect.poll(() => screenText(page.request, a), { timeout: READY_MS }).toMatch(/\S/);
        if (renderer === "gpu") {
          await expect(tile.locator(".xterm-screen canvas").first()).toBeVisible();
          await expect(tile.locator(".xterm-rows")).toHaveCount(0);
        } else await waitReady(tile, a);
        await tile.locator(".xterm-helper-textarea").focus();
        await page.keyboard.type(
          "clear; printf '\\e[0mINK sample WWWW\\n\\e[90mDIM sample WWWW\\n\\e[31mRED sample WWWW\\n\\e[34mBLUE sample WWWW\\n\\e[30mBLACK sample WWWW\\e[0m\\n'",
        );
        await page.keyboard.press("Enter");
        await expect.poll(() => screenText(page.request, a)).toMatch(/^BLACK sample WWWW/m);
        await page.waitForTimeout(300);
        const screen = tile.locator(".xterm-screen");
        const png = await screen.screenshot();
        if (SHOTS) await shoot(screen, `text-${renderer}-${mode}`);
        report[mode] = await measure(page, png, LINES);
      }
      console.log(`deck-glass ${renderer} ${JSON.stringify(report)}`);
      const glass = report.glass ?? [];
      const opaque = report.opaque ?? [];
      for (const line of [...glass, ...opaque])
        expect(line.glyphs, `${line.name}: the capture holds its glyphs`).toBeGreaterThan(0);
      for (const line of glass.slice(0, 4))
        expect(line.contrast, `${line.name} over the glass`).toBeGreaterThanOrEqual(4.5);
      for (const [i, line] of glass.entries())
        expect(line.fringe, `${line.name}: fringes over the glass`).toBeLessThanOrEqual(
          (opaque[i]?.fringe ?? 0) + 0.02,
        );
    });
  });
}
