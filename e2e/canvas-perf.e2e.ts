import { expect, test } from "@playwright/test";
import { addDeck, origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// The Canvas full of terminals stays smooth: moving and zooming it blocks the main thread for
// no long task, and a card no one opened reads no screen. 18 real shells in three full Decks:
// the server runs at most 20 of the user's (MAX_RUNNING), and a Deck holds six. Runs under e2e:isolated.
const headers = { origin, "content-type": "application/json" };
const N = 18;
const ids: string[] = [];

// Counts how many times a card was drawn again, through the hook React DevTools uses. A memo
// component that bails out keeps its props object (React hands the old one back), and a stale
// fiber nobody visited keeps it too; a card drawn again gets a new one. A redraw for new data
// (the server reported a change, a place name loaded) is not counted: only one whose props
// carry the same data, which memo should have skipped. Callbacks are not data, so a new one on
// every camera tick counts, as does an object rebuilt with the same content. Counts only while __countOn is set, so the
// walk adds nothing to the long-task measure. A card is found by its button's data-card, then
// up to the first function component: Card.
function countCardRenders() {
  const w = window as unknown as {
    __cardRenders: number;
    __cardRenderIds: string[];
    __countOn: boolean;
    __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown;
  };
  w.__cardRenders = 0;
  w.__cardRenderIds = [];
  type Fiber = {
    tag: number;
    memoizedProps: Record<string, unknown> | null;
    child: Fiber | null;
    sibling: Fiber | null;
    return: Fiber | null;
  };
  const last = new Map<string, unknown>();
  const data = (props: unknown) =>
    JSON.stringify(props, (_k, v) => (typeof v === "function" ? undefined : v));
  const owner = (f: Fiber) => {
    for (let p = f.return; p; p = p.return) if (p.tag === 0 || p.tag === 15) return p;
    return null;
  };
  const walk = (f: Fiber | null) => {
    for (; f; f = f.sibling) {
      const id = f.tag === 5 ? f.memoizedProps?.["data-card"] : undefined;
      const card = typeof id === "string" ? owner(f) : null;
      if (typeof id === "string" && card) {
        const prev = last.get(id) as Record<string, unknown> | undefined;
        const cur = card.memoizedProps;
        if (prev && prev !== cur && data(prev) === data(cur)) {
          w.__cardRenders += 1;
          // Which props came new with the same data: the one memo saw change.
          const changed = Object.keys(cur ?? {}).filter((k) => prev[k] !== cur?.[k]);
          w.__cardRenderIds.push(`${id}:${changed.join(",")}`);
        }
        last.set(id, card.memoizedProps);
      }
      walk(f.child);
    }
  };
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    checkDCE: () => {},
    onScheduleFiberRoot: () => {},
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
    onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
      if (w.__countOn) walk(root.current);
    },
  };
}

test.beforeAll(async ({ request }) => {
  for (let n = 0; n < N; n++) {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: "app" },
    });
    expect(res.ok()).toBe(true);
    ids.push((await res.json()).terminal.id);
  }
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});

test.beforeEach(async ({ request }) => {
  await resetWorkspace(request);
  for (const tile of ids.slice(0, 6))
    await workspaceIntent(request, { kind: "add", deck: "deck-1", tile });
  for (let d = 1; d < 3; d++)
    await addDeck(request, {
      id: `deck-${d + 1}`,
      name: `Deck ${d + 1}`,
      ids: ids.slice(d * 6, d * 6 + 6),
    });
});

test("moving and zooming a full Canvas makes no long task and reads no screen", async ({
  page,
}) => {
  const reads: string[] = [];
  page.on("request", (r) => {
    if (/\/api\/terminals\/[^/]+\/text/.test(r.url())) reads.push(r.url());
  });
  await page.addInitScript(countCardRenders);
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator("[data-card]")).toHaveCount(N);
  const canvas = page.getByRole("region", { name: "Deck canvas" });
  const box = await canvas.boundingBox();
  if (!box) throw new Error("no canvas");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // The page's first key or press unlocks the alert sound (web/chime.ts), once, for about
  // 100 ms: a cost of the first gesture anywhere, not of the Canvas, so it is paid before.
  await page.keyboard.press("Shift");
  await page.waitForTimeout(300);

  await page.evaluate(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(e.duration);
    }).observe({ type: "longtask", buffered: false });
  });
  // About two seconds of panning and zooming with the wheel, as a trackpad sends it.
  for (let i = 0; i < 60; i++) {
    await page.mouse.wheel(i % 2 ? 6 : -6, 8);
    if (i % 10 === 0) {
      await page.keyboard.down("Meta");
      await page.mouse.wheel(0, i % 20 ? 40 : -40);
      await page.keyboard.up("Meta");
    }
    await page.waitForTimeout(30);
  }
  const long = await page.evaluate(() => (window as unknown as { __long: number[] }).__long);
  console.log(`canvas-perf: ${long.length} long tasks ${JSON.stringify(long.map(Math.round))}`);
  expect(long.filter((d) => d > 50)).toEqual([]);

  // Moving the camera, or zooming within one level of detail, draws no card again: each keeps
  // its props (Card is memoised).
  const renders = () =>
    page.evaluate(() => (window as unknown as { __cardRenders: number }).__cardRenders);
  const detail = () => canvas.getAttribute("data-detail");
  await page.evaluate(() => {
    (window as unknown as { __countOn: boolean }).__countOn = true;
  });
  await page.waitForTimeout(500);
  const before = await renders();
  const level = await detail();
  for (let i = 0; i < 20; i++) {
    await page.mouse.wheel(i % 2 ? 10 : -10, i % 2 ? -10 : 10);
    if (i % 5 === 0) {
      await page.keyboard.down("Meta");
      await page.mouse.wheel(0, i % 10 ? 2 : -2);
      await page.keyboard.up("Meta");
    }
    await page.waitForTimeout(20);
  }
  await page.waitForTimeout(200);
  expect(await detail()).toBe(level);
  expect(await renders(), "cards drawn again while the camera moved").toBe(before);

  // Dragging a card draws only that card again, never the others, and makes no long task.
  const moving = page.locator("[data-card]").first();
  const grip = await moving.boundingBox();
  if (!grip) throw new Error("no card");
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 10, grip.y + grip.height / 2, { steps: 2 });
  const dragStart = await renders();
  await page.evaluate(() => {
    (window as unknown as { __long: number[] }).__long.length = 0;
  });
  for (let i = 0; i < 20; i++) {
    await page.mouse.move(grip.x + grip.width / 2 + 10 + i * 6, grip.y + grip.height / 2 + i * 3);
    await page.waitForTimeout(16);
  }
  // The card that moves may draw again with the same place (two pointer moves to one spot).
  const movingId = await moving.getAttribute("data-card");
  const others = await page.evaluate(
    ([from, id]) =>
      (window as unknown as { __cardRenderIds: string[] }).__cardRenderIds
        .slice(from)
        .filter((x) => !x.startsWith(`${id}:`)),
    [dragStart, movingId] as const,
  );
  expect(others, "other cards drawn again during a drag").toEqual([]);
  const dragLong = await page.evaluate(() => (window as unknown as { __long: number[] }).__long);
  expect(dragLong.filter((d) => d > 50)).toEqual([]);
  await page.keyboard.press("Escape");
  await page.mouse.up();

  // With no card opened, nothing reads a terminal's screen.
  reads.length = 0;
  await page.waitForTimeout(10_000);
  expect(reads.length).toBeLessThan(5);
});

test("of five agents asking, each card reads its screen once and only the one in use polls it", async ({
  page,
}) => {
  const askers = new Set(ids.slice(0, 5));
  await page.route("**/api/terminals", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { terminals: Record<string, unknown>[] };
    for (const t of body.terminals) {
      if (!askers.has(t.id as string)) continue;
      t.harness = "claude";
      t.agent = { sessionId: `s-${t.id}`, state: "needs_you", asks: "permission" };
    }
    return route.fulfill({ response: res, json: body });
  });
  const reads: string[] = [];
  await page.route(/\/api\/terminals\/[^/]+\/text$/, (route) => {
    reads.push(route.request().url());
    return route.fulfill({ json: { text: "Allow?", seq: 1, state: "running" } });
  });
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator("[data-card]")).toHaveCount(N);
  const canvas = page.getByRole("region", { name: "Deck canvas" });

  // Close in, the five asking grow into decision cards, each showing its screen.
  for (let n = 0; n < 8; n++) await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(canvas).toHaveAttribute("data-detail", "mid");
  const decisions = page.getByRole("group", { name: /^Decision for you:/ });
  await expect(decisions).toHaveCount(5);
  await expect(decisions.first().locator("pre")).toContainText("Allow?");
  // With none in use, each read its screen once and nothing polls.
  await page.mouse.move(2, 2);
  await page.waitForTimeout(1000);
  reads.length = 0;
  await page.waitForTimeout(3000);
  expect(reads).toEqual([]);
  // The focused card polls its screen once per ASK_POLL_MS (1.5 s); the other four never do.
  await page.locator(`[data-card="${ids[0]}"]`).focus();
  await page.waitForTimeout(1000);
  reads.length = 0;
  await page.waitForTimeout(3000);
  console.log(`canvas-perf: ${reads.length} screen reads in 3 s with 5 asking, one in use`);
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.length).toBeLessThanOrEqual(2 + 1);
  expect(new Set(reads.map((u) => u.split("/").at(-2)))).toEqual(new Set([ids[0]]));

  // Far out, nothing reads a screen.
  for (let n = 0; n < 10; n++) await page.keyboard.press("-");
  await expect(canvas).toHaveAttribute("data-detail", "far");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(page.locator("[data-controls]")).toHaveCount(0);
  await page.waitForTimeout(500);
  reads.length = 0;
  await page.waitForTimeout(3000);
  expect(reads).toEqual([]);
});
