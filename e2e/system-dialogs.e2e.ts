import { expect, test } from "@playwright/test";
import { noClippedControls } from "./helpers.ts";

// The two system dialogs and their doors: a subscription or the PC group in the status bar,
// ⌘K's "System" commands and ⌥⌘S, which opens the last one seen. Whatever the server reads
// (each CLI's limits, the Mac's figures) is what shows: the checks are on shape, not numbers.

const EVIDENCE = "data/evidence/system";

for (const width of [1280, 1440]) {
  test(`at ${width} the bar's doors open each dialog with its cards, and nothing is clipped`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    const subs = page.getByRole("list", { name: "Subscriptions" });
    await expect(subs.getByRole("button", { name: /^Claude: / })).toBeVisible();
    await expect(subs.getByRole("button", { name: /^Codex: / })).toBeVisible();
    const pcButton = page.getByRole("button", { name: /^Mac ·/ });
    await expect(pcButton).toBeVisible();
    await noClippedControls(page);
    await page.locator("footer").screenshot({ path: `${EVIDENCE}/bar-${width}-dark.png` });

    // A subscription's button opens the dialog at its own card.
    await subs.getByRole("button", { name: /^Codex: / }).click();
    const dialog = page.getByRole("dialog", { name: "System" });
    await expect(dialog.getByRole("region", { name: "Codex", exact: true })).toBeInViewport();
    await expect(
      dialog.getByRole("button", { name: "Subscriptions", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Claude", "Codex", "Grok"])
      await expect(dialog.getByRole("region", { name, exact: true })).toBeVisible();
    await page.screenshot({ path: `${EVIDENCE}/subscriptions-${width}-dark.png` });

    // The tab moves to the PC view in the same dialog.
    await dialog.getByRole("button", { name: "Mac", exact: true }).click();
    const pc = page.getByRole("dialog", { name: "System" });
    await expect(pc.getByRole("region", { name: "Agentic OS" })).toBeVisible();
    await expect(pc.getByRole("region", { name: "Settings" })).toBeVisible();
    await expect(pc.getByRole("group", { name: "Language" })).toBeVisible();
    await page.screenshot({ path: `${EVIDENCE}/pc-${width}-dark.png` });

    // Esc closes it and gives the focus back to the door.
    await page.keyboard.press("Escape");
    await expect(pc).toHaveCount(0);
    await expect(subs.getByRole("button", { name: /^Codex: / })).toBeFocused();
  });
}

test("⌘K lists the System commands and ⌥⌘S reopens the last dialog seen", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Mac ·/ })).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Close processes without a terminal");
  await page.keyboard.press("Enter");
  const pc = page.getByRole("dialog", { name: "System" });
  await expect(pc.getByRole("region", { name: "Processes without a terminal" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(pc).toHaveCount(0);

  // ⌥⌘S (Alt+Shift+S off a Mac) toggles the PC, the last one seen.
  const systemKey = process.platform === "darwin" ? "Alt+Meta+KeyS" : "Alt+Shift+KeyS";
  await page.keyboard.press(systemKey);
  await expect(pc).toBeVisible();
  await page.keyboard.press(systemKey);
  await expect(pc).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Restart Agentic OS");
  await page.keyboard.press("Enter");
  const restart = page.getByRole("dialog", { name: "Restart Agentic OS" });
  await expect(restart).toBeVisible();
  await restart.getByRole("button", { name: "Close" }).first().click();
  await expect(restart).toHaveCount(0);
});

// A worker as the hub's probe reports it (round 10): the e2e server drives none, so the list is
// the test's own. The bar's block inspects it; only the machine switch moves the tab there.
const GB = 1024 ** 3;
const worker = (extra: Record<string, unknown>) => ({
  machines: [
    {
      id: "pc",
      label: "PC",
      origin: "http://pc.example",
      online: true,
      ms: 12,
      error: null,
      version: "v1",
      tailscale: null,
      load: { cpu: 37, ramUsed: 12 * GB, ramTotal: 32 * GB, ageMs: 0 },
      ...extra,
    },
  ],
  version: "v1",
});

test("a worker's block shows its CPU and RAM and opens its tab; one that does not answer says so", async ({
  page,
}) => {
  let list = worker({});
  await page.route(/\/api\/machines$/, (route) => route.fulfill({ json: list }));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  const block = page.getByRole("button", { name: /^PC ·/ });
  await expect(block).toContainText("CPU 37 %");
  // The bar reads a percent (round 12); the exact amount stays in the block's name and hover.
  await expect(block).toContainText("RAM 38 %");
  await expect(block).toHaveAttribute("title", /RAM 12\/32 GB/);
  await block.click();
  const dialog = page.getByRole("dialog", { name: "System" });
  await expect(dialog.getByRole("button", { name: "PC", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const card = dialog.getByRole("region", { name: "PC" });
  await expect(card).toContainText("12 ms to answer");
  await expect(card.getByRole("button", { name: "Switch this tab to PC" })).toBeVisible();
  // Inspecting never moved the tab: the bar still says the Mac is where it works.
  await expect(
    page.getByRole("group", { name: "Machine" }).getByRole("button", { name: /Mac/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");

  list = worker({
    online: false,
    ms: null,
    error: "no answer (timeout): start the worker",
    load: null,
  });
  await page.reload();
  await expect(block).toContainText("no answer");
  await expect(block).not.toContainText("CPU");
  await block.click();
  await expect(dialog.getByRole("region", { name: "PC" })).toContainText(
    "no answer (timeout): start the worker",
  );
  await page.keyboard.press("Escape");
  await noClippedControls(page);
});

// The worst a config and a probe can send (break-ui): a label at the schema's 40 characters,
// three workers, the longest offline reason, a machine at 100 %, at the narrowest desktop width.
test("three workers, a 40-character name, a long reason and full figures still fit the bar at 1024", async ({
  page,
}) => {
  const [base] = worker({}).machines;
  const machines = [
    { ...base, id: "a", label: "Estación de trabajo de Aleksandra (RTX)" },
    {
      ...base,
      id: "b",
      label: "Portátil",
      online: false,
      ms: null,
      load: null,
      error:
        "Tailscale Serve answers, but its server does not: if it just started, wait for sign-in (the worker starts at login); if not, press “Agentic OS” on it",
    },
    {
      ...base,
      id: "c",
      label: "Servidor",
      load: { cpu: 100, ramUsed: 32 * GB, ramTotal: 32 * GB, ageMs: 0 },
    },
  ];
  await page.route(/\/api\/machines$/, (route) =>
    route.fulfill({ json: { machines, version: "v1" } }),
  );
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Servidor ·/ })).toContainText("100 %");
  await expect(page.getByRole("button", { name: /^Portátil ·/ })).toContainText("no answer");
  await noClippedControls(page);
  await page.screenshot({ path: `${EVIDENCE}/worst-workers-1024.png` });
  await page.getByRole("button", { name: /^Portátil ·/ }).click();
  const dialog = page.getByRole("dialog", { name: "System" });
  await expect(dialog.getByRole("button", { name: "Other machines", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(dialog.getByRole("region")).toHaveCount(3);
  await page.screenshot({ path: `${EVIDENCE}/worst-workers-dialog-1024.png` });
});

// A tab switched to a worker (round 10): the bar's Mac block and plans still come from the hub,
// so the bar never polls the worker's /api/system (a CIM process scan on Windows), and the Mac
// block opens nothing that would show the worker under the Mac's name.
test("a tab on a worker reads the bar from the hub and never asks the worker's system scan", async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem("aos.machine", "pc"));
  const asked: string[] = [];
  page.on("request", (r) => asked.push(new URL(r.url()).pathname));
  await page.route(/\/api\/machines$/, (route) => route.fulfill({ json: worker({}) }));
  await page.route(/\/api\/machines\/pc\//, (route) =>
    route.fulfill({
      status: 503,
      json: { error: "machine_offline", detail: "PC is not responding" },
    }),
  );
  await page.setViewportSize({ width: 1728, height: 900 });
  await page.goto("/");
  const footer = page.locator("footer").last();
  await expect(
    footer.getByTitle(/^Mac · .*Switch this tab to the Mac to see its detail$/),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Mac ·/ })).toHaveCount(0);
  await page.getByRole("list", { name: "Subscriptions" }).getByRole("button").first().click();
  await expect(
    page
      .getByRole("dialog", { name: "System" })
      .getByRole("button", { name: "Subscriptions", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("dialog", { name: "System" })).not.toContainText(
    "Could not read the system",
  );
  expect(asked).toContain("/api/system");
  expect(asked).not.toContain("/api/machines/pc/system");
});
