import { expect, type Page, test } from "@playwright/test";
import { noClippedControls, origin } from "./helpers.ts";

const headers = { origin, "content-type": "application/json" };
// No real harness is launched by this suite. The consultation model boundary is a fixture;
// API/runner unit tests cover the durable transition and native pipe adapter separately.
for (const width of [1280, 390])
  test(`consultation approval, cancellation and results at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    let q: Record<string, unknown> | null = null;
    let approved = 0;
    const attempts = ["claude", "codex"].map((harness, i) => ({
      id: `attempt-${i}`,
      participant: { harness, model: `fixture-${harness}` },
      kind: "opinion",
      state: "queued",
      result: null,
      usage: null,
      error: null,
      startedAt: null,
      endedAt: null,
    }));
    await page.route("**/api/coordination**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/capabilities"))
        return route.fulfill({
          json: {
            adapters: ["claude", "codex", "grok"].map((harness) => ({
              harness,
              available: harness !== "grok",
              reason: "Not verified",
            })),
          },
        });
      if (path.endsWith("/consultations") && route.request().method() === "POST") {
        const input = route.request().postDataJSON();
        q = {
          id: "query",
          author: "user",
          createdAt: new Date().toISOString(),
          input,
          contextText: "",
          state: "pending",
          approvedAt: null,
          fingerprint: "abc123",
          snapshot: "/fixture/snapshot",
          source: "/fixture",
          error: null,
          attempts,
        };
        return route.fulfill({ status: 201, json: q });
      }
      if (path.endsWith("/approve")) {
        approved++;
        if (q) {
          q.state = "running";
          q.attempts = attempts.map((a) => ({ ...a, state: "running" }));
        }
        return route.fulfill({ json: q });
      }
      if (path.endsWith("/cancel")) {
        if (q) {
          q.state = "cancelled";
          q.attempts = attempts.map((a, i) => ({
            ...a,
            state: i === 0 ? "succeeded" : "cancelled",
            result: i === 0 ? "The API needs request validation." : null,
          }));
        }
        return route.fulfill({ json: q });
      }
      if (path.endsWith("/consultations/query")) return route.fulfill({ json: q });
      return route.fulfill({
        json: {
          revision: approved,
          messages: [],
          reservations: [],
          agents: [],
          audit: [],
          consultations: q ? [{ ...q, prompt: (q.input as { prompt: string }).prompt }] : [],
        },
      });
    });
    await page.goto(`${origin}/agents?s=consultations`);
    await expect(
      page.getByRole("navigation", { name: "Agents sections" }).locator('[aria-current="page"]'),
    ).toHaveCount(1);
    await page.getByRole("button", { name: "New consultation" }).click();
    const project = page.getByRole("combobox", { name: "Project", exact: true });
    await expect(project.locator("option").nth(1)).toBeAttached();
    await project.selectOption({ index: 1 });
    await page.getByLabel("Question", { exact: true }).fill("Review the API");
    await page.getByLabel("Model for Claude").fill("fixture-claude");
    await page.getByLabel("Model for Codex").fill("fixture-codex");
    await page.getByRole("button", { name: "Prepare batch", exact: true }).click();
    await expect(page.getByRole("button", { name: "Approve and launch 2 answers" })).toBeVisible();
    expect(approved).toBe(0);
    await noClippedControls(page);
    await page.screenshot({ path: `data/evidence/coordination/approval-${width}.png` });
    await page.getByRole("button", { name: "Approve and launch 2 answers" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => approved).toBe(1);
    await page.getByRole("button", { name: "Cancel consultation" }).click();
    await expect(page.getByText("The API needs request validation.")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Prepare synthesis", exact: true }),
    ).toBeVisible();
    await noClippedControls(page);
  });

test("real isolated API reservation appears in Agents and releases with confirmation", async ({
  page,
  request,
}) => {
  const terminals = await (await request.get("/api/terminals")).json();
  const location = terminals.locations.find((l: { id: string }) => l.id.startsWith("repo:"))?.id;
  expect(location).toBeTruthy();
  const acquired = await request.post("/api/coordination/reservations", {
    headers,
    data: {
      location,
      paths: [`aos-e2e-${crypto.randomUUID()}.ts`],
      reason: "Coordination browser test",
    },
  });
  expect(acquired.ok()).toBe(true);
  const [reservation] = await acquired.json();
  try {
    await page.goto(`${origin}/agents?s=reservations`);
    // The list shows the path under its project; the release history may name it too, so the
    // row is found by its own button.
    const name = reservation.path.split("/").at(-1);
    const release = page.getByRole("button", { name: `Release ${name} in `, exact: false });
    await expect(release).toBeVisible();
    await release.click();
    const dialog = page.getByRole("dialog", { name: "Release" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Release", exact: true }).click();
    await expect(release).toHaveCount(0);
    await expect(page.locator("summary", { hasText: "History" })).toBeVisible();
  } finally {
    await request.delete(`/api/coordination/reservations/${reservation.id}`, { headers, data: {} });
  }
});

// A coordination API in the page alone: DELETEs drop rows (or fail, for the ids in `failing`)
// and are recorded, so the bulk releases are checked without touching real reservations.
async function bulkFixture(
  page: Page,
  rows: [id: string, status: string, root?: string][],
  failing: string[] = [],
) {
  const at = new Date().toISOString();
  let reservations = rows.map(([id, status, root = "/fixture"]) => ({
    id,
    owner: `agent-${id}`,
    generation: at,
    root,
    path: `${root}/src/${id}.ts`,
    reason: "Fixture",
    status,
    createdAt: at,
  }));
  const deleted: string[] = [];
  await page.route("**/api/coordination**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "DELETE") {
      const id = path.split("/").at(-1) ?? "";
      if (failing.includes(id))
        return route.fulfill({
          status: 500,
          json: { error: "internal", detail: "Fixture failure" },
        });
      deleted.push(id);
      reservations = reservations.filter((r) => r.id !== id);
      return route.fulfill({ json: { released: true } });
    }
    return route.fulfill({
      json: {
        revision: deleted.length,
        messages: [],
        reservations,
        agents: [],
        audit: [],
        consultations: [],
      },
    });
  });
  await page.goto(`${origin}/agents?s=reservations`);
  return () => deleted.toSorted();
}

test("release all orphaned frees every orphaned reservation and keeps the active ones", async ({
  page,
}) => {
  const deleted = await bulkFixture(page, [
    ["gone-1", "orphaned"],
    ["gone-2", "orphaned"],
    ["live", "active"],
  ]);
  await page.getByRole("button", { name: "Release all orphaned" }).click();
  const dialog = page.getByRole("dialog", { name: "Release all orphaned" });
  await expect(dialog).toContainText("Release the 2 orphaned reservations?");
  await dialog.getByRole("button", { name: "Release", exact: true }).click();
  await expect.poll(deleted).toEqual(["gone-1", "gone-2"]);
  await expect(page.getByRole("button", { name: "Release all orphaned" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Release src\/live\.ts in / })).toBeVisible();
});

for (const width of [1280, 390])
  test(`release all in a project frees only that project's reservations at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const deleted = await bulkFixture(page, [
      ["a-1", "active", "/alpha"],
      ["a-2", "orphaned", "/alpha"],
      ["b-1", "active", "/beta"],
    ]);
    const project = page.getByRole("button", { name: "Release all in alpha" });
    // Measured once the list is drawn, so the check sees the bulk buttons.
    await expect(project).toBeVisible();
    await noClippedControls(page);
    await project.click();
    const dialog = page.getByRole("dialog", { name: "Release all in alpha" });
    await expect(dialog).toContainText(
      "Release the 2 reservations? One belongs to a live session, which loses its lock.",
    );
    await dialog.getByRole("button", { name: "Release", exact: true }).click();
    await expect.poll(deleted).toEqual(["a-1", "a-2"]);
    await expect(page.getByRole("button", { name: /^Release src\/b-1\.ts in / })).toBeVisible();
    // One project left: the header's "Release all" stands for it.
    await expect(page.getByRole("button", { name: "Release all in beta" })).toHaveCount(0);
  });

test("release all frees active reservations too, and a failed one is reported", async ({
  page,
}) => {
  const deleted = await bulkFixture(
    page,
    [
      ["live-1", "active"],
      ["live-2", "active"],
      ["stuck", "orphaned"],
    ],
    ["stuck"],
  );
  await page.getByRole("button", { name: "Release all", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Release all" });
  await expect(dialog).toContainText(
    "Release the 3 reservations? 2 belong to live sessions, which lose their locks.",
  );
  await dialog.getByRole("button", { name: "Release", exact: true }).click();
  await expect.poll(deleted).toEqual(["live-1", "live-2"]);
  await expect(
    page.getByRole("alert").filter({ hasText: "Could not release 1 of the 3 reservations" }),
  ).toContainText("Fixture failure");
  await expect(page.getByRole("button", { name: /^Release src\/stuck\.ts in / })).toBeVisible();
});
