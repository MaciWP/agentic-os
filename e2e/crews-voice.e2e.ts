import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { WorkspaceSnapshot } from "../shared/workspace.ts";

// Dictation into the crew room's box, end to end: Chromium's fake microphone plays the synthetic
// phrase of voice.e2e.ts, the Dictate button records it, the local model transcribes it and the
// text lands after what the box holds, never posted. The crew is a fixture: no agent starts.
test.use({
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${resolve("e2e/fixtures/voz.wav")}`,
    ],
  },
});

test("the room's microphone dictates into its box, after the draft", async ({ page }) => {
  const voice = (await (await page.request.get("/api/voice")).json()) as { configured: boolean };
  test.skip(!voice.configured, "voice.model is not in config.json");
  // The first dictation may load the model (a few seconds) before it transcribes.
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const posted: unknown[] = [];
  await page.route("**/api/workspace", (route) =>
    route.fulfill({
      json: {
        revision: 1,
        decks: [{ id: "e2e-voice", name: "Voice crew", ids: ["room:e2e-voice"] }],
        blocks: [],
      } satisfies WorkspaceSnapshot,
    }),
  );
  await page.route(/\/api\/crews(\?.*)?$/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: [{ id: "e2e-voice", name: "Voice crew", waiting: 0, terminals: [] }],
        })
      : route.fallback(),
  );
  await page.route(/\/api\/crews\/e2e-voice(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        id: "e2e-voice",
        name: "Voice crew",
        purpose: "Check the guide",
        location: "app",
        createdAt: "2026-11-17T08:00:00.000Z",
        stoppedAt: null,
        status: "running",
        waiting: 0,
        members: [],
        posts: [],
      },
    }),
  );
  await page.route(/\/api\/crews\/e2e-voice\/posts$/, (route) => {
    posted.push(route.request().postDataJSON());
    return route.fulfill({ status: 500, json: { error: "no post expected" } });
  });

  await page.goto("/terminals?deck=e2e-voice");
  const box = page.getByRole("textbox", { name: "Post in the room" });
  await box.fill("@all");
  // The phrase lasts 3.9 s; a longer recording hears it whole at least once.
  await page.getByRole("button", { name: "Dictate" }).click();
  const stop = page.getByRole("button", { name: "Stop dictation" });
  await expect(stop).toBeVisible();
  await page.waitForTimeout(4500);
  await stop.click();
  await expect(box).toHaveValue(/^@all hola mundo/i, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Dictate" })).toBeVisible();
  expect(posted).toEqual([]);
});
