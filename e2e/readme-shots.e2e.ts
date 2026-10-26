import { expect, test } from "@playwright/test";
import {
  getWorkspace,
  origin,
  projectsOf,
  removeTerminals,
  resetWorkspace,
  typeIn,
  workspaceIntent,
} from "./helpers.ts";

// The README's screenshots, taken only when asked: AOS_README_SHOTS=1 bun run e2e:isolated
// e2e/readme-shots.e2e.ts --project main, with AOS_E2E_CONFIG naming a config that lists
// public repos only. The pages read the user's agent transcripts, so look at every image
// before it is committed. Shells at the app's checkout are launched and removed again.
const OUT = "docs/images";
const headers = { origin, "content-type": "application/json" };

test.skip(!process.env.AOS_README_SHOTS, "README screenshots run only with AOS_README_SHOTS=1");

test.use({ colorScheme: "dark", viewport: { width: 1600, height: 1000 } });

const ids: string[] = [];

test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});

test("README screenshots", async ({ page, request }) => {
  await resetWorkspace(request);
  const { app } = await projectsOf(page);
  for (let i = 0; i < 2; i++) {
    const res = await request.post("/api/terminals", {
      headers,
      data: { harness: "shell", location: app.location },
    });
    expect(res.ok()).toBe(true);
    ids.push(((await res.json()) as { terminal: { id: string } }).terminal.id);
  }
  const deck = (await getWorkspace(request)).decks[0]?.id ?? "deck-1";
  const code = `code:${encodeURIComponent(app.location)}`;
  const git = `git:${encodeURIComponent(app.location)}`;
  for (const tile of [...ids, code, git])
    await workspaceIntent(request, { kind: "add", deck, tile });

  await page.goto("/terminals");
  // A neutral prompt: the login shell's own one names the user and the machine.
  const commands = ["git log --oneline -12", "ls"];
  for (const [i, id] of ids.entries()) {
    const view = page.locator(`[data-terminal-id="${id}"]`);
    await typeIn(view, `PS1='agentic-os %# '; clear; ${commands[i]}`, id);
  }
  const tile = page.getByRole("region", { name: /^Code of / });
  await tile.locator('[data-path="server"]').click();
  await tile.locator('[data-path="server/app.ts"]').click();
  await expect(tile.locator("[data-code-editor] .view-lines")).toContainText("import");
  await page.waitForTimeout(1000);
  await page.screenshot({ path: `${OUT}/deck.png` });

  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.screenshot({ path: `${OUT}/palette.png` });
  await page.keyboard.press("Escape");
});
