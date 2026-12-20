import { expect, type Locator, type Page, test } from "@playwright/test";
import { hashTone } from "../shared/agent-tones.ts";
import {
  currentDeck,
  getWorkspace,
  keepOffGrid,
  noClippedControls,
  openTree,
  origin,
  removeTerminals,
  repoNode,
  resetWorkspace,
  rowPlus,
  shoot,
  typeIn,
  waitReady,
  workspaceIntent,
} from "./helpers.ts";
import { NAME_TWO, REPO_GIT, REPO_ONE, REPO_TWO } from "./repos.ts";

// The grid: three shells from two projects side by side, each taking its own keys. Only shells
// are launched, at the two throwaway repos, where no other suite counts terminals; they
// are stopped and removed again (DELETE answers removed false until the shell has exited).
const EVIDENCE = "data/evidence/w6";
const headers = { origin, "content-type": "application/json" };

// Each test sets its own grid; none inherits the order or the members an earlier one left.
// The terminals in the page's order, which is the layout's reading order (their numbers). It is
// this browser's view; the Deck's members are a set the server keeps.
const readingOrder = (page: Page) =>
  page
    .locator("[data-terminal-id]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-terminal-id")));

test.beforeEach(async ({ request }) => resetWorkspace(request));

// A tile moved by its header, with real pointer events, to a point another call returns.
async function dragHeader(page: Page, tile: Locator, to: () => Promise<{ x: number; y: number }>) {
  const h = await tile.locator("header").boundingBox();
  if (!h) throw new Error("no header");
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + 20, h.y + h.height / 2 + 20, { steps: 4 });
  const at = await to();
  await page.mouse.move(at.x, at.y, { steps: 8 });
  await page.mouse.up();
}

const middle = async (l: Locator) => {
  const b = await l.boundingBox();
  if (!b) throw new Error("no box");
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test.describe("terminal grid", () => {
  const ids: string[] = [];

  test.beforeAll(async ({ request }) => {
    for (const location of [REPO_ONE, REPO_ONE, REPO_TWO]) {
      const res = await request.post("/api/terminals", {
        headers,
        data: { harness: "shell", location },
      });
      expect(res.ok()).toBe(true);
      ids.push(((await res.json()) as { terminal: { id: string } }).terminal.id);
    }
  });

  test.afterAll(async ({ request }) => {
    await removeTerminals(request, ids);
  });

  test("each tile takes its own keys, and a tile taken by another window can be brought back", async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/terminals?ids=${ids.join(",")}`);
    const tiles = page.locator("section[aria-label^='Shell in ']");
    await expect(tiles).toHaveCount(3);
    // The rail opens with the Decks over the projects; there is no right rail.
    await expect(page.getByRole("button", { name: "Hide the rail" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(page.getByRole("button", { name: "Show tickets and PRs" })).toHaveCount(0);

    // Distinct results per tile: each shell printed only what was typed into it.
    for (const [i, n] of [11, 12, 13].entries()) await typeIn(tiles.nth(i), `echo $((${n}*${n}))g`);
    for (const [i, n] of [121, 144, 169].entries()) {
      await expect(tiles.nth(i).locator(".xterm-rows")).toContainText(`${n}g`);
      for (const other of [121, 144, 169].filter((x) => x !== n))
        await expect(tiles.nth(i).locator(".xterm-rows")).not.toContainText(`${other}g`);
    }
    await shoot(page, EVIDENCE, "grid");

    // A window of its own takes the second terminal; only that tile says so.
    const other = await context.newPage();
    await other.goto(`/terminal/${ids[1]}`);
    await expect(other.getByText("running").first()).toBeVisible();
    await expect(tiles.nth(1).getByText("Open in another window.")).toBeVisible();
    await expect(page.getByText("Open in another window.")).toHaveCount(1);

    await tiles.nth(1).getByRole("button", { name: "Bring here" }).click();
    await expect(page.getByText("Open in another window.")).toHaveCount(0);
    await expect(other.getByText("Open in another window.")).toBeVisible();
    await typeIn(tiles.nth(1), "echo $((7*7))back");
    await expect(tiles.nth(1).locator(".xterm-rows")).toContainText("49back");
    await other.close();
  });

  test("every tile's last row fits its screen, whatever height the Deck leaves it", async ({
    page,
  }) => {
    await page.goto(`/terminals?ids=${ids.join(",")}`);
    const screens = page.locator("section[aria-label^='Shell in '] [data-terminal-screen]");
    await expect(screens).toHaveCount(3);
    // The rows a fit asks for, against the room the screen has: one pixel over cuts the last row.
    const overflow = () =>
      screens.evaluateAll((els) =>
        els.map((el) => {
          const rows = el.querySelector(".xterm-screen")?.getBoundingClientRect();
          return rows ? Math.round(rows.bottom - el.getBoundingClientRect().bottom) : 999;
        }),
      );
    // Every height in two rows' worth of pixels lands each remainder of the cell height once.
    for (let height = 700; height < 740; height += 1) {
      await page.setViewportSize({ width: 1280, height });
      await expect
        .poll(async () => Math.max(...(await overflow())), { message: `${height}px tall` })
        .toBeLessThanOrEqual(0);
    }
  });

  test("a tile dragged by its header splits another, or runs along a side of the Deck, and the layout stays", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/terminals?ids=${ids.join(",")}`);
    const tiles = page.locator("section[aria-label^='Shell in ']");
    await expect(tiles).toHaveCount(3);
    const box = async (i: number) => {
      const b = await tiles.nth(i).boundingBox();
      if (!b) throw new Error(`tile ${i} has no box`);
      return b;
    };
    // The first layout: two tiles on top, the third along the whole bottom.
    expect((await box(2)).y).toBeGreaterThan((await box(0)).y + 100);
    expect((await box(2)).width).toBeGreaterThan((await box(0)).width * 1.8);

    // A mark on each xterm proves that moving a tile never remounts its terminal. The
    // terminal view is lazy: mark it once it is there, not its loading placeholder.
    await expect(tiles.locator(".xterm")).toHaveCount(3);
    await tiles.evaluateAll((els) => {
      for (const el of els) el.querySelector(".xterm")?.setAttribute("data-mark", "kept");
    });
    const drag = (from: number, to: () => Promise<{ x: number; y: number }>) =>
      dragHeader(page, tiles.nth(from), to);

    // The third tile onto the right edge of the first: one row, the second keeps its half.
    // Tiles are numbered, and sit in the page, in reading order: now 1, the moved one, 2.
    await drag(2, async () => {
      const a = await box(0);
      return { x: a.x + a.width - 15, y: a.y + a.height / 2 };
    });
    await expect.poll(async () => await readingOrder(page)).toEqual([ids[0], ids[2], ids[1]]);
    await expect.poll(async () => Math.round((await box(1)).y)).toBe(Math.round((await box(0)).y));
    expect(Math.round((await box(2)).y)).toBe(Math.round((await box(0)).y));
    expect((await box(2)).width).toBeGreaterThan((await box(0)).width * 1.8);

    // The tile numbered 3 now (the second terminal) onto the Deck's bottom strip: full width.
    await drag(2, async () => {
      const strip = await page.locator("[data-dock='bottom']").boundingBox();
      if (!strip) throw new Error("no bottom strip while dragging");
      return { x: strip.x + strip.width / 2, y: strip.y + strip.height / 2 };
    });
    await expect.poll(async () => (await box(2)).y).toBeGreaterThan((await box(0)).y + 100);
    const bottom = await box(2);
    expect(bottom.width).toBeGreaterThan((await box(0)).width * 1.8);
    await expect(page.locator("[data-dock]")).toHaveCount(0);

    // The first tile onto the middle of the second: they change places, the shape stays.
    await drag(0, async () => {
      const b = await box(1);
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    });
    await expect.poll(async () => await readingOrder(page)).toEqual([ids[2], ids[0], ids[1]]);
    // ← → on the number swap it with its neighbour, and the keys stay on that number.
    await page.getByRole("button", { name: "Move terminal 1" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => await readingOrder(page)).toEqual([ids[0], ids[2], ids[1]]);
    await expect(page.getByRole("button", { name: "Move terminal 2" })).toBeFocused();
    await expect(tiles.nth(1)).toHaveAttribute("aria-label", new RegExp(`${NAME_TWO}$`));
    await expect(tiles.locator(".xterm[data-mark='kept']")).toHaveCount(3);
    await expect(
      page.getByRole("separator", { name: "Height between terminals 1 · 2 and 3" }),
    ).toBeVisible();
    await shoot(page, EVIDENCE, "layout");

    // A reload keeps the layout.
    await page.reload();
    await expect(tiles).toHaveCount(3);
    await expect.poll(async () => Math.round((await box(2)).width)).toBe(Math.round(bottom.width));
  });

  test("the palette's layouts lay the tiles out at once, a grid's slot takes the next terminal, and a folded rail keeps a strip", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/terminals?ids=${ids.join(",")}`);
    const tiles = page.locator("section[aria-label^='Shell in ']");
    await expect(tiles).toHaveCount(3);
    const box = async (l: Locator) => {
      const b = await l.boundingBox();
      if (!b) throw new Error("no box");
      return b;
    };
    const tile = (i: number) => box(tiles.nth(i));
    // The layouts are palette commands: ⌘K (or the header's Search button), the command's
    // name, then its option.
    const palette = page.getByRole("dialog", { name: "Search", exact: true });
    const layout = async (label: string, mouse = false) => {
      if (mouse) await page.getByRole("button", { name: "Search", exact: true }).click();
      else await page.keyboard.press("Meta+K");
      await expect(palette.getByRole("combobox")).toBeFocused();
      await page.keyboard.type(`Layout: ${label}`);
      await palette.getByRole("option", { name: `Layout: ${label}` }).click();
      await expect(palette).toHaveCount(0);
    };
    const slot = page.getByRole("region", { name: "Free slot" });

    await layout("Columns");
    await expect
      .poll(async () => Math.round((await tile(2)).y))
      .toBe(Math.round((await tile(0)).y));
    expect(Math.round((await tile(1)).y)).toBe(Math.round((await tile(0)).y));

    // Main: the first at full height, the other two stacked beside it.
    await layout("Main", true);
    await expect.poll(async () => (await tile(2)).y).toBeGreaterThan((await tile(1)).y + 100);
    expect((await tile(0)).height).toBeGreaterThan((await tile(1)).height * 1.8);
    expect(Math.round((await tile(1)).x)).toBe(Math.round((await tile(2)).x));

    // Grid: two on top, the third below beside a slot; a tile dropped on it moves there.
    await layout("Grid");
    await expect(slot).toBeVisible();
    expect(Math.round((await box(slot)).y)).toBe(Math.round((await tile(2)).y));
    await dragHeader(page, tiles.nth(0), () => middle(slot));
    await expect(slot).toHaveCount(0);
    await expect.poll(async () => await readingOrder(page)).toEqual([ids[1], ids[2], ids[0]]);
    expect((await tile(0)).width).toBeGreaterThan((await tile(1)).width * 1.8);

    // A slot offers a Claude and the search; a terminal opened from "Outside the decks" takes it.
    await layout("Grid");
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: REPO_TWO },
    });
    const extra = ((await res.json()) as { terminal: { id: string } }).terminal.id;
    try {
      await expect(slot.getByRole("button", { name: "Claude", exact: true })).toBeVisible();
      await slot.getByRole("button", { name: "Find terminal…" }).click();
      const search = page.getByRole("dialog", { name: "Search", exact: true });
      await expect(search).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(search).toHaveCount(0);
      const at = await box(slot);
      await page
        .getByRole("region", { name: "Outside the decks" })
        .locator(`[data-loose="${extra}"]`)
        .click();
      await expect(tiles).toHaveCount(4);
      await expect(slot).toHaveCount(0);
      const filled = await tile(3);
      expect(Math.round(filled.x)).toBe(Math.round(at.x));
      expect(Math.round(filled.y)).toBe(Math.round(at.y));
      await page.getByRole("button", { name: "Hide the rail" }).click();

      // Remove closes the place it leaves; a slot closes with its own ×. Off the grid and
      // still running is ⌘K's: the header's × closes the terminal.
      await keepOffGrid(page, tiles.nth(3));
      await expect(tiles).toHaveCount(3);
      await expect(slot).toHaveCount(0);
      await layout("Grid");
      await slot.getByRole("button", { name: "Close the gap" }).click();
      await expect(slot).toHaveCount(0);
      await expect
        .poll(async () => (await tile(2)).width)
        .toBeGreaterThan((await tile(0)).width * 1.8);
    } finally {
      await removeTerminals(request, [extra]);
    }

    // Folded, the rail leaves a strip with its button (the layout buttons left it for the
    // palette, which still offers them); the tiles take the room, and opening it gives it back.
    await page.keyboard.press("Meta+K");
    await expect(palette.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("Layout:");
    await expect(palette.getByRole("option", { name: /^Open deck: Layout: / })).toHaveCount(3);
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    expect((await tile(0)).x).toBeLessThan(80);
    await noClippedControls(page);
    await page.screenshot({ path: `${EVIDENCE}/rail-folded-1280-dark.png` });
    // At 2400px too: the strip keeps only its toggle, the open head only the h2 and the toggle.
    await page.setViewportSize({ width: 2400, height: 1350 });
    await page.screenshot({ path: `${EVIDENCE}/rail-folded-2400-dark.png` });
    await page.getByRole("button", { name: "Show the rail" }).click();
    await expect.poll(async () => (await tile(0)).x).toBeGreaterThan(300);
    await page.screenshot({ path: `${EVIDENCE}/rail-open-2400-dark.png` });

    // One tile has nothing to lay out: the palette offers no layout.
    await page.goto(`/terminals?ids=${ids[0]}`);
    await expect(tiles).toHaveCount(1);
    await page.keyboard.press("Meta+K");
    await expect(palette.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("Layout:");
    await expect(palette.getByRole("combobox")).toHaveValue("Layout:");
    await expect(palette.getByRole("option", { name: /^Open deck: Layout: / })).toHaveCount(0);
    await expect(palette.getByText("Nothing matches “Layout:”.")).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("a double click on the header maximizes, Esc inside keeps it, ⌘K does it by name, Remove leaves the terminal running", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/terminals?ids=${ids.join(",")}`);
    const tiles = page.locator("section[aria-label^='Shell in ']");
    await expect(tiles).toHaveCount(3);
    await waitReady(tiles.nth(2));

    // A desktop header has no Maximize, Move or separate window: they are a double click and ⌘K.
    for (const name of ["Maximize", "Move to another deck", "Separate window"])
      await expect(tiles.nth(2).getByRole("button", { name, exact: true })).toHaveCount(0);
    // A double click on the title renames; it never maximizes.
    await tiles.nth(2).locator('[data-part="title"]').dblclick();
    const field = page.getByRole("textbox", { name: "Terminal name" });
    await expect(field).toBeFocused();
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(tiles).toHaveCount(3);
    expect((await currentDeck(page))?.max).toBeUndefined();

    // A double click on the rest of the header maximizes it.
    await tiles.nth(2).locator('[data-part="tile-header"] [data-part="harness"]').dblclick();
    await expect(tiles).toHaveCount(1);
    await expect.poll(async () => (await currentDeck(page))?.max).toBe(ids[2]);
    await expect(tiles.first()).toHaveAttribute("aria-label", new RegExp(`${NAME_TWO}$`));
    const back = tiles.first().getByRole("button", { name: "Back to the grid" });
    await expect(back).toBeVisible();
    // Esc is the terminal's (it interrupts an agent): pressed inside, the tile stays maximized.
    await tiles.first().locator(".xterm-helper-textarea").focus();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await expect(tiles).toHaveCount(1);
    expect((await currentDeck(page))?.max).toBe(ids[2]);
    await expect(back).toBeVisible();
    await shoot(page, EVIDENCE, "max");
    await back.click();
    await expect(tiles).toHaveCount(3);
    await expect.poll(async () => (await currentDeck(page))?.max).toBeUndefined();

    // ⌘K acts on the tile used last, named by its number and name, and brings it back.
    const second = (await readingOrder(page))[1];
    await tiles.nth(1).locator(".xterm-helper-textarea").focus();
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Search", exact: true });
    await expect(palette.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("maximize");
    await palette.getByRole("option", { name: /Maximize 2 · Shell in / }).click();
    await expect(tiles).toHaveCount(1);
    await expect.poll(async () => (await currentDeck(page))?.max).toBe(second);
    // Maximized, the palette offers no layout.
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("Layout:");
    await expect(palette.getByRole("combobox")).toHaveValue("Layout:");
    await expect(palette.getByRole("option", { name: /^Open deck: Layout: / })).toHaveCount(0);
    await expect(palette.getByText("Nothing matches “Layout:”.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    await expect(tiles).toHaveCount(1);
    expect((await currentDeck(page))?.max).toBe(second);
    // A click on the backdrop closes it too, gone from the page at once, so the ⌘K right after
    // opens it again instead of toggling a closed palette shut.
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette.getByRole("combobox")).toBeFocused();
    // The maximize's view transition may still run, and while it does a click lands on the
    // page's root: the click waits until the backdrop, the dialog's, is under the pointer.
    await expect
      .poll(() => page.evaluate(() => document.elementFromPoint(5, 5)?.tagName))
      .toBe("DIALOG");
    await page.mouse.click(5, 5);
    await expect(page.locator("dialog.palette")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("back to the grid");
    await palette.getByRole("option", { name: /Back to the grid from 2 · Shell in / }).click();
    await expect(tiles).toHaveCount(3);
    await expect.poll(async () => (await currentDeck(page))?.max).toBeUndefined();

    await keepOffGrid(page, tiles.nth(0));
    await expect(tiles).toHaveCount(2);
    await expect.poll(async () => (await currentDeck(page))?.ids).toEqual([ids[1], ids[2]]);
    const { terminals } = (await (await request.get("/api/terminals")).json()) as {
      terminals: { id: string; state: string }[];
    };
    expect(terminals.find((t) => t.id === ids[0])?.state).toBe("running");
  });

  test("each agent keeps one colour: a dot by its name and on its Deck's card, and its focused tile's toggle, question frame and composer ring", async ({
    page,
    request,
  }) => {
    const [agent, shell] = ids as [string, string];
    // ids[0] reads as a Claude that asks a question; ids[1] stays a shell. A second Claude,
    // outside the Decks until the end, has an id whose hash is orchid, so teal can only come
    // from the workspace.
    let second = "";
    while (!second || hashTone(second) !== "orchid") {
      if (second) await removeTerminals(request, [second]);
      const res = await request.post("/api/terminals", {
        headers,
        data: { harness: "shell", location: REPO_TWO },
      });
      expect(res.ok()).toBe(true);
      second = ((await res.json()) as { terminal: { id: string } }).terminal.id;
    }
    const ask = {
      kind: "question",
      id: "ask-1",
      key: "colour",
      questions: [
        {
          question: "Which one?",
          header: "",
          multiSelect: false,
          options: [
            { label: "Alpha", description: "" },
            { label: "Beta", description: "" },
          ],
        },
      ],
    };
    // On the context, so the second agent's own window reads it as a Claude too.
    await page.context().route("**/api/terminals", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({
        response,
        json: {
          ...data,
          terminals: data.terminals.map((t: { id: string }) =>
            t.id === agent
              ? {
                  ...t,
                  harness: "claude",
                  agent: { sessionId: null, state: "needs_you", asks: "question", ask },
                }
              : t.id === second
                ? { ...t, harness: "claude" }
                : t,
          ),
        },
      });
    });
    await page.route(new RegExp(`/api/agents/${agent}/conversation\\?steps=1$`), (route) =>
      route.fulfill({
        json: { messages: [{ role: "assistant", text: "Which one?", at: "2026-12-06T09:00:00Z" }] },
      }),
    );
    // The agent is given fuchsia, which its id's hash can never give (HASH_TONES): two peers
    // keep teal and orchid first. A test run again finds the three kept as they were.
    const tone = (tile: string, peers: string[]) =>
      workspaceIntent(request, { kind: "tone", tile, peers });
    await tone("e2e-hue-teal", []);
    await tone("e2e-hue-orchid", ["e2e-hue-teal"]);
    await tone(agent, ["e2e-hue-teal", "e2e-hue-orchid"]);
    expect((await getWorkspace(request)).tones?.[agent]).toBe("fuchsia");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/terminals?ids=${agent},${shell}`);
    const a = page.locator(`[data-terminal-id="${agent}"]`);
    const s = page.locator(`[data-terminal-id="${shell}"]`);
    // What a CSS colour computes to on this page, to compare with what an element computes.
    const computed = (value: string) =>
      page.evaluate((v) => {
        const probe = document.createElement("span");
        probe.style.color = v;
        document.body.append(probe);
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      }, value);
    const css = (l: Locator, prop: string) =>
      l.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);
    // Its hue: the one the workspace kept, not its hash.
    const head = a.locator('[data-part="tile-header"]');
    const hue = await computed("var(--agent-fuchsia)");
    await expect.poll(() => css(head.locator(".harness-dot"), "background-color")).toBe(hue);
    expect(hue).not.toBe(await computed("var(--ink)"));

    // The header: the agent's dot, then the harness as a solid pill of its colour
    // holding its mark in the pill's ink, named on hover and in words for a
    // screen reader; no outlined chip. A shell has no dot.
    await expect(head.locator('[data-part="harness"]')).toHaveAttribute("title", "Claude");
    await expect(head.locator('[data-part="harness"] svg')).toHaveCount(1);
    expect(await css(head.locator('[data-part="harness"] .harness-logo'), "color")).toBe(
      await computed("var(--bg)"),
    );
    expect(await css(head.locator('[data-part="harness"]'), "background-color")).toBe(
      await computed("var(--h-claude)"),
    );
    expect(await css(head.locator('[data-part="harness"]'), "color")).toBe(
      await computed("var(--bg)"),
    );
    expect(await css(head.locator(".harness-dot"), "background-color")).toBe(hue);
    await expect(head.locator(".harness-chip")).toHaveCount(0);
    const shellHead = s.locator('[data-part="tile-header"]');
    await expect(shellHead.locator('[data-part="harness"]')).toHaveAttribute("title", "Shell");
    await expect(shellHead.locator(".harness-dot")).toHaveCount(0);
    // The open Deck's card: the dot of its first terminal, the agent; its frame stays the state's.
    const card = page.getByRole("tab", { selected: true });
    expect(await css(card.locator(".harness-dot"), "background-color")).toBe(hue);
    expect(await css(card, "border-top-color")).not.toBe(hue);

    // Another tile has the focus: the agent's tile, open in the reader, keeps today's colours.
    await a.getByRole("button", { name: "Read the conversation" }).click();
    const toggle = a.getByRole("button", { name: "Show the terminal" });
    const question = a.getByRole("region", { name: "Claude asks", exact: true });
    await expect(question).toBeVisible();
    await shellHead.locator('[data-part="title"]').focus();
    await expect.poll(() => s.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    // The toggle's text is a light tint of the hue, so it reads on the hue's own wash.
    const tint = await computed("color-mix(in oklab, var(--agent-fuchsia) 72%, white)");
    expect(await css(toggle, "color")).not.toBe(tint);
    expect(await css(question, "border-top-color")).not.toBe(hue);
    // The agent's tile takes it: the toggle, the question's frame and the composer's ring.
    const box = a.locator("[data-composer] textarea");
    await box.focus();
    await expect.poll(() => css(toggle, "color")).toBe(tint);
    expect(await css(question, "border-top-color")).toBe(hue);
    expect(await css(box, "outline-color")).toBe(hue);
    await page.screenshot({ path: `${EVIDENCE}/agent-colour-1280.png` });

    // The card follows the reading order, not the order the terminals came in: the shell moved
    // first leaves the card without a dot, and the agent moved back brings its dot back.
    await page.getByRole("button", { name: "Move terminal 1" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => await readingOrder(page)).toEqual([shell, agent]);
    await expect(card.locator(".harness-dot")).toHaveCount(0);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(async () => await readingOrder(page)).toEqual([agent, shell]);
    await expect(card.locator(".harness-dot")).toHaveCount(1);
    expect(await css(card.locator(".harness-dot"), "background-color")).toBe(hue);

    await page.setViewportSize({ width: 2400, height: 1200 });
    await box.focus();
    await expect.poll(() => css(toggle, "color")).toBe(tint);
    await page.screenshot({ path: `${EVIDENCE}/agent-colour-2400.png` });

    // A second agent put in the Deck has no hue yet: the page asks, and the server gives the
    // next one its Deck's agents do not keep, teal.
    // Its own window is open before: it paints the hash, then the hue once it is given.
    const own = await page.context().newPage();
    await own.goto(`/terminal/${second}`);
    await expect(own.locator(".harness-dot").first()).toBeVisible();
    const deck = (await currentDeck(page))?.id;
    if (!deck) throw new Error("no open Deck");
    await workspaceIntent(request, { kind: "add", deck, tile: second });
    await expect.poll(async () => (await getWorkspace(request)).tones?.[second]).toBe("teal");
    const teal = await computed("var(--agent-teal)");
    await expect
      .poll(() => css(own.locator(".harness-dot").first(), "background-color"))
      .toBe(teal);
    await own.close();
    await removeTerminals(request, [second]);

    // Its own window, outside the Shell, reads the kept hue too.
    await page.goto(`/terminal/${agent}`);
    await expect
      .poll(() => css(page.locator(".harness-dot").first(), "background-color"))
      .toBe(hue);
  });

  test("a tile whose agent has a long prompt keeps its header on one row and cuts the title", async ({
    page,
  }) => {
    const [agent, shell] = ids as [string, string];
    const prompt =
      "Pulsar opus o el modelo me lleva a la terminal y deberia hacerlo de forma nativa ".repeat(4);
    await page.route("**/api/terminals", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({
        response,
        json: {
          ...data,
          terminals: data.terminals.map((t: { id: string }) =>
            t.id === agent
              ? { ...t, harness: "claude", agent: { sessionId: null, state: null, prompt } }
              : t,
          ),
        },
      });
    });
    // The user's screen: two tiles side by side leave each header room for its actions on one row.
    // At 1280 those actions fold onto a second row whatever the title, as a narrow tile's do.
    await page.setViewportSize({ width: 2400, height: 1300 });
    await page.goto(`/terminals?ids=${agent},${shell}`);
    const head = page.locator(`[data-terminal-id="${agent}"] [data-part="tile-header"]`);
    const title = head.locator('[data-part="title"]');
    await expect(title).toHaveText(prompt.trim());
    // One row: the 44px of min-h-11 plus its border, never the three rows a wrapped title took.
    expect((await head.boundingBox())?.height).toBeLessThan(48);
    expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    // The cwd gives way whole: no sliver of it, so no stray ellipsis after the title.
    const cwd = (tile: string) =>
      page.locator(`[data-terminal-id="${tile}"] [data-part="tile-header"] span.font-mono > span`);
    await expect(cwd(agent)).toBeHidden();
    // A short title still takes only its own width, and leaves the cwd its room.
    const shellTitle = page.locator(`[data-terminal-id="${shell}"] [data-part="title"]`);
    expect(await shellTitle.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(cwd(shell)).toBeVisible();
  });

  test("the header's × closes a running terminal for good after one question, and a no keeps it", async ({
    page,
    request,
  }) => {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: REPO_TWO },
    });
    expect(res.ok()).toBe(true);
    const doomed = ((await res.json()) as { terminal: { id: string } }).terminal.id;
    const listed = async () =>
      (
        (await (await request.get("/api/terminals")).json()) as {
          terminals: { id: string; state: string }[];
        }
      ).terminals.find((t) => t.id === doomed);
    try {
      await page.goto(`/terminals?ids=${ids[0]},${doomed}`);
      const tile = page.locator(`[data-terminal-id="${doomed}"]`);
      await waitReady(tile);
      const close = tile.getByRole("button", { name: /^Close / });

      // No: nothing changes.
      await close.click();
      const dialog = page.getByRole("dialog", { name: "Close terminal" });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(/It stops and the terminal is removed/);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(tile).toBeVisible();
      expect((await listed())?.state).toBe("running");

      // Yes: stopped, freed and off the Deck, with no "Outside the decks" left to clear.
      await close.click();
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Close terminal", exact: true }).click();
      await expect(tile).toHaveCount(0);
      await expect.poll(listed, { timeout: 12_000 }).toBeUndefined();
      await expect.poll(async () => (await currentDeck(page))?.ids).toEqual([ids[0]]);
      await expect(page.locator(`[data-loose="${doomed}"]`)).toHaveCount(0);
    } finally {
      if (await listed()) await removeTerminals(request, [doomed]);
    }
  });

  test("the header's Stop, then Stop and close, takes the terminal off the Deck for good in one go", async ({
    page,
    request,
  }) => {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: REPO_TWO },
    });
    expect(res.ok()).toBe(true);
    const doomed = ((await res.json()) as { terminal: { id: string } }).terminal.id;
    const listed = async () =>
      (
        (await (await request.get("/api/terminals")).json()) as {
          terminals: { id: string; state: string }[];
        }
      ).terminals.find((t) => t.id === doomed);
    try {
      await page.goto(`/terminals?ids=${ids[0]},${doomed}`);
      const tile = page.locator(`[data-terminal-id="${doomed}"]`);
      await waitReady(tile);
      await tile.getByRole("button", { name: "Stop", exact: true }).click();
      // On the Deck it only confirms: no "Stop only" that would leave a stopped tile behind.
      await expect(page.getByRole("button", { name: "Stop and close" })).toBeFocused();
      await expect(page.getByRole("button", { name: "Stop only" })).toHaveCount(0);
      await page.getByRole("button", { name: "Stop and close" }).click();
      await expect(tile).toHaveCount(0);
      await expect.poll(listed, { timeout: 12_000 }).toBeUndefined();
      await expect.poll(async () => (await currentDeck(page))?.ids).toEqual([ids[0]]);
      await expect(page.locator(`[data-loose="${doomed}"]`)).toHaveCount(0);
    } finally {
      if (await listed()) await removeTerminals(request, [doomed]);
    }
  });

  test("a git tile maximizes from its own header, never from the header of its diff", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/terminals?node=app");
    const { name: appName, location } = await repoNode(page, REPO_GIT);
    await (await rowPlus(page, location, appName, "Git")).click();
    const tile = page.getByRole("region", { name: `Git of ${appName}` });
    await expect(tile).toBeVisible();
    const deckMax = async () => (await currentDeck(page))?.max;
    await tile.locator("[data-pick]").first().click();
    const diff = tile.getByRole("region", { name: /^Diff of / });
    await expect(diff).toBeVisible();
    await diff.locator("header").first().dblclick();
    await page.waitForTimeout(300);
    expect(await deckMax()).toBeUndefined();
    await expect(tile.getByRole("button", { name: "Back to the grid" })).toHaveCount(0);

    await tile.locator('[data-part="tile-header"] .harness-pill').dblclick();
    await expect.poll(deckMax).toMatch(/^git:/);
    await tile.getByRole("button", { name: "Back to the grid" }).click();
    await expect.poll(deckMax).toBeUndefined();
  });

  test("the list adds a terminal from outside the Decks, and a visit without ids gets the last grid back", async ({
    page,
  }) => {
    await page.goto(`/terminals?ids=${ids[0]}`);
    const tiles = page.locator("section[aria-label^='Shell in ']");
    await expect(tiles).toHaveCount(1);

    // Running terminals in no Deck wait under "Outside the decks"; a click opens one here.
    const loose = page.getByRole("region", { name: "Outside the decks" });
    await expect(loose.locator(`[data-loose="${ids[2]}"]`)).toBeVisible();
    await expect(loose.locator(`[data-loose="${ids[0]}"]`)).toHaveCount(0);
    await shoot(page, EVIDENCE, "loose");
    await loose.locator(`[data-loose="${ids[2]}"]`).click();
    await expect(tiles).toHaveCount(2);
    await expect.poll(async () => (await currentDeck(page))?.ids).toEqual([ids[0], ids[2]]);

    await page.goto("/terminals");
    await expect(tiles).toHaveCount(2);
    await expect(tiles.nth(1)).toHaveAttribute("aria-label", new RegExp(`${NAME_TWO}$`));
  });
});

// Read only: no terminal is launched; the width lives in this browser's storage.
test("a rail's inner edge sets its width, kept on reload, and a double click gives it back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/terminals");
  const rail = await openTree(page);
  const edge = page.getByRole("separator", { name: "Width of the rail" });
  const width = async () => Math.round((await rail.boundingBox())?.width ?? 0);
  await expect.poll(width).toBe(340);
  const box = await edge.boundingBox();
  if (!box) throw new Error("no rail edge");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(width).toBe(460);
  await expect(rail.getByRole("region", { name: "Other projects" })).toBeVisible();
  await noClippedControls(page);
  await page.screenshot({ path: `${EVIDENCE}/rail-wide-1440-dark.png` });
  // Never past its cap: 45% of the window.
  await edge.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight");
  await expect.poll(width).toBe(Math.round(1440 * 0.45));
  await page.reload();
  await expect.poll(width).toBe(Math.round(1440 * 0.45));
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect.poll(width).toBe(Math.round(1100 * 0.45));
  await page.setViewportSize({ width: 1440, height: 900 });
  await edge.dblclick();
  await expect.poll(width).toBe(340);
  await page.reload();
  await expect.poll(width).toBe(340);
});
