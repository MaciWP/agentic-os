import { expect, type Page, test } from "@playwright/test";

// The system panel lists what the memory guard holds paused and runs it again on "Resume now".
// The list and the resume are faked: the guard only runs on the owner's server and pauses real
// processes; its rules are its unit tests (server/features/machine/guard.test.ts).
type Paused = { key: string; label: string; mb: number; pausedAt: string };

const ONE: Paused = {
  key: "120:2026-12-07T00:00:00.000Z",
  label: "claude 77007a2b: node",
  mb: 703,
  pausedAt: "2026-12-07T01:00:00.000Z",
};
// What a long night short of memory leaves: a renamed terminal, a command with no footprint
// read, several GB, and more rows than the panel is tall.
const MANY: Paused[] = [
  {
    key: "1:a",
    label:
      "Observabilidad · revisión del plan 010 y cierre del crew de noche: chrome-headless-shell",
    mb: 12_480,
    pausedAt: "2026-12-07T01:00:00.000Z",
  },
  { ...ONE, key: "2:a" },
  {
    key: "3:a",
    label: "bun test ./server/features/usage/ingest-worker.test.ts --timeout 20000: bun",
    mb: 0,
    pausedAt: "2026-12-07T01:16:00.000Z",
  },
  ...Array.from({ length: 11 }, (_, i) => ({
    key: `${i + 4}:a`,
    label: `claude ${(0x1a2b3c4d + i).toString(16)}: tsc`,
    mb: 1_180 + i,
    pausedAt: "2026-12-07T01:32:00.000Z",
  })),
];

// The real snapshot with the guard's list in it, and a calm memory level: the Mac that runs
// this may itself be short of memory, and the line would then say that instead.
async function pausedIs(page: Page, list: () => Paused[]) {
  await page.route("**/api/system", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), memory: "ok", paused: list() },
    });
  });
}

test("what the guard paused is listed, and Resume now runs it again", async ({ page }) => {
  let paused = [ONE];
  const resumes: { method: string; type: string | undefined }[] = [];
  await pausedIs(page, () => paused);
  await page.route("**/api/system/memory/resume", (route) => {
    const request = route.request();
    resumes.push({ method: request.method(), type: request.headers()["content-type"] });
    paused = [];
    return route.fulfill({ json: { paused: 0 } });
  });

  await page.goto("/");
  // The PC button says it in words, for who cannot see its mark.
  const system = page.getByRole("button", { name: /^Mac.* · 1 paused until memory eases/ });
  await expect(system).toContainText("1 paused");
  await system.click();
  const section = page
    .getByRole("dialog", { name: "System" })
    .locator("section", { hasText: "Paused: memory" })
    .last();
  await expect(section).toContainText("Paused: memory is short (1)");
  const row = section.getByRole("list", { name: "Paused processes" }).getByRole("listitem");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("claude 77007a2b: node");
  await expect(row).toContainText(/703\sMB · since \d/);

  await section.getByRole("button", { name: "Resume now" }).click();
  await expect(section).toHaveCount(0);
  // One request, as local-guard asks of a mutating route.
  expect(resumes).toEqual([{ method: "POST", type: "application/json" }]);
  await expect(page.getByRole("button", { name: /^Mac ·/ })).not.toContainText("paused");
});

test("a failed resume says so, and a long list stays inside the panel", async ({ page }) => {
  await pausedIs(page, () => MANY);
  await page.route("**/api/system/memory/resume", (route) =>
    route.fulfill({ status: 500, json: { error: "internal" } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: /^Mac.* · 14 paused/ }).click();
  const dialog = page.getByRole("dialog", { name: "System" });
  const section = dialog.locator("section", { hasText: "Paused: memory" }).last();
  const rows = section.getByRole("listitem");
  await expect(rows).toHaveCount(14);
  // A long name wraps whole and never pushes its size out of the panel.
  const edge = await dialog.evaluate((el) => el.getBoundingClientRect().right);
  for (const row of [rows.nth(0), rows.nth(2)]) {
    expect(await row.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(edge);
  }
  await expect(rows.nth(0)).toContainText(/12\.\d\sGB · since \d/);
  await expect(rows.nth(0)).toContainText(MANY[0]?.label ?? "");

  const resume = section.getByRole("button", { name: "Resume now" });
  await resume.scrollIntoViewIfNeeded();
  await resume.click();
  await expect(section).toContainText("Not resumed:");
  await expect(rows).toHaveCount(14);
  await expect(resume).toBeEnabled();
});
