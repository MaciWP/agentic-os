import { expect, type Page, test } from "@playwright/test";
import { origin, removeTerminals, waitReady } from "./helpers.ts";

const headers = { origin, "content-type": "application/json" };

const screenText = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/terminals/${id}/text`)).json()) as { text: string }).text;

// Wheel events over the screen: `steps` of `rows` rows each, in pixels (a trackpad) or in
// lines (a mouse's notch).
const wheel = (page: Page, id: string, steps: number, rows: number, mode: 0 | 1) =>
  page.evaluate(
    ({ id, steps, rows, mode }) => {
      const screen = document.querySelector<HTMLElement>(
        `section[data-terminal-id="${id}"] .xterm-screen`,
      );
      const row = screen?.querySelector(".xterm-rows > div")?.getBoundingClientRect().height;
      if (!screen || !row) throw new Error("no terminal rows");
      const box = screen.getBoundingClientRect();
      // What a real pointer hits there: the layer on top, not necessarily the screen.
      const target = document.elementFromPoint(box.left + 30, box.top + 30) ?? screen;
      for (let i = 0; i < steps; i++)
        target.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: mode === 0 ? rows * row + Math.sign(rows) * 0.01 : rows,
            deltaMode: mode,
            clientX: box.left + 30,
            clientY: box.top + 30,
            bubbles: true,
            cancelable: true,
          }),
        );
    },
    { id, steps, rows, mode },
  );

const reports = (text: string, button = 65) =>
  (text.match(new RegExp(`\\^\\[\\[<${button};\\d+;\\d+M`, "g")) ?? []).length;

test("a program that asked for the wheel gets one report per row of travel", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: "app" },
  });
  const id = (await created.json()).terminal.id as string;
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/terminals?ids=${id}`);
    const tile = page.locator(`section[data-terminal-id="${id}"]`);
    await waitReady(tile, id);
    await tile.locator(".xterm-screen").click();
    // Asks for wheel reports in SGR, as Claude does; the marker shows once the command ran.
    await page.keyboard.type("printf '\\033[?1000h\\033[?1006h'; echo wheel-$((1+1)); cat -v");
    await page.keyboard.press("Enter");
    await expect.poll(() => screenText(page, id)).toContain("wheel-2");
    // The page's xterm has read the request too (the server's copy can be ahead of it).
    await expect(tile.locator(".xterm")).toHaveClass(/enable-mouse-events/);
    // A trackpad: twelve small steps of a quarter row are three rows, so three reports (xterm
    // alone sent none for steps this small: the text stood still, then jumped).
    await wheel(page, id, 12, 0.25, 0);
    await expect.poll(async () => reports(await screenText(page, id))).toBe(3);
    // A mouse's notch of three lines glides over frames and still ends three rows further.
    await wheel(page, id, 1, 3, 1);
    await expect.poll(async () => reports(await screenText(page, id))).toBe(6);
    // One row back up is one report up, with nothing left over from the way down.
    await wheel(page, id, 1, -1, 0);
    await expect.poll(async () => reports(await screenText(page, id), 64)).toBe(1);
    expect(reports(await screenText(page, id))).toBe(6);
  } finally {
    await removeTerminals(request, [id]);
  }
});
