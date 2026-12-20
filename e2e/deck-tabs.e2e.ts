import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Workspace } from "../web/features/terminals/decks.ts";
import { terminal } from "../web/features/terminals/test-fixtures.ts";
import {
  appNode,
  deckMenu,
  getWorkspace,
  keepOffGrid,
  noClippedControls,
  openTree,
  origin,
  railNew,
  removeTerminals,
  resetWorkspace,
  rowPlus,
  typeIn,
  waitReady,
  workspaceIntent,
} from "./helpers.ts";

const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];
const workspace = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("aos.mesas") ?? "null") as Workspace);
const tile = (page: Page, id: string) => page.locator(`[data-terminal-id="${id}"]`);
// A tile moved by its header with real pointer events, as in grid.e2e.ts.
const dragHeader = async (page: Page, id: string, to: Locator) => {
  // The rail settles before the drag is measured, or the drag may miss.
  await expect(page.getByRole("tablist").first()).toBeVisible();
  const h = await tile(page, id).locator("header").boundingBox();
  const b = await to.boundingBox();
  if (!h || !b) throw new Error("no box");
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + 20, h.y + h.height / 2 + 20, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
};
// A card's block is the rail group it sits in, headed by a dot of its colour.
const dot = (page: Page, deck: string) =>
  page.locator(`section:has([data-deck="${deck}"]) > h3 [data-block]`);
const activeId = async (page: Page) =>
  (await page.locator('[data-deck][data-state="active"]').getAttribute("data-deck")) ?? "";
const rename = async (page: Page, name: string) => {
  await (await deckMenu(page)).getByRole("menuitem", { name: /^Rename/ }).click();
  await page.getByRole("textbox", { name: "Deck name" }).fill(name);
  await page.getByRole("button", { name: "Save", exact: true }).click();
};

test.beforeAll(async ({ request }) => {
  for (let n = 0; n < 3; n++) {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: "app" },
    });
    expect(res.ok()).toBe(true);
    ids.push((await res.json()).terminal.id);
  }
});
// Membership is now server-owned: each scenario explicitly establishes its initial state.
// This file runs under e2e:isolated (one worker, playwright.config.ts), never against the user's server.
test.beforeEach(async ({ request, page }) => {
  await resetWorkspace(request);
  await page.goto("/terminals");
  await expect(page.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});

test("work blocks mark their Decks, take one from its menu, and reach another device", async ({
  page,
  request,
}) => {
  await railNew(page, "Deck");
  await railNew(page, "Block…");
  await page.getByRole("textbox", { name: "Block name" }).fill("Work");
  await page.getByRole("button", { name: "Color Teal" }).click();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect
    .poll(async () => (await getWorkspace(request)).blocks.map((b) => b.name))
    .toEqual(["Work"]);

  // The open Deck through its card's "Move to block".
  const open = await activeId(page);
  await (await deckMenu(page)).getByRole("menuitem", { name: "Move to block" }).click();
  await page.getByRole("menuitem", { name: "Work" }).click();
  await expect(dot(page, open)).toHaveAttribute("data-block", "green");
  // The other one through its right click.
  await page.locator('[data-deck="deck-1"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to block" }).click();
  await page.getByRole("menuitem", { name: "Work" }).click();
  await expect(dot(page, "deck-1")).toHaveAttribute("data-block", "green");
  await noClippedControls(page);
  await page.screenshot({ path: "data/evidence/deck-blocks/grouped-1280.png" });

  await page.reload();
  await expect(page.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);
  await expect(dot(page, "deck-1")).toHaveAttribute("data-block", "green");
  const shared = await getWorkspace(request);
  expect(shared.blocks.map((b) => [b.name, b.color])).toEqual([["Work", "green"]]);
  expect(shared.decks.every((m) => m.block === shared.blocks[0]?.id)).toBe(true);

  // Another device sees a block change live.
  const other = await page.context().browser()?.newPage();
  if (!other) throw new Error("no browser");
  await other.goto("/terminals");
  await expect(dot(other, "deck-1")).toHaveAttribute("data-block", "green");
  await page.locator('[data-deck="deck-1"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to block" }).click();
  await page.getByRole("menuitem", { name: "New block…" }).click();
  await page.getByRole("textbox", { name: "Block name" }).fill("Personal");
  await page.getByRole("button", { name: "Color Magenta" }).click();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dot(other, "deck-1")).toHaveAttribute("data-block", "rose");
  await other.close();
});

test("a second and third block are made from the rail and the card menu while the open Deck's shell has the focus", async ({
  page,
  request,
}) => {
  await workspaceIntent(request, { kind: "create", deck: "m2", name: "Other" });
  await workspaceIntent(request, {
    kind: "block-create",
    block: "b-work",
    name: "Work",
    color: "rose",
    decks: ["m2"],
  });
  await page.goto(`/terminals?ids=${ids[0]}`);
  await waitReady(tile(page, ids[0] ?? ""));
  await tile(page, ids[0] ?? "")
    .locator(".xterm")
    .click();
  await railNew(page, "Block…");
  await page.getByRole("textbox", { name: "Block name" }).fill("Personal");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect
    .poll(async () => (await getWorkspace(request)).blocks.map((b) => b.name))
    .toEqual(["Work", "Personal"]);

  // "Move to block › New block…" makes one and puts the open Deck in it.
  await tile(page, ids[0] ?? "")
    .locator(".xterm")
    .click();
  await (await deckMenu(page)).getByRole("menuitem", { name: "Move to block" }).click();
  await page.getByRole("menuitem", { name: "New block…" }).click();
  await page.getByRole("textbox", { name: "Block name" }).fill("Agentic");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dot(page, await activeId(page))).toBeVisible();
  const shared = await getWorkspace(request);
  expect(shared.blocks.map((b) => b.name)).toEqual(["Work", "Personal", "Agentic"]);
  const agentic = shared.blocks.find((b) => b.name === "Agentic")?.id;
  expect(shared.decks.filter((m) => m.block === agentic).map((m) => m.id)).toEqual([
    await activeId(page),
  ]);
});

test("eight Decks in four blocks fit the rail at 1280 px, each name whole and marked", async ({
  page,
  request,
}) => {
  const names = [
    "ABC-1160",
    "catalog-curation",
    "tablas-prosa",
    "claude-local",
    "plan-page-today",
    "voz-latencia",
    "cv-astro",
    "poneglyph-chat",
  ];
  await workspaceIntent(request, { kind: "rename", deck: "deck-1", name: names[0] ?? "" });
  for (const [i, name] of names.slice(1).entries())
    await workspaceIntent(request, { kind: "create", deck: `m${i + 2}`, name });
  const blocks = [
    ["Work", "blue", ["deck-1", "m2"]],
    ["Agentic OS", "violet", ["m3", "m4", "m5", "m6"]],
    ["Personal", "rose", ["m7"]],
    ["Poneglyph", "amber", ["m8"]],
  ] as const;
  for (const [name, color, decks] of blocks)
    await workspaceIntent(request, {
      kind: "block-create",
      block: `b-${name}`,
      name,
      color,
      decks: [...decks],
    });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/terminals");
  await expect(page.locator("section > h3 [data-block]")).toHaveCount(4);
  await noClippedControls(page);
  await page.screenshot({ path: "data/evidence/deck-blocks/eight-1280.png" });
  // A card per Deck, none cut.
  for (const name of names)
    await expect(page.getByRole("tab", { name, exact: true })).toBeVisible();
  expect(
    await page
      .getByRole("tab")
      .evaluateAll(
        (els) =>
          els
            .flatMap((el) => [...el.querySelectorAll(".truncate")])
            .filter((el) => el.scrollWidth > el.clientWidth + 1).length,
      ),
  ).toBe(0);
});

test("two named Decks restore their layouts; hidden shells keep running and move without duplicates", async ({
  page,
}) => {
  await page.goto(`/terminals?ids=${ids.join(",")}`);
  await waitReady(tile(page, ids[0] ?? ""));
  await rename(page, "Backend");
  await page.keyboard.press("Meta+K");
  await expect(
    page.getByRole("dialog", { name: "Search", exact: true }).getByRole("combobox"),
  ).toBeFocused();
  await page.keyboard.type("Layout: Columns");
  await page
    .getByRole("dialog", { name: "Search", exact: true })
    .getByRole("option", { name: "Layout: Columns" })
    .click();
  const border = page.getByRole("separator").first();
  await border.focus();
  await page.keyboard.press("ArrowRight");
  await railNew(page, "Deck");
  // The second one through ⌘K, which lists the open Deck's commands.
  await page.keyboard.press("Meta+K");
  await expect(
    page.getByRole("dialog", { name: "Search", exact: true }).getByRole("combobox"),
  ).toBeFocused();
  await page.keyboard.type("rename the deck");
  await page.keyboard.press("Enter");
  await page.getByRole("textbox", { name: "Deck name" }).fill("Review");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("tab", { name: "Backend", exact: true }).click();
  // ⌘K moves the tile used last; the command names it and the Deck it goes to.
  await tile(page, ids[1] ?? "")
    .locator(".xterm-helper-textarea")
    .focus();
  await page.keyboard.press("Meta+K");
  await expect(
    page.getByRole("dialog", { name: "Search", exact: true }).getByRole("combobox"),
  ).toBeFocused();
  await page.keyboard.type("move");
  await page
    .getByRole("dialog", { name: "Search", exact: true })
    .getByRole("option", { name: /Move \d · Shell in .* to “Review”/ })
    .click();
  await expect(page.getByRole("tab", { name: "Review", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(tile(page, ids[1] ?? "")).toBeVisible();
  await expect(tile(page, ids[0] ?? "")).toHaveCount(0);
  await typeIn(tile(page, ids[1] ?? ""), "sleep 1; echo $((41*43))hidden");
  await page.getByRole("tab", { name: "Backend", exact: true }).click();
  await typeIn(tile(page, ids[0] ?? ""), "echo $((17*19))visible");
  await expect(tile(page, ids[0] ?? "").locator(".xterm-rows")).toContainText("323visible");
  await page.getByRole("tab", { name: "Review", exact: true }).click();
  await expect(tile(page, ids[1] ?? "").locator(".xterm-rows")).toContainText("1763hidden");
  const before = await workspace(page);
  expect(before.decks.map((m) => m.ids)).toEqual([[ids[0], ids[2]], [ids[1]]]);
  await page.reload();
  await expect(tile(page, ids[1] ?? "")).toBeVisible();
  expect((await workspace(page)).decks).toEqual(before.decks);
  for (let i = 0; i < 3; i++) {
    await page.getByRole("tab", { name: "Backend", exact: true }).click();
    await page.getByRole("tab", { name: "Review", exact: true }).click();
  }
  await typeIn(tile(page, ids[1] ?? ""), "echo $((13*23))rapid");
  await expect(tile(page, ids[1] ?? "").locator(".xterm-rows")).toContainText("299rapid");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await noClippedControls(page);
    await page.screenshot({ path: `data/evidence/decks/tabs-${width}.png` });
  }
});

// A Deck with terminals asks before it closes: they keep running outside the decks.
async function confirmClose(page: Page) {
  const ask = page.getByRole("alertdialog", { name: "Close deck" });
  await ask.getByRole("button", { name: "Close deck" }).click();
  await expect(ask).toHaveCount(0);
}

test("keyboard switching, history, owner links and closing a Deck preserve the shells", async ({
  page,
  request,
}) => {
  await page.goto(`/terminals?ids=${ids[0]}`);
  await railNew(page, "Deck");
  await expect(page.getByRole("tab", { name: "Deck 2", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("tab", { name: "Deck 1", exact: true })).toBeFocused();
  await expect(page.getByRole("tab", { name: "Deck 2", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("Enter");
  await expect(tile(page, ids[0] ?? "")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("tab", { name: "Deck 2", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.goto(`/terminals?deck=${(await workspace(page)).activeId}&t=${ids[0]}`);
  await expect(page.getByRole("tab", { name: "Deck 1", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await (await deckMenu(page)).getByRole("menuitem", { name: /^Close deck/ }).click();
  // It holds a terminal, so it asks first.
  await confirmClose(page);
  await expect(page.getByRole("tab", { name: "Deck 1", exact: true })).toHaveCount(0);
  const list = await (await request.get("/api/terminals")).json();
  expect(list.terminals.find((t: { id: string }) => t.id === ids[0]).state).toBe("running");
  expect((await workspace(page)).decks.flatMap((m) => m.ids)).not.toContain(ids[0]);
  await page.goto(`/terminals?t=${ids[0]}`);
  await typeIn(tile(page, ids[0] ?? ""), "echo $((11*29))recovered");
  await expect(tile(page, ids[0] ?? "").locator(".xterm-rows")).toContainText("319recovered");
});

test("unavailable storage keeps Decks usable and warns about local panel layouts", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new Error("storage disabled");
    };
  });
  await page.goto("/terminals");
  await expect(page.getByRole("alert")).toContainText("The panel layout will not be saved");
  await railNew(page, "Deck");
  await expect(page.getByRole("tab", { name: "Deck 2", exact: true })).toBeVisible();
});

test("an inactive Deck shows attention and selecting its tab does not acknowledge the terminal", async ({
  page,
  request,
}) => {
  const response = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  expect(response.ok()).toBe(true);
  const id = (await response.json()).terminal.id as string;
  ids.push(id);
  await page.goto(`/terminals?ids=${id}`);
  await waitReady(tile(page, id));
  await railNew(page, "Deck");
  await request.post(`/api/terminals/${id}/stop`, { headers });
  // The card names the Deck and why it waits (how the shell ended: a signal leaves a code, so it
  // counts as an error).
  const waiting = page.getByRole("tab", { name: /^Deck 1\s*(Error|Done)$/ });
  await expect(waiting).toBeVisible();
  await expect(page.getByRole("tab", { name: "Deck 2", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Its frame is the same hairline on every side, never a bar at its start that thins out in
  // the rounded corners.
  const edges = await waiting.evaluate((el) => {
    const c = getComputedStyle(el);
    return [
      c.borderLeftWidth,
      c.borderTopWidth,
      c.borderLeftColor === c.borderTopColor,
      c.boxShadow !== "none",
    ];
  });
  // ...and it glows (the halo).
  expect(edges).toEqual(["1px", "1px", true, true]);
  await waiting.click();
  await expect(waiting).toBeVisible();
  const ring = tile(page, id).locator('[data-part="attention"]');
  await expect(ring).toBeVisible();
  // The halo follows the tile's corners: a square ring vanished in them, clipped by the tile.
  const radii = await ring.evaluate((el) => [
    getComputedStyle(el).borderTopLeftRadius,
    getComputedStyle(el.parentElement as Element).borderTopLeftRadius,
  ]);
  expect(radii[0]).toBe(radii[1]);
  expect(radii[0]).not.toBe("0px");
  // The ring and the tile's own light outside both draw.
  const glow = await ring.evaluate((el) => [
    getComputedStyle(el).boxShadow,
    getComputedStyle(el.parentElement as Element).boxShadow,
  ]);
  expect(glow).not.toContain("none");
  await tile(page, id).click();
  // Seen: the wait goes, the phase stays while the ended shell is in the Deck.
  await expect(
    page.getByRole("tab", { name: /^Deck 1\s*\((exited with code \d+|closed)\)$/ }),
  ).toBeVisible();
  await expect(tile(page, id).locator('[data-part="attention"]')).toHaveCount(0);
});

test("a delayed launch returns to its origin and uses the active Deck if its origin closed", async ({
  page,
}) => {
  await page.goto("/terminals");
  await expect.poll(() => workspace(page)).toBeTruthy();
  for (const closeOrigin of [false, true]) {
    const before = await workspace(page);
    const source = before.activeId;
    const sourceName = before.decks.find((m) => m.id === source)?.name ?? "";
    const responseReady = Promise.withResolvers<string>();
    const release = Promise.withResolvers<void>();
    await page.route("**/api/terminals", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      const id = (await response.json()).terminal.id as string;
      ids.push(id);
      responseReady.resolve(id);
      await release.promise;
      await route.fulfill({ response });
    });
    await openTree(page);
    const app = await appNode(page);
    await (await rowPlus(page, app.location, app.name, "Shell")).click();
    const id = await responseReady.promise;
    await railNew(page, "Deck");
    await expect.poll(async () => (await workspace(page)).activeId).not.toBe(source);
    const target = (await workspace(page)).activeId;
    if (closeOrigin) {
      await page.getByRole("tab", { name: sourceName, exact: true }).click();
      await (await deckMenu(page)).getByRole("menuitem", { name: /^Close deck/ }).click();
      // The first round's terminal is in it, so it asks first.
      await confirmClose(page);
    }
    const fallback = (await workspace(page)).activeId;
    release.resolve();
    await expect
      .poll(async () => (await workspace(page)).activeId)
      .toBe(closeOrigin ? fallback : source);
    await expect(tile(page, id)).toBeVisible();
    expect(
      (await workspace(page)).decks.find((m) => m.id === (closeOrigin ? fallback : source))?.ids,
    ).toContain(id);
    await page.unrouteAll({ behavior: "wait" });
    if (!closeOrigin) await page.goto(`/terminals?deck=${target}`);
  }
});

test("a Deck names itself after its ticket, takes an emoji, and takes a tile dropped on its tab", async ({
  page,
  request,
}) => {
  const response = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app", ticket: "ABC-9" },
  });
  expect(response.ok()).toBe(true);
  const id = (await response.json()).terminal.id as string;
  ids.push(id);
  await page.goto(`/terminals?ids=${id},${ids[0]}`);
  await waitReady(tile(page, id));
  const auto = page.getByRole("tab", { name: "ABC-9", exact: true });
  await expect(auto).toBeVisible();
  await auto.dblclick();
  await page.getByRole("button", { name: "Icon 🐛" }).click();
  await page.getByRole("textbox", { name: "Deck name" }).fill("Bugs");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // A chosen name keeps the ticket's badge before it.
  const named = page.getByRole("tab", { name: /^ABC-9\s?Bugs$/ });
  await expect(named).toContainText("🐛");
  await named.focus();
  await page.keyboard.press("F2");
  await page.getByRole("textbox", { name: "Deck name" }).fill("");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(auto).toContainText("🐛");
  expect((await workspace(page)).decks[0]?.name).toBe("🐛 Deck 1");
  // A reload drops a rename still on its way: wait until the server has it.
  await expect
    .poll(async () => (await getWorkspace(request)).decks.some((m) => m.name === "🐛 Deck 1"))
    .toBe(true);
  await page.reload();
  await expect(auto).toBeVisible();
  await expect(page.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);

  await railNew(page, "Deck");
  await auto.click();
  const target = page.getByRole("tab", { name: "Deck 2", exact: true });
  await expect(target).toBeVisible();
  await dragHeader(page, ids[0] ?? "", target);
  await expect(target).toHaveAttribute("aria-selected", "true");
  await expect(tile(page, ids[0] ?? "")).toBeVisible();
  expect((await workspace(page)).decks.map((m) => m.ids)).toEqual([[id], [ids[0]]]);
});

test("many Decks never scroll the page: the list scrolls in the rail", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  for (let n = 0; n < 14; n++) await railNew(page, "Deck");
  await expect(page.getByRole("tab")).toHaveCount(15);
  const top = page.locator("[data-new-deck]").locator("xpath=..");
  expect(await top.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      document.documentElement.scrollHeight - document.documentElement.clientHeight,
    ]),
  ).toEqual([0, 0]);
  // The active Deck, the last one created, is the selected row.
  await expect(page.getByRole("tab", { name: "Deck 15", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await noClippedControls(page);
});

test("tabs reorder by dragging or Alt+arrows, and the order survives a reload", async ({
  page,
}) => {
  for (let n = 0; n < 2; n++) await railNew(page, "Deck");
  // Decks with no block stand together under "No block".
  const tabs = page.getByRole("tablist", { name: "No block" }).getByRole("tab");
  // A tab's text is its name, then what it holds on a second line.
  const order = (...names: string[]) => names.map((n) => new RegExp(`^${n}No terminals$`));
  await expect(tabs).toHaveText(order("Deck 1", "Deck 2", "Deck 3"));
  const third = page.getByRole("tab", { name: "Deck 3", exact: true });
  const first = await page.getByRole("tab", { name: "Deck 1", exact: true }).boundingBox();
  if (!first) throw new Error("no box");
  // Dropped on the top half of Deck 1: it goes first.
  await third.dragTo(page.getByRole("tab", { name: "Deck 1", exact: true }), {
    targetPosition: { x: first.width / 2, y: 4 },
  });
  await expect(tabs).toHaveText(order("Deck 3", "Deck 1", "Deck 2"));
  await third.focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(tabs).toHaveText(order("Deck 1", "Deck 3", "Deck 2"));
  await expect(third).toBeFocused();
  await page.reload();
  await expect(page.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);
  await expect(tabs).toHaveText(order("Deck 1", "Deck 3", "Deck 2"));
});

test("a Deck left empty offers to close itself, without taking the focus", async ({ page }) => {
  await page.goto(`/terminals?ids=${ids[0]},${ids[1]}`);
  await waitReady(tile(page, ids[0] ?? ""));
  await railNew(page, "Deck");
  await page.getByRole("tab", { name: "Deck 1", exact: true }).click();
  // Its last tile taken off the grid (⌘K's, still running): kept.
  await keepOffGrid(page, tile(page, ids[1] ?? ""));
  await expect(page.getByRole("alertdialog", { name: "Empty deck" })).toHaveCount(0);
  await keepOffGrid(page, tile(page, ids[0] ?? ""));
  const ask = page.getByRole("alertdialog", { name: "Empty deck" });
  await expect(ask).toContainText("“Deck 1” is now empty");
  await expect(ask.getByRole("button", { name: "Keep" })).not.toBeFocused();
  await ask.getByRole("button", { name: "Keep" }).click();
  await expect(ask).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Deck 1", exact: true })).toBeVisible();
  // Its last terminal moved to another Deck: closed on request; the shell keeps running.
  await page.goto(`/terminals?t=${ids[0]}`);
  await waitReady(tile(page, ids[0] ?? ""));
  await dragHeader(page, ids[0] ?? "", page.getByRole("tab", { name: "Deck 2", exact: true }));
  await expect(page.getByRole("tab", { name: "Deck 2", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(tile(page, ids[0] ?? "")).toBeVisible();
  await expect(ask).toContainText("“Deck 1” is now empty");
  await ask.getByRole("button", { name: "Close deck" }).click();
  await expect(page.getByRole("tab", { name: "Deck 1", exact: true })).toHaveCount(0);
  await typeIn(tile(page, ids[0] ?? ""), "echo $((7*11))kept");
  await expect(tile(page, ids[0] ?? "").locator(".xterm-rows")).toContainText("77kept");
});

test("a tile dropped on the list's free room opens a new Deck with that terminal", async ({
  page,
}) => {
  await page.goto(`/terminals?ids=${ids[0]},${ids[1]}`);
  await waitReady(tile(page, ids[0] ?? ""));
  await dragHeader(page, ids[0] ?? "", page.locator("[data-new-deck]"));
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(tile(page, ids[0] ?? "")).toBeVisible();
  await expect(tile(page, ids[1] ?? "")).toHaveCount(0);
  expect((await workspace(page)).decks.map((m) => m.ids)).toEqual([[ids[1]], [ids[0]]]);
  await typeIn(tile(page, ids[0] ?? ""), "echo $((13*17))fresh");
  await expect(tile(page, ids[0] ?? "").locator(".xterm-rows")).toContainText("221fresh");
});

// Each tab states its own add; the server keeps both, in any arrival order.
test("two tabs adding different terminals to one Deck at once both end with both", async ({
  page,
  context,
  request,
}) => {
  const other = await context.newPage();
  const [a, b] = [ids[1] ?? "", ids[2] ?? ""];
  await other.goto("/terminals?deck=deck-1");
  await expect(other.getByText("Loading shared decks…", { exact: true })).toHaveCount(0);
  await Promise.all([
    page.goto(`/terminals?deck=deck-1&t=${a}`),
    other.goto(`/terminals?deck=deck-1&t=${b}`),
  ]);
  for (const tab of [page, other])
    for (const id of [a, b]) await expect(tile(tab, id)).toBeVisible();
  expect((await getWorkspace(request)).decks.find((m) => m.id === "deck-1")?.ids.sort()).toEqual(
    [a, b].sort(),
  );
  // A terminal shown in both tabs says "Open in another window" in one of them; no Deck error.
  for (const tab of [page, other])
    await expect(
      tab.getByRole("alert").filter({ hasNotText: "Open in another window" }),
    ).toHaveCount(0);
  await other.close();
});

// R4 and R6: the rail's groups are a heading and cards (no box, no filters), and done cards fold
// into one "N done" row per group. States are stubbed on the terminals the Decks hold; the real
// shells give the open Deck and the Deck switched to a live tile.
test("the rail folds the done Decks per group, keeps the open one, and never folds a loud one", async ({
  page,
  request,
}) => {
  const [open, shell, asker] = ids as [string, string, string];
  // No page may watch the stub replace the real states: one that did would take the open shell's
  // "exit" for news and keep it as a wait (aos.terminals.waiting).
  await page.goto("about:blank");
  const res = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  expect(res.ok()).toBe(true);
  // Stopped later only to make the page read the terminals again.
  const nudge = (await res.json()).terminal.id as string;
  ids.push(nudge);
  const agent = (state: "working" | "needs_you", asks?: "question") => ({
    agent: { sessionId: "", state, ...(asks && { asks }) },
  });
  const states = {
    work: agent("working"),
    seen: agent("needs_you"),
    mixWork: agent("working"),
  };
  await page.route(
    (url) => url.pathname === "/api/terminals",
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      return route.fulfill({
        json: {
          terminals: [
            terminal({ id: open, harness: "shell", state: "exited", exitCode: 0 }),
            terminal({ id: shell, harness: "shell" }),
            terminal({ id: asker, ...agent("needs_you", "question") }),
            terminal({ id: "r-work", ...states.work }),
            terminal({ id: "r-seen", ...states.seen }),
            terminal({ id: "r-closed", harness: "shell", state: "exited", exitCode: 0 }),
            // Two Decks of two terminals: a turn looked at with an agent at work, and with a
            // running shell.
            terminal({ id: "r-mix-seen", ...agent("needs_you") }),
            terminal({ id: "r-mix-work", ...states.mixWork }),
            terminal({ id: "r-idle-seen", ...agent("needs_you") }),
            terminal({ id: "r-idle-shell", harness: "shell" }),
            // One session per agent.
          ].map((t) => (t.agent ? { ...t, agent: { ...t.agent, sessionId: `s-${t.id}` } } : t)),
        },
      });
    },
  );
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: open });
  for (const [deck, name, tile] of [
    ["d-ask", "Ask", asker],
    ["d-work", "Work", "r-work"],
    ["d-seen", "Seen", "r-seen"],
    ["d-shell", "Shell", shell],
    ["d-closed", "Closed", "r-closed"],
    ["d-mix", "Mixed", "r-mix-seen"],
    ["d-idle", "Idle", "r-idle-seen"],
  ] as const)
    await workspaceIntent(request, { kind: "create", deck, name, tile });
  await workspaceIntent(request, { kind: "add", deck: "d-mix", tile: "r-mix-work" });
  await workspaceIntent(request, { kind: "add", deck: "d-idle", tile: "r-idle-shell" });
  await workspaceIntent(request, {
    kind: "block-create",
    block: "b-later",
    name: "Later",
    color: "blue",
    decks: ["d-closed"],
  });
  await page.goto("/terminals?deck=deck-1");
  const card = (deck: string) => page.locator(`[data-deck="${deck}"]`);
  const later = page.getByRole("region", { name: "Later", exact: true });
  const loose = page.getByRole("region", { name: "No block", exact: true });

  // No filters: the rail has none.
  await expect(page.getByRole("group", { name: "Filter decks" })).toHaveCount(0);
  // No frame or fill around a group; one hairline between groups.
  const look = (section: typeof later) =>
    section.evaluate((el) => {
      const c = getComputedStyle(el);
      return [c.borderLeftWidth, c.borderTopWidth, c.backgroundColor];
    });
  expect(await look(later)).toEqual(["0px", "0px", "rgba(0, 0, 0, 0)"]);
  expect(await look(loose)).toEqual(["0px", "1px", "rgba(0, 0, 0, 0)"]);
  // Done cards fold, closed; the open Deck shows although it is done; a group of done cards keeps
  // its heading and its row.
  await expect(card("d-seen")).toHaveCount(0);
  await expect(card("d-closed")).toHaveCount(0);
  await expect(card("deck-1")).toBeVisible();
  await expect(card("d-ask")).toBeVisible();
  // A Deck with an agent at work never folds (3+4), nor one with a running shell (3+5).
  await expect(card("d-mix")).toBeVisible();
  await expect(card("d-idle")).toBeVisible();
  await expect(later.locator("h3")).toContainText("Later");
  // A heading counts every card of its group, folded ones too.
  await expect(loose.locator("h3")).toContainText("7 · 1 question");
  const laterRow = later.getByRole("button", { name: "1 done" });
  const looseRow = loose.getByRole("button", { name: "1 done" });
  await expect(laterRow).toHaveAttribute("aria-expanded", "false");
  // ↓ skips the folded card ("Seen" sorts between "Ask" and "Mixed").
  await card("d-ask").focus();
  await page.keyboard.press("ArrowDown");
  await expect(card("d-mix")).toBeFocused();
  // A click opens a row; ↓ goes on into the cards it shows.
  await looseRow.click();
  await expect(looseRow).toHaveAttribute("aria-expanded", "true");
  await expect(card("d-seen")).toBeVisible();
  await card("deck-1").focus();
  await page.keyboard.press("ArrowDown");
  await expect(card("d-seen")).toBeFocused();
  // Enter opens, Space closes.
  await laterRow.focus();
  await page.keyboard.press("Enter");
  await expect(card("d-closed")).toBeVisible();
  await page.keyboard.press("Space");
  await expect(card("d-closed")).toHaveCount(0);
  await expect(laterRow).toHaveAttribute("aria-expanded", "false");

  // The open rows hold across a Deck switch (the rail remounts); the Deck left, done, folds
  // into the open row.
  await card("d-ask").click();
  await expect(card("d-ask")).toHaveAttribute("aria-selected", "true");
  await expect(card("d-seen")).toBeVisible();
  await expect(card("deck-1")).toBeVisible();
  await expect(loose.getByRole("button", { name: "2 done" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await loose.getByRole("button", { name: "2 done" }).click();
  await expect(card("deck-1")).toHaveCount(0);

  // While its last agents finish, their turns, unread, and a Deck that starts to ask wait
  // loudly: none folds.
  states.work = agent("needs_you");
  states.mixWork = agent("needs_you");
  states.seen = agent("needs_you", "question");
  await request.post(`/api/terminals/${nudge}/stop`, { headers });
  await expect(card("d-seen")).toBeVisible();
  await expect(card("d-work")).toBeVisible();
  await expect(card("d-mix")).toBeVisible();
  await expect(card("deck-1")).toHaveCount(0);
  await expect(loose.getByRole("button", { name: "1 done" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});
