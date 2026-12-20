import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";
import type {
  SharedDeck,
  WorkspaceCommand,
  WorkspaceIntent,
  WorkspaceSnapshot,
} from "../shared/workspace.ts";
import type { Workspace } from "../web/features/terminals/decks.ts";

// The selected Deck's persisted state replaces the former ids/max/node URL snapshot.
export const currentDeck = (page: Page) =>
  page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem("aos.mesas") ?? "null") as Workspace | null;
    const id = new URL(location.href).searchParams.get("deck") ?? state?.activeId;
    return state?.decks.find((m) => m.id === id) ?? null;
  });

// The server under test. AOS_E2E_URL points the suite at an isolated instance (its own port
// and data dir), so a run never touches the server and terminals in daily use.
export const origin = process.env.AOS_E2E_URL ?? "http://localhost:4317";
const headers = { origin, "content-type": "application/json" };

// The server's workspace and its commands. The only place in the suite that knows their shape,
// so a change to the contract (shared/workspace.ts) touches these and no test.
export const getWorkspace = async (request: APIRequestContext) =>
  (await (await request.get("/api/workspace")).json()) as WorkspaceSnapshot;

const command = (request: APIRequestContext, body: Omit<WorkspaceCommand, "requestId">) =>
  request.post("/api/workspace/commands", {
    headers,
    data: { requestId: crypto.randomUUID(), ...body } satisfies WorkspaceCommand,
  });

// One change, applied by the server to its current Decks, as the browser sends it.
export async function workspaceIntent(request: APIRequestContext, intent: WorkspaceIntent) {
  const res = await command(request, { action: { kind: "intent", intent } });
  expect(res.ok(), `${JSON.stringify(intent)}: ${res.status()} ${await res.text()}`).toBe(true);
}

// A new Deck; the first one on a server that has none is an import.
export async function addDeck(request: APIRequestContext, deck: SharedDeck) {
  const { revision } = await getWorkspace(request);
  if (revision === 0) {
    const res = await command(request, {
      expectedRevision: 0,
      action: { kind: "import", decks: [deck], blocks: [] },
    });
    expect(res.ok(), `create Deck ${deck.name}: ${res.status()}`).toBe(true);
    return;
  }
  await workspaceIntent(request, { kind: "create", deck: deck.id, name: deck.name });
  for (const tile of deck.ids) await workspaceIntent(request, { kind: "add", deck: deck.id, tile });
}

// The server's workspace back to one empty "Deck 1", whatever an earlier test or run left: its
// Decks, their members and their order.
export async function resetWorkspace(request: APIRequestContext) {
  // No note left on the Canvas by another test: one over a card would take its drag.
  const list = await request.get("/api/notes");
  expect(list.ok(), `GET notes: ${list.status()}`).toBe(true);
  const { notes } = (await list.json()) as { notes: { id: string }[] };
  for (const n of notes) {
    const res = await request.delete(`/api/notes/${n.id}`, { headers });
    expect(res.ok(), `DELETE note ${n.id}: ${res.status()}`).toBe(true);
  }
  const deck = { id: "deck-1", name: "Deck 1", ids: [] };
  if ((await getWorkspace(request)).revision === 0) return addDeck(request, deck);
  await workspaceIntent(request, { kind: "create", deck: deck.id, name: deck.name });
  await workspaceIntent(request, { kind: "rename", deck: deck.id, name: deck.name });
  // Nor any place given on the Canvas.
  await workspaceIntent(request, { kind: "unplace", deck: deck.id });
  const { decks, blocks } = await getWorkspace(request);
  for (const b of blocks ?? [])
    await workspaceIntent(request, { kind: "block-remove", block: b.id });
  for (const m of decks) {
    if (m.id !== deck.id) await workspaceIntent(request, { kind: "close", deck: m.id });
    else
      for (const tile of m.ids)
        await workspaceIntent(request, { kind: "remove", deck: m.id, tile });
  }
}

// A login shell reads its environment once per PTY host, in up to 45 s (LOGIN_ENV_TIMEOUT_MS,
// server/features/terminals/env.ts:67); past that it fails. 60 s leaves room for the first prompt.
export const READY_MS = 60_000;

// A terminal ready for keys: the server's screen has text, then `view` (a tile, or the page of
// /terminal/:id) draws it. A failure names the half that did not happen: the shell wrote
// nothing (slow or stuck), or it did and the browser shows none of it (a render or restore bug).
// What a terminal's screen reads now, as the server keeps it.
export async function screenText(request: APIRequestContext, id: string) {
  const res = await request.get(`/api/terminals/${encodeURIComponent(id)}/text`);
  if (!res.ok()) throw new Error(`GET /api/terminals/${id}/text: ${res.status()}`);
  return ((await res.json()) as { text: string }).text;
}

export async function waitReady(view: Locator, id?: string) {
  const terminal = id ?? (await view.getAttribute("data-terminal-id"));
  if (!terminal) throw new Error("waitReady: no terminal id on the view; pass it");
  const server = () => screenText(view.page().request, terminal);
  await expect
    .poll(server, {
      timeout: READY_MS,
      message: `terminal ${terminal}: the shell wrote nothing in ${READY_MS / 1000} s (slow or stuck shell)`,
    })
    .toMatch(/\S/);
  const rows = view.locator(".xterm-rows");
  await expect
    .poll(async () => (await rows.innerText()).trim().length, {
      timeout: 15_000,
      message: `terminal ${terminal}: the server's screen has text but the browser shows none (render or restore bug)`,
    })
    .toBeGreaterThan(0);
}

// A line typed into a terminal and run, once it is ready for keys.
export async function typeIn(view: Locator, line: string, id?: string) {
  await waitReady(view, id);
  await view.locator(".xterm-helper-textarea").focus();
  await view.page().keyboard.type(line);
  await view.page().keyboard.press("Enter");
}

// Terminals a test launched, stopped and removed: DELETE answers removed false until the
// shell has exited, and 404 once the test itself removed it. They leave the Decks too: a Deck
// keeps a removed terminal's tile ("This terminal no longer exists"), and the next file's layout
// then starts with it.
export async function removeTerminals(request: APIRequestContext, ids: readonly string[]) {
  for (const id of ids) {
    await request.post(`/api/terminals/${id}/stop`, { headers });
    const removed = async () => {
      const res = await request.delete(`/api/terminals/${id}`, { headers });
      if (res.status() === 404) return true;
      return ((await res.json()) as { removed?: boolean }).removed;
    };
    await expect
      .poll(removed, { timeout: 8000, message: `terminal ${id}: not removed 8 s after its stop` })
      .toBe(true);
  }
  // A page still open may put one back meanwhile: the poll reads the workspace again.
  const gone = new Set(ids);
  await expect
    .poll(
      async () => {
        const left = (await getWorkspace(request)).decks.flatMap((m) =>
          m.ids.filter((id) => gone.has(id)).map((tile) => ({ deck: m.id, tile })),
        );
        for (const at of left) await workspaceIntent(request, { kind: "remove", ...at });
        return left.length === 0;
      },
      { timeout: 8000, message: `terminals ${ids.join(", ")}: still in a Deck` },
    )
    .toBe(true);
}

// Jira's connection lives in the server's DB, so a server on a data dir of its own (the
// isolated e2e one) has none: only that skips. Any other failure fails, with its body.
export async function skipWithoutJira(request: APIRequestContext) {
  const res = await request.get("/api/tickets");
  const body = await res.text();
  test.skip(
    res.status() === 401 && body.includes('"reconnect_required"'),
    "Jira is not connected on this server (the connection lives in its own DB)",
  );
  expect(res.ok(), `GET /api/tickets: ${res.status()} ${body.slice(0, 200)}`).toBe(true);
}

// No horizontal page scroll, and no control cut off by the viewport, by a clipping
// ancestor (a column with overflow hidden) or by its own text overflowing. Polled: right after
// a resize the Deck still has the old width's tiles for a frame before it lays them out again.
export async function noClippedControls(page: Page) {
  const overflow = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  await expect.poll(overflow, { message: "no horizontal page scroll" }).toBeLessThanOrEqual(0);
  const clipped = () =>
    page.evaluate(() => {
      const out: string[] = [];
      const visible = (el: Element) => (el as HTMLElement).offsetParent !== null;
      for (const el of document.querySelectorAll("button, a.btn, a.btn-ghost, select")) {
        if (!visible(el)) continue;
        const box = el.getBoundingClientRect();
        const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40);
        // In a row that scrolls sideways (the phone's terminal keys) a control is reached by
        // scrolling the row, so the row, not the control, has to fit the viewport. A row that grew
        // instead (a <fieldset> keeps its content's width unless given min-width 0) does not.
        // A row, not any scroller: overflow-y auto computes overflow-x auto too, and a vertical
        // panel must not hide a control wider than it.
        const sideways = (p: Element) => {
          const s = getComputedStyle(p);
          return (
            /auto|scroll/.test(s.overflowX) &&
            /flex/.test(s.display) &&
            s.flexDirection === "row" &&
            s.flexWrap === "nowrap"
          );
        };
        let reach = box;
        let where = "viewport";
        for (let p = el.parentElement; p; p = p.parentElement)
          if (sideways(p)) {
            reach = p.getBoundingClientRect();
            where = "viewport, its scrolling row";
            break;
          }
        if (reach.right > document.documentElement.clientWidth + 0.5)
          out.push(
            `${name}: ${where} (${Math.round(reach.right)} > ${document.documentElement.clientWidth})`,
          );
        if (el.scrollWidth > el.clientWidth + 1) out.push(`${name}: text overflow`);
        for (let p = el.parentElement; p; p = p.parentElement) {
          const overflowX = getComputedStyle(p).overflowX;
          if (overflowX === "visible") continue;
          // A row that scrolls sideways (the phone's terminal keys) reaches every control in it;
          // a vertical scroll panel does not, so it is checked like any other clipping column.
          if (sideways(p)) break;
          const clip = p.getBoundingClientRect();
          if (box.left < clip.left - 0.5 || box.right > clip.right + 0.5)
            out.push(`${name}: ancestor`);
          break;
        }
      }
      return out;
    });
  await expect.poll(clipped, { message: "clipped controls" }).toEqual([]);
}

// No text in each of `boxes` cut off without an ellipsis, or spilling past its box. Text
// counts where an element holds its own words. Where an ancestor (the box included) clips it,
// that ancestor must end in an ellipsis, which a flex or grid box never draws. sr-only words
// (1 px) are left out.
export async function noClippedText(boxes: Locator) {
  const cut = () =>
    boxes.evaluateAll((list) => {
      const out: string[] = [];
      const ellipsis = (el: Element) => {
        const s = getComputedStyle(el);
        return s.textOverflow === "ellipsis" && !/flex|grid/.test(s.display);
      };
      for (const box of list) {
        const edge = box.getBoundingClientRect();
        for (const el of [box, ...box.querySelectorAll("*")]) {
          const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
          const r = el.getBoundingClientRect();
          if (!own || r.width <= 1) continue;
          const name = (el.textContent ?? "").trim().slice(0, 40);
          if (el.scrollWidth > el.clientWidth + 1 && !ellipsis(el))
            out.push(`${name}: cut without an ellipsis`);
          let clip: Element | null = null;
          for (let p = el === box ? null : el.parentElement; p && !clip; p = p.parentElement) {
            if (getComputedStyle(p).overflowX !== "visible") clip = p;
            if (p === box) break;
          }
          if (clip) {
            if (clip.scrollWidth > clip.clientWidth + 1 && !ellipsis(clip))
              out.push(`${name}: cut by its box without an ellipsis`);
          } else if (r.right > edge.right + 0.5 || r.left < edge.left - 0.5)
            out.push(`${name}: past its box`);
        }
      }
      return [...new Set(out)];
    });
  await expect.poll(cut, { message: "clipped text" }).toEqual([]);
}

// The Deck's rail: the Decks over the projects tree, tickets and PRs, one tab at a time.
export const railOf = (page: Page) => page.getByRole("region", { name: "Decks and projects" });

// A tab under the Decks in the rail; its section is the region named after it.
export const railTab = (page: Page, name: "Projects" | "Tickets" | "PRs") =>
  railOf(page)
    .getByRole("group", { name: "Rail sources" })
    .getByRole("button", { name: new RegExp(`^${name}`) });

// The projects tree in the Deck's rail, opened if the rail is closed and its tab shown.
export async function openTree(page: Page) {
  await expect(page.getByRole("heading", { name: "Deck", exact: true })).toBeVisible();
  const rail = railOf(page);
  if (!(await rail.isVisible())) await page.getByRole("button", { name: "Show the rail" }).click();
  const projects = railTab(page, "Projects");
  if ((await projects.getAttribute("aria-pressed")) !== "true") await projects.click();
  // Until /api/projects answers the tree has no repo headings; it reads git for every repo,
  // which under load takes more than an assertion's 5 s.
  await expect(
    rail.getByRole("status", { name: "Loading" }),
    "the projects tree loads",
  ).toHaveCount(0, { timeout: 30_000 });
  return rail;
}

// The rail's sources open on this tab in every page of this context (kept per browser).
export const railShows = (page: Page, tab: "projects" | "tickets" | "prs") =>
  page.addInitScript((t) => localStorage.setItem("aos.rail.source", t), tab);

// The rail's "+" and one of its items: a new Deck, a block's editor or the crew dialog.
export async function railNew(page: Page, item: "Deck" | "Block…" | "Crew…") {
  await page.getByRole("button", { name: "New deck, block or crew" }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

// The open Deck's menu, from a right click on its card in the rail.
export async function deckMenu(page: Page) {
  await page.locator('[data-deck][data-state="active"]').click({ button: "right" });
  return page.getByRole("menu");
}

// A node's row in the Deck's projects tree, by its location.
export const treeRow = (page: Page, node: string) => railOf(page).locator(`[data-node="${node}"]`);

// The tree's data, as the server gives it.
type Repo = { id: string; location: string; main: { path: string; branch: string | null } | null };
export const projectsOf = async (page: Page) =>
  (await (await page.request.get("/api/projects")).json()) as {
    repos: Repo[];
    app: { location: string; label: string };
  };

// A repo's main row is named as the tree names it (`mainLabel`): the repo, then its branch.
export const mainName = (r: Repo) => `${r.id}/${r.main?.branch ?? "main"}`;

// A repo's heading unfolded, so its main row and worktrees show (headings start folded).
export async function unfoldRepo(page: Page, id: string) {
  const head = treeRow(page, `repo-group:${id}`);
  await expect(head).toBeVisible();
  const unfold = head.getByRole("button", { name: `Expand ${id}`, exact: true });
  if (await unfold.count()) await unfold.click();
}

// The app's own node, in sight: its row and its name in the tree's labels. Once Agentic OS
// is listed as a repo it is that repo's main row; otherwise its own folder.
// A configured repo's main row, its heading unfolded.
export async function repoNode(page: Page, location: string) {
  const p = await projectsOf(page);
  const repo = p.repos.find((r) => r.location === location);
  if (!repo) throw new Error(`no repo at ${location} in the config`);
  await unfoldRepo(page, repo.id);
  return { repo, location, name: mainName(repo), row: treeRow(page, location) };
}

export async function appNode(page: Page) {
  const p = await projectsOf(page);
  const own = p.repos.find((r) => r.location === p.app.location);
  if (own) await unfoldRepo(page, own.id);
  return {
    location: p.app.location,
    name: own ? mainName(own) : p.app.label,
    row: treeRow(page, p.app.location),
  };
}

// What the bar over the tree can open; it names each by these words.
export type Tool = "Shell" | "Claude" | "Local Claude" | "Codex" | "Grok" | "Git" | "Code";

// A tool for a row: the row marked by its name, then the bar's button for that tool there.
export async function rowPlus(page: Page, node: string, label: string, tool: Tool) {
  const mark = treeRow(page, node).getByRole("button", { name: `Mark ${label}`, exact: true });
  await mark.click();
  await expect(mark).toHaveAttribute("aria-pressed", "true");
  return railOf(page)
    .getByRole("group", { name: "Open in the marked row" })
    .getByRole("button", { name: `${tool} in ${label}`, exact: true });
}

// A row's own commands: the line under it that the pointer on the row shows.
export async function rowActions(page: Page, node: string, label: string) {
  await treeRow(page, node).hover();
  const strip = railOf(page).getByRole("group", { name: `Actions of ${label}`, exact: true });
  await expect(strip).toBeVisible();
  return strip;
}

// What a row's "⋯" opens under it.
export async function rowMore(page: Page, node: string, label: string) {
  const name = `More actions on ${label}`;
  await treeRow(page, node).getByRole("button", { name }).click();
  return railOf(page).getByRole("group", { name });
}

// Moves the active row with the arrows until it is the option whose text starts with `name`,
// once the lists it comes from have loaded.
export async function pick(page: Page, dialog: Locator, name: string) {
  const options = dialog.getByRole("option");
  const index = async () =>
    (
      await options.evaluateAll((els) =>
        els.map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim()),
      )
    ).findIndex((n) => n.startsWith(name));
  await expect.poll(index, { message: name }).toBeGreaterThanOrEqual(0);
  const at = await index();
  for (let i = 0; i < at; i++) await page.keyboard.press("ArrowDown");
  await expect(options.nth(at)).toHaveAttribute("aria-selected", "true");
}

// The pages with a bar of their own, which the app's top bar holds right of the main menu.
export const PAGE_BARS = [
  { to: "/", title: "Home" },
  { to: "/terminals", title: "Deck" },
  { to: "/agents", title: "Agents" },
  { to: "/usage", title: "Usage" },
  { to: "/health", title: "Health" },
  { to: "/observe", title: "Observe" },
  { to: "/tickets", title: "Tickets" },
  { to: "/docs", title: "Notes" },
];

// Takes a terminal's tile off the grid and leaves it running: ⌘K's "Remove … (keeps running)"
// on the last touched tile, as the header's × closes the terminal for good.
export async function keepOffGrid(page: Page, tile: Locator) {
  await tile.locator(".tile-num").focus();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "Search", exact: true });
  await expect(palette.getByRole("combobox")).toBeFocused();
  await page.keyboard.type("keeps running");
  await palette.getByRole("option", { name: /from the grid \(keeps running\)/ }).click();
  await expect(palette).toHaveCount(0);
}

// The system dialogs from their doors in the status bar: the Mac block, or a subscription.
export async function openSystemDialog(page: Page, view: "Subscriptions" | "Computer") {
  if (view === "Computer") await page.getByRole("button", { name: /^Mac ·/ }).click();
  else await page.getByRole("list", { name: "Subscriptions" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog", { name: "System" });
  // The machine's tab is named after it, as the bar names it.
  const tab = view === "Computer" ? "Mac" : view;
  await expect(dialog.getByRole("button", { name: tab, exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  return dialog;
}

// Dark screenshots of the page at each width into `dir`, each checked for clipped controls;
// the page goes back to 1280 px after.
export async function shoot(page: Page, dir: string, name: string, widths = [1280, 390]) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    await noClippedControls(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: `${dir}/${name}-${width}-dark.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}
