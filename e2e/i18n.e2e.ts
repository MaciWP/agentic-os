import { readdirSync, readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { noClippedControls, PAGE_BARS } from "./helpers.ts";

// The interface in another language. The isolated server always writes
// <html lang="en"> (scripts/e2e-isolated.ts), so these tests rewrite the document the server
// sends: its 200 HTML responses get another lang, every header (the CSP included) unchanged.

async function serveLang(page: Page, lang: string) {
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    if (response.status() !== 200) return route.fulfill({ response });
    const body = (await response.text()).replace(/<html lang="[a-z-]+"/, `<html lang="${lang}"`);
    return route.fulfill({ response, body });
  });
}

test("the rewrite sets the language and keeps the server's headers", async ({ page }) => {
  await serveLang(page, "qps");
  const doc = await page.goto("/");
  expect(doc?.headers()["content-security-policy"]).toContain("script-src 'self'");
  await expect(page.locator("#root > *").first()).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("qps");
});

// Zones are done when web/i18n/zones/<zone>.json says so (web/i18n.test.ts checks every zone's
// source).
// `roots`: where the zone's text lives on its routes (the page, its bar), so a route is judged
// on its own zone and not on the shell around it. `ready`: an element, found the same way in
// every language, that shows once the route's data is in; the check also waits until no
// skeleton (SkeletonRows: aria-busy="true") is left under the roots, so data-only text is seen.
// Text that arrives later with no skeleton (an error note after a slow fetch) can escape the
// scan: the static scan in web/i18n.test.ts is the guard for it.
// AOS_I18N_ZONE (comma-separated zone names) checks only those zones, so work on one zone is
// judged without another zone's half-done edits in the same tree.
type Zone = { done: boolean; routes: string[]; roots: string[]; ready: string };
const only = process.env.AOS_I18N_ZONE?.split(",").map((zone) => zone.trim());
const doneZones = readdirSync("web/i18n/zones")
  .filter((file) => file.endsWith(".json"))
  .filter((file) => !only || only.includes(file.replace(/\.json$/, "")))
  .map((file) => JSON.parse(readFileSync(`web/i18n/zones/${file}`, "utf8")) as Zone)
  .filter((zone) => zone.done);

// Latin words a translated screen may still show: names that stay English (web/i18n/GLOSSARY.md),
// units the code writes, and the fixture's own data.
const KEPT = new Set(
  `Agentic OS Deck Decks Canvas Mesa Crew Poneglyph Log Pose Claude Codex Grok Antigravity FreeHand
  Gemini GPT Opus Sonnet Haiku Fable Shell Git Mac Jira GitHub Gmail Outlook Google Tailscale PR PRs
  commit commits branch hook hooks worktree diff prompt prompts token tokens skill skills ms s m min h
  d KiB MiB GiB KB MB GB CPU GPU RAM API URL ID Esc Enter Shift UTC`.split(/\s+/),
);

// Text shown under the zone's roots, and its aria-label, title and placeholder, with every
// translated span ⟦…⟧ taken out (innermost first, as t() values nest), and server text
// (data-i18n="server") left out until phase 3. A Latin word outside KEPT is text no t() wraps.
async function unwrappedWords(page: Page, roots: string[]) {
  const texts = await page.evaluate((selectors) => {
    const out: string[] = [];
    const skip = (el: Element | null) => !el || el.closest('[data-i18n="server"], script, style');
    for (const root of document.querySelectorAll(selectors.join(", "))) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const el = node.parentElement;
        if (skip(el) || !el?.checkVisibility()) continue;
        out.push(node.textContent ?? "");
      }
      for (const el of root.querySelectorAll("[aria-label], [title], [placeholder]")) {
        if (skip(el)) continue;
        for (const name of ["aria-label", "title", "placeholder"])
          out.push(el.getAttribute(name) ?? "");
      }
    }
    return out;
  }, roots);
  // word → the text it came from, so a failure says where to look.
  const words = new Map<string, string>();
  let wrapped = 0;
  for (let text of texts) {
    wrapped += text.split("⟦").length - 1;
    for (let before = ""; before !== text; ) {
      before = text;
      text = text.replaceAll(/⟦[^⟦⟧]*⟧/g, " ");
    }
    for (const [word] of text.matchAll(/[A-Za-z][A-Za-z'’-]*/g))
      if (!KEPT.has(word) && !words.has(word)) words.set(word, text.trim().slice(0, 80));
  }
  return { wrapped, words: [...words].sort().map(([word, text]) => `${word} in "${text}"`) };
}

const loading = (roots: string[]) => roots.map((root) => `${root} [aria-busy="true"]`).join(", ");

test("in qps, the routes of every done zone show no text outside t()", async ({ page }) => {
  test.skip(doneZones.length === 0, "no zone is done yet");
  await serveLang(page, "qps");
  for (const zone of doneZones) {
    for (const route of zone.routes) {
      await page.goto(route);
      await expect(page.locator(zone.ready).first()).toBeVisible({ timeout: 30_000 });
      await expect(page.locator(loading(zone.roots))).toHaveCount(0, { timeout: 30_000 });
      const { wrapped, words } = await unwrappedWords(page, zone.roots);
      expect(wrapped, `${route} shows no translated text at all`).toBeGreaterThan(0);
      expect.soft([route, words]).toEqual([route, []]);
    }
  }
});

// Spanish is longer than English: each page's bar clips nothing, and from lg it still fits the
// app's top bar in one row. Same pages and Usage wait as e2e/shell.e2e.ts, so the bar is measured
// holding everything it will hold.
for (const width of [390, 1024, 1280, 1440]) {
  test(`in es at ${width} each page's bar clips nothing and keeps one row from lg`, async ({
    page,
  }) => {
    await serveLang(page, "es");
    await page.setViewportSize({ width, height: 800 });
    const header = page.locator("body header").first();
    for (const { to } of PAGE_BARS) {
      await page.goto(to);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      if (to === "/usage") {
        await expect(page.locator("#usage-weeks")).toBeVisible({ timeout: 30_000 });
        await expect(page.locator(loading(["main"]))).toHaveCount(0, { timeout: 30_000 });
      }
      await noClippedControls(page);
      if (width >= 1024) expect((await header.boundingBox())?.height, to).toBeLessThanOrEqual(45);
    }
  });
}
