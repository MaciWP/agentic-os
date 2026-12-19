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

// Only against e2e:isolated's server (AOS_E2E_URL): the run removes every terminal it finds.
test.skip(
  !process.env.AOS_README_SHOTS || !process.env.AOS_E2E_URL,
  "README screenshots run only with AOS_README_SHOTS=1 under e2e:isolated",
);

test.use({ colorScheme: "dark", viewport: { width: 1600, height: 1000 } });

const ids: string[] = [];

test.afterAll(async ({ request }) => {
  await removeTerminals(request, ids);
});

test("README screenshots", async ({ page, request }) => {
  // Terminals earlier runs left in the throwaway server would fill the rail and the palette.
  const listed = (await (await request.get("/api/terminals")).json()) as {
    terminals: { id: string }[];
  };
  await removeTerminals(
    request,
    listed.terminals.map((t) => t.id),
  );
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

  // The reader: a third shell stands in for a Claude, with a conversation and a question the
  // spec writes here, so no real transcript reaches the image.
  const res = await request.post("/api/terminals", {
    headers,
    data: { harness: "shell", location: app.location },
  });
  expect(res.ok()).toBe(true);
  const agent = ((await res.json()) as { terminal: { id: string } }).terminal.id;
  ids.push(agent);
  const ask = {
    kind: "question",
    id: "ask-1",
    key: "palette",
    questions: [
      {
        question: "Wait for the transition in the test, or skip it under automation?",
        header: "Fix",
        multiSelect: false,
        options: [
          { label: "Wait in the test", description: "The app stays as it is" },
          { label: "Skip it", description: "One branch more in the grid" },
        ],
      },
    ],
  };
  await page.route("**/api/terminals", async (route) => {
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
            : t,
        ),
      },
    });
  });
  await page.route(new RegExp(`/api/agents/${agent}/conversation`), (route) =>
    route.fulfill({
      json: {
        messages: [
          {
            role: "user",
            text: "The grid test fails: the palette stays open after a click on its backdrop.",
            at: "2026-12-19T09:00:00.000Z",
          },
          {
            role: "assistant",
            text: "The maximize starts a view transition, and while it runs a click lands on the page's root, not on the dialog.",
            at: "2026-12-19T09:01:10.000Z",
            steps: [
              { type: "thinking" },
              { type: "tool", name: "Read", summary: "e2e/grid.e2e.ts", state: "ok" },
              { type: "tool", name: "Grep", summary: "startViewTransition", state: "ok" },
              {
                type: "tool",
                name: "Read",
                summary: "web/features/terminals/grid.tsx",
                state: "ok",
              },
              {
                type: "text",
                text: "The maximize starts a view transition, and while it runs a click lands on the page's root, not on the dialog.",
              },
            ],
          },
        ],
      },
    }),
  );
  await page.goto(`/terminals?ids=${agent}`);
  const reader = page.locator(`[data-terminal-id="${agent}"]`);
  await reader.getByRole("button", { name: "Read the conversation" }).click();
  await expect(reader.getByRole("region", { name: "Claude asks", exact: true })).toBeVisible();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: `${OUT}/reader.png` });
});
