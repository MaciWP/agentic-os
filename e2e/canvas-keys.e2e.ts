import { expect, type Page, test } from "@playwright/test";
import { origin, removeTerminals, resetWorkspace, workspaceIntent } from "./helpers.ts";

// What is typed or selected in a field on the Canvas stays the field's: dragging inside it
// does not move the camera, and "+" or "-" typed there do not zoom. The Canvas has no field of
// its own yet (they come with the operable cards), so the test puts one beside a card, where
// they will live. Runs under e2e:isolated.
const headers = { origin, "content-type": "application/json" };
const ids: string[] = [];

test.beforeAll(async ({ request }) => {
  const res = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  expect(res.ok()).toBe(true);
  ids.push((await res.json()).terminal.id);
});
test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});
test.beforeEach(async ({ request }) => {
  await resetWorkspace(request);
  await workspaceIntent(request, { kind: "add", deck: "deck-1", tile: ids[0] ?? "" });
});

// The camera, as the canvas's transform says it.
const cameraOf = (page: Page) =>
  page.locator('section[aria-label="Deck canvas"] > div').first().getAttribute("style");

test("dragging or typing inside a field on the Canvas leaves the camera alone", async ({
  page,
}) => {
  await page.goto("/terminals?deck=deck-1&view=canvas");
  await expect(page.locator("[data-card]")).toHaveCount(1);
  // A textarea and a contenteditable beside the card's button, inside its wrapper.
  await page.evaluate(() => {
    const wrap = document.querySelector("[data-card]")?.parentElement;
    if (!wrap) throw new Error("no card");
    for (const html of [
      '<textarea data-test="field" style="position:absolute;left:4px;top:4px;width:200px;height:40px;z-index:5">some text</textarea>',
      '<div contenteditable data-test="editable" style="position:absolute;left:4px;top:60px;width:200px;height:40px;z-index:5;background:white">edit me</div>',
    ])
      wrap.insertAdjacentHTML("beforeend", html);
  });
  // An untouched camera stays fitted to the Canvas's size, and the status bar can still grow a
  // row when a late answer lands (a worker that does not answer holds /api/machines 2 s): ⇧0 at
  // 1:1 makes it the user's camera where it is, so only a pan or a zoom can move it now.
  await page.locator("[data-card]").focus();
  await page.keyboard.press("Shift+Digit0");
  const before = await cameraOf(page);

  for (const name of ["field", "editable"]) {
    const box = await page.locator(`[data-test="${name}"]`).boundingBox();
    if (!box) throw new Error(`no ${name}`);
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + 30, { steps: 5 });
    await page.mouse.up();
    expect(await cameraOf(page), `drag in ${name}`).toBe(before);
  }

  await page.locator('[data-test="field"]').focus();
  await page.keyboard.type("+-=");
  await expect(page.locator('[data-test="field"]')).toHaveValue(/\+-=$/);
  expect(await cameraOf(page)).toBe(before);

  // Outside a field the keys still zoom.
  await page.locator("[data-card]").focus();
  await page.keyboard.press("+");
  await expect.poll(() => cameraOf(page)).not.toBe(before);
});
