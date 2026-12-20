import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { openSystemDialog, origin, removeTerminals } from "./helpers.ts";

const run = promisify(execFile);

// The status bar's system groups and the sleep guard: a running shell shows in the PC dialog, and the server holds a caffeinate exactly while the shell runs. Only meant
// for the isolated server (scripts/e2e-isolated.ts), whose PTY host starts with no terminals.

// The pid listening on the server's port, then the caffeinate processes it started.
async function serverCaffeinates(): Promise<string[]> {
  const port = new URL(origin).port;
  const { stdout: pid } = await run("/usr/sbin/lsof", [
    "-nP",
    `-iTCP:${port}`,
    "-sTCP:LISTEN",
    "-t",
  ]);
  const { stdout } = await run("/bin/ps", ["-A", "-o", "ppid=,command="]);
  return stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith(`${pid.trim()} `) && l.includes("caffeinate"));
}

test("a running shell shows in the PC dialog and keeps the Mac awake until it stops", async ({
  page,
}) => {
  const api = (path: string, method = "POST", data: unknown = {}) =>
    page.request.fetch(path, {
      method,
      headers: { origin, "content-type": "application/json" },
      data,
    });
  // Other specs may run terminals at the same time; the guard follows them too, so the check
  // is the rule itself: one caffeinate while any terminal runs, none otherwise.
  const running = async () =>
    (
      (await (await page.request.get("/api/terminals")).json()) as {
        terminals: { state: string }[];
      }
    ).terminals.filter((t) => t.state === "running").length;
  const followsRule = async () =>
    (await serverCaffeinates()).length === ((await running()) > 0 ? 1 : 0);
  await expect.poll(followsRule).toBe(true);
  const { terminal } = (await (
    await api("/api/terminals", "POST", { harness: "shell", location: "app" })
  ).json()) as { terminal: { id: string } };
  try {
    await expect
      .poll(serverCaffeinates)
      .toEqual([expect.stringMatching(/caffeinate -i -s -w \d+$/)]);

    await page.goto("/");
    const subs = page.getByRole("list", { name: "Subscriptions" });
    await expect(subs.getByRole("button", { name: /^Claude: / })).toBeVisible();
    await expect(subs.getByRole("button", { name: /^Codex: / })).toBeVisible();
    await expect(subs.getByRole("button", { name: "Grok: no reading" })).toBeVisible();

    const panel = await openSystemDialog(page, "Computer");
    await panel.getByText(/Running terminals \(\d+\)/).click();
    // A process scan is reused for 4 s and the panel polls every 15 s (SYSTEM_POLL_MS): a shell
    // started just after another page warmed the scan shows its use up to about 19 s later.
    await expect(panel.locator(`[data-terminal="${terminal.id}"]`)).toContainText(/% CPU/, {
      timeout: 25_000,
    });
    await expect(panel).toContainText("PTY host");
    await expect(panel.getByText("PTY host").locator("..")).not.toContainText("not found");
    await expect(panel).toContainText("The Mac will not sleep");
    await panel.getByRole("button", { name: "Subscriptions", exact: true }).click();
    const subsDialog = page.getByRole("dialog", { name: "System" });
    await expect(subsDialog.getByRole("region", { name: "Codex", exact: true })).toBeVisible();
  } finally {
    await removeTerminals(page.request, [terminal.id]);
  }
  await expect.poll(followsRule).toBe(true);
});

test("Do not lock the screen holds the display for its time and Remove frees it", async ({
  page,
}) => {
  const free = () =>
    page.request.post("/api/system/awake", {
      headers: { origin, "content-type": "application/json" },
      data: { screen: null },
    });
  const screen = async () =>
    (
      (await (await page.request.get("/api/system")).json()) as {
        awake: { screen: { until: string | null; auto: boolean } | null };
      }
    ).awake.screen;
  const holdsDisplay = async () =>
    (await serverCaffeinates()).some((l) => /caffeinate -d -i -s -w \d+$/.test(l));
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    const panel = await openSystemDialog(page, "Computer");
    await expect(panel).toContainText("The screen locks by itself");

    await panel.getByRole("button", { name: "1 h", exact: true }).click();
    await expect(panel).toContainText(/Active until .+\./);
    const held = await screen();
    expect(held?.auto).toBe(false);
    const left = Date.parse(held?.until ?? "") - Date.now();
    expect(left).toBeGreaterThan(55 * 60_000);
    expect(left).toBeLessThanOrEqual(60 * 60_000);
    await expect.poll(holdsDisplay).toBe(true);
    await expect(page.locator('[title="The screen does not lock"]')).toBeVisible();
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: "data/evidence/system/screen-held-1280-dark.png" });

    await panel.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(panel).toContainText("The screen locks by itself");
    expect(await screen()).toBeNull();
    await expect.poll(holdsDisplay).toBe(false);
  } finally {
    await free();
  }
});

// The isolated server runs without scripts/supervise.ts: a restart would leave nobody to start
// it again, so the server refuses it before touching anything, and the dialog says why.
test("Restart everything without the supervisor is refused and nothing stops", async ({ page }) => {
  const before = ((await (await page.request.get("/api/health")).json()) as { pid: number }).pid;
  await page.goto("/");
  const pc = await openSystemDialog(page, "Computer");
  await pc.getByRole("button", { name: "Restart…" }).click();
  const dialog = page.getByRole("dialog", { name: "Restart Agentic OS" });
  // A modal opened from something that hides (here the whole header) must not hide with it:
  // an invisible modal dialog leaves the page inert. The env bin's hover strip did that.
  await page.getByRole("banner").evaluate((el) => el.setAttribute("style", "display: none"));
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Restart everything" }).click();
  await expect(dialog).toContainText(
    "Not restarting: the server does not run under the supervisor: nobody would start it again",
  );
  await expect(dialog.getByRole("button", { name: "Restart everything" })).toBeEnabled();
  const after = ((await (await page.request.get("/api/health")).json()) as { pid: number }).pid;
  expect(after).toBe(before);
});
