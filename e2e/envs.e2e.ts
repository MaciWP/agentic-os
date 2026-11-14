import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { throwawayParent } from "./fixture.ts";
import {
  currentDeck,
  noClippedControls,
  openTree,
  origin,
  removeTerminals,
  rowActions,
} from "./helpers.ts";

// Runs env commands, so only against a fake provider: the profile under test points envs.bin
// at AOS_E2E_ENVS_FIXTURE/envcli, a script under the system temp folder that lists the envs
// fake-a and fake-b; answers `shared status --json`, `proxy status --json` and
// `remove <env> --dry-run --json` (nothing to lose) with JSON; and for any other command
// prints "FAKE-ENV <args>", appends its args to calls.txt and waits while a file "hold" exists.
const FIXTURE = process.env.AOS_E2E_ENVS_FIXTURE;
const EVIDENCE = "data/evidence/w5";

type Terminal = { id: string; state: string; env: string | null; action?: string };
type Job = { id: string; state: string; output: string };

async function shoot(page: Page, name: string, widths = [1280, 390]) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    await noClippedControls(page);
    for (const scheme of ["dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({ path: `${EVIDENCE}/${name}-${width}-${scheme}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.describe("env commands", () => {
  test.skip(!FIXTURE, "needs AOS_E2E_ENVS_FIXTURE and a profile whose envs.bin is its envcli");
  const dir = FIXTURE ?? "";
  const calls = join(dir, "calls.txt");
  const hold = join(dir, "hold");
  const called = () => (existsSync(calls) ? readFileSync(calls, "utf8") : "");
  const headers = { origin, "content-type": "application/json" };

  test.beforeAll(async ({ request }) => {
    throwawayParent(join(dir, "root"));
    rmSync(calls, { force: true });
    rmSync(hold, { force: true });
    // The provider must be the fake one before anything runs: its envs, then its sentinel
    // from the check-up. A profile pointing at a real provider stops the suite here.
    const p = (await (await request.get("/api/projects")).json()) as {
      envs: { items: { name: string }[]; error: string | null };
    };
    expect(p.envs.error).toBeNull();
    expect(p.envs.items.map((e) => e.name).sort(), "the fake provider's envs").toEqual([
      "fake-a",
      "fake-b",
    ]);
    const res = await request.post("/api/envs/jobs", { headers, data: { action: "doctor" } });
    expect(res.status()).toBe(201);
    const { job } = (await res.json()) as { job: Job };
    await expect
      .poll(
        async () =>
          ((await (await request.get(`/api/envs/jobs/${job.id}`)).json()) as { job: Job }).job
            .output,
      )
      .toContain("FAKE-ENV doctor");
  });

  test.afterAll(async ({ request }) => {
    rmSync(hold, { force: true });
    // The logs terminals this suite opened.
    const { terminals } = (await (await request.get("/api/terminals")).json()) as {
      terminals: Terminal[];
    };
    await removeTerminals(
      request,
      terminals.filter((x) => x.action).map((t) => t.id),
    );
  });

  test("an env's command runs without a terminal; its output opens as a tile", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/terminals?node=env:fake-a");
    await (await rowActions(page, "env:fake-a", "fake-a"))
      .getByRole("button", { name: "Start fake-a" })
      .click();

    // No terminal: the env's output tile.
    await expect.poll(async () => (await currentDeck(page))?.ids).toContain("job:fake-a");
    const tile = page.getByRole("region", { name: "Output of fake-a" });
    const result = tile.getByLabel("Result: Start fake-a");
    await expect(result).toContainText("FAKE-ENV start fake-a");
    await expect(result).toContainText("finished");
    await shoot(page, "env");
    await expect(page.locator(".xterm-rows")).toHaveCount(0);
    expect(called()).toContain("start fake-a\n");
  });

  test("the logs, which never end, open a terminal", async ({ page }) => {
    await page.goto("/terminals?node=env:fake-a");
    await (await rowActions(page, "env:fake-a", "fake-a"))
      .getByRole("button", { name: "Logs fake-a" })
      .click();
    await expect.poll(async () => (await currentDeck(page))?.ids.length ?? 0).toBeGreaterThan(0);
    await expect(page.locator(".xterm-rows")).toContainText("FAKE-ENV logs fake-a --follow");
  });

  test("removing a clean env takes two steps: Delete? then a ticked last call", async ({
    page,
  }) => {
    await page.goto("/terminals?node=env:fake-b");
    const bin = (await rowActions(page, "env:fake-b", "fake-b")).getByRole("button", {
      name: "Delete environment…",
    });
    const dialog = page.getByRole("dialog", { name: "Delete fake-b" });
    // From the keyboard, Esc gives the focus back to the bin: its strip stays shown meanwhile.
    await bin.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(bin).toBeFocused();
    await bin.click();
    await expect(dialog).toContainText("Step 1 of 2");
    // The bin lives in a strip that hides when the row loses hover; the open modal must not
    // hide with it, or the page stays inert behind an invisible dialog.
    await page
      .getByRole("group", { name: "Actions of fake-b" })
      .evaluate((el) => el.setAttribute("style", "display: none"));
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Yes, continue" }).click();
    const form = dialog.getByRole("form", { name: "Delete environment" });
    await expect(dialog).toContainText("Step 2 of 2 · Last warning");
    await expect(form).toContainText("No work is lost");
    const submit = form.getByRole("button", { name: "Delete fake-b" });
    await expect(submit).toBeDisabled();
    await form.getByRole("checkbox", { name: "Yes, delete fake-b" }).check();
    await expect(submit).toBeEnabled();
    // Below md the rail, and the modal it opened, are not mounted.
    await shoot(page, "remove", [1280]);
    await submit.click();

    // The remove's output opens as a tile, and stays once the env is gone.
    await expect(dialog).toBeHidden();
    await expect(
      page
        .getByRole("region", { name: "Output of fake-b" })
        .getByLabel("Result: Delete environment fake-b"),
    ).toContainText("FAKE-ENV remove fake-b --yes");
    expect(called()).toContain("remove fake-b --yes\n");
  });

  test("a new env from a ticket key shows the create's progress", async ({ page }) => {
    await page.goto("/terminals");
    const rail = await openTree(page);
    await rail.getByRole("button", { name: "New environment", exact: true }).click();
    const pane = page.getByRole("dialog", { name: "New environment" });
    const form = pane.getByRole("form", { name: "New environment" });
    const create = form.getByRole("button", { name: "Create environment" });
    await expect(create).toBeDisabled();
    await form.getByRole("textbox", { name: "Ticket (branch feature/<key>)" }).fill("abc-123");
    await expect(form.getByRole("textbox", { name: "Name" })).toHaveValue("abc-123");
    await form.getByRole("checkbox", { name: "frontend" }).uncheck();
    await create.click();

    await expect(pane.getByLabel("Result: Create environment abc-123")).toContainText(
      "FAKE-ENV create abc-123",
    );
    await shoot(page, "envs");
    expect(called()).toContain(
      "create abc-123 --repos backend --branch feature/ABC-123 --new --yes\n",
    );
  });

  test("the general status and the check-up show in the Diagnostics modal", async ({ page }) => {
    await page.goto("/terminals");
    const rail = await openTree(page);
    await rail.getByRole("button", { name: "Diagnostics", exact: true }).click();
    const pane = page.getByRole("dialog", { name: "Diagnostics" });
    const status = pane.getByRole("region", { name: "Overall status" });
    await expect(status).toContainText("Shared services");
    await expect(status).toContainText("Proxy HTTPS");
    await expect(status).toContainText("fake-a");
    const check = pane.getByRole("region", { name: "Check-up" });
    await check.getByRole("button", { name: "Check" }).click();
    await expect(check.getByLabel("Result: Diagnosis")).toContainText("FAKE-ENV doctor");
  });

  test("a second command on a busy env is refused, from the panel or a terminal", async ({
    page,
    request,
  }) => {
    writeFileSync(hold, "");
    await page.goto("/terminals?node=env:fake-a");
    const more = await rowActions(page, "env:fake-a", "fake-a");
    await more.getByRole("button", { name: "Update fake-a" }).click();
    const pane = page.getByRole("region", { name: "Output of fake-a" });
    await expect(pane.getByLabel("Result: Update fake-a")).toContainText("running");
    // Busy: the row's command and the menu's wait.
    await expect(more.getByRole("button", { name: /^(Start|Stop) fake-a$/ })).toBeDisabled();
    await expect(more.getByRole("button", { name: "Delete environment…" })).toBeDisabled();

    const job = await request.post("/api/envs/jobs", {
      headers,
      data: { action: "stop", name: "fake-a" },
    });
    expect(job.status()).toBe(400);
    expect(((await job.json()) as { detail: string }).detail).toBe(
      "env fake-a is busy with update",
    );
    // A command opened in a terminal waits for the job too.
    const run = await request.post("/api/envs/run", {
      headers,
      data: { action: "start", name: "fake-a" },
    });
    expect(run.status()).toBe(400);
    expect(called()).not.toContain("stop fake-a\n");
    rmSync(hold, { force: true });
    await expect(pane.getByLabel("Result: Update fake-a")).toContainText("finished");
  });
});
