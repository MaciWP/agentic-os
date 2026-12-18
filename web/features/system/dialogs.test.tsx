import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MachineView } from "../../../shared/machine-view.ts";
import type { Orphan } from "../../../shared/orphans.ts";
import { isSystemKey } from "../../keys.ts";
import { failQuery, renderWith } from "../../test-render.tsx";
import type { RendererState } from "../terminals/renderer.ts";
import { terminal } from "../terminals/test-fixtures.ts";
import { BarView, SystemBar, subFigure } from "./bar.tsx";
import { closeSystem, openSystem, systemDialog, toggleSystem } from "./open.ts";
import { PausedSection } from "./panel-rows.tsx";
import { groupOrphans, PcView, SettingsView } from "./pc.tsx";
import { barFigures, pcFigures, worstFigure } from "./pc-text.ts";
import { levelOf, PLAN_STALE_MS, paceText, subscriptions, windowName } from "./plan-text.ts";
import { newServerUp, type Plans, type PlanUsage, type SystemSnapshot } from "./queries.ts";
import { RestartDialog, restartLosses } from "./restart-dialog.tsx";
import { limitAlerts, SubscriptionsView } from "./subscriptions.tsx";

const NOW = Date.parse("2026-10-06T14:00:00Z");
const GB = 1024 ** 3;

const claude = (): PlanUsage => ({
  windows: [
    { minutes: 300, percent: 8, resetAt: "2026-10-06T17:30:00+00:00" },
    { minutes: 10_080, percent: 29, resetAt: "2026-10-09T18:00:00+00:00" },
  ],
  updatedAt: new Date(NOW - 60_000).toISOString(),
});
const codex = (): PlanUsage => ({
  windows: [{ minutes: 10_080, percent: 13, resetAt: "2026-10-12T11:03:41.000Z" }],
  updatedAt: new Date(NOW - 120_000).toISOString(),
});
// agy as it read on 2026-12-14: Gemini's week used up with its 5 h off, the other group open.
const agy = (): PlanUsage => ({
  windows: [
    { minutes: 300, percent: null, resetAt: null, off: true, group: "Gemini Models" },
    {
      minutes: 10_080,
      percent: 100,
      resetAt: "2026-10-08T09:00:00Z",
      group: "Gemini Models",
    },
    { minutes: 300, percent: 0, resetAt: null, group: "Claude and GPT models" },
    {
      minutes: 10_080,
      percent: 40,
      resetAt: "2026-10-10T09:00:00Z",
      group: "Claude and GPT models",
    },
  ],
  updatedAt: new Date(NOW - 60_000).toISOString(),
});
const plans = (over: Partial<Plans> = {}): Plans => ({
  claude: claude(),
  codex: codex(),
  grok: { error: "no_source" },
  agy: { error: "no_source" },
  ...over,
});

const machine = (over: Partial<MachineView> = {}): MachineView => ({
  at: "2026-10-06T13:59:30Z",
  pressure: 1,
  cpu: { busyCores: 3.2, cores: 8, load: [4.1, 3.5, 3] },
  memory: {
    totalKb: 16 * 1024 ** 2,
    parts: [
      { part: "app", kb: 8 * 1024 ** 2 },
      { part: "kernel", kb: 1024 ** 2 },
      { part: "gpu", kb: 512 * 1024 },
      { part: "compressed", kb: 2 * 1024 ** 2 },
      { part: "cache", kb: 3 * 1024 ** 2 },
      { part: "free", kb: 1.5 * 1024 ** 2 },
    ],
  },
  groups: [
    {
      group: "agents",
      kb: 6 * 1024 ** 2,
      top: [{ label: "claude", kb: 4 * 1024 ** 2 }],
    },
    { group: "browsers", kb: 3 * 1024 ** 2, top: [{ label: "Chrome", kb: 3 * 1024 ** 2 }] },
  ],
  swap: { usedBytes: 1 * GB, totalBytes: 4 * GB },
  swapins: 0,
  disk: { freeBytes: 120 * GB, totalBytes: 500 * GB },
  procs: { total: 612, runtimes: 41 },
  uptimeS: 3 * 86_400 + 3600,
  battery: null,
  ...over,
});

const snap = (over: Partial<SystemSnapshot> = {}): SystemSnapshot => ({
  app: {
    server: { cpu: 2.5, rssKb: 200 * 1024 },
    host: { cpu: 1, rssKb: 100 * 1024 },
    hostStale: false,
  },
  terminals: [
    { id: "a", cpu: 30, rssKb: 400 * 1024 },
    { id: "b", cpu: null, rssKb: null },
  ],
  awake: { held: true, since: "2026-10-06T13:00:00Z", screen: null },
  plans: plans(),
  memory: "ok",
  paused: [],
  machine: machine(),
  ...over,
});

const text = (html: string) => html.replace(/<[^>]+>/g, "");
const bar = (s: SystemSnapshot, now = NOW, orphans = 0) =>
  renderToStaticMarkup(<BarView s={s} now={now} orphans={orphans} />);
const subsView = (s: SystemSnapshot, now = NOW) =>
  renderWith(<SubscriptionsView s={s} now={now} terminals={[]} focus={null} ai={null} />);
const pc = (s: SystemSnapshot, list = [terminal({ id: "a", name: "api fix" })]) =>
  renderWith(<PcView s={s} list={list} focus={null} onOpen={() => {}} live={false} />);
// The figures one subscription's bar button shows, by its card's key.
const figure = (s: SystemSnapshot, key: string, now = NOW) => {
  const sub = subscriptions(s).find((x) => x.key === key);
  if (!sub) throw new Error(`no ${key}`);
  const { windows: _, ...shown } = subFigure(sub, now);
  return shown;
};

describe("subscriptions", () => {
  test("one per harness, and one per agy group with its own 5 h and week", () => {
    const subs = subscriptions(snap({ plans: plans({ agy: agy() }) }));
    expect(subs.map((s) => s.key)).toEqual([
      "claude",
      "codex",
      "grok",
      "agy/Gemini Models",
      "agy/Claude and GPT models",
    ]);
    expect(subs.map((s) => s.name).slice(3)).toEqual(["Gemini", "Claude and GPT"]);
    const gemini = subs[3]?.plan;
    expect(gemini && "windows" in gemini ? gemini.windows.length : 0).toBe(2);
  });

  test("a server from before a harness was added sends no plan for it: no reading, not a crash", async () => {
    const { agy: _, ...older } = plans();
    const s = snap({ plans: older as Plans });
    expect(subscriptions(s).map((x) => x.key)).toContain("agy");
    expect(figure(s, "agy")).toEqual({ text: "—", tone: "quiet" });
    expect(text(await subsView(s))).toContain("No reading: sign in to Antigravity by running agy.");
  });

  test("each window's level: used up at 100, warned from 70, off and renewed have no number", () => {
    const w = (percent: number | null, over = {}) => ({
      minutes: 300,
      percent,
      resetAt: "2026-10-06T17:30:00Z",
      ...over,
    });
    expect([10, 70, 90, 100].map((p) => levelOf(w(p), NOW))).toEqual(["ok", "warn", "bad", "full"]);
    expect(levelOf(w(null, { off: true }), NOW)).toBe("off");
    expect(levelOf(w(50), Date.parse("2026-10-06T18:00:00Z"))).toBe("renewed");
    expect(levelOf(w(null), NOW)).toBe("unknown");
  });

  test("a window is named by its length", () => {
    expect([300, 10_080, 2880, 120, 45].map(windowName)).toEqual([
      "Session (5 h)",
      "Week",
      "2 d",
      "2 h",
      "45 min",
    ]);
  });

  test("the pace says when the window runs out, or that it renews first", () => {
    const w = (pace: { perHour: number; fullAt: string | null }) => ({
      minutes: 300,
      percent: 40,
      resetAt: "2026-10-06T17:30:00Z",
      pace,
    });
    expect(paceText(w({ perHour: 12, fullAt: "2026-10-06T16:20:00Z" }), NOW)).toMatch(
      /^12 %\/h · used up at \d\d:20/,
    );
    expect(paceText(w({ perHour: 3, fullAt: null }), NOW)).toBe(
      "3 %/h · renews before it runs out",
    );
    expect(paceText(w({ perHour: 0, fullAt: null }), NOW)).toBe("not growing in the last hour");
    expect(paceText({ minutes: 300, percent: 40, resetAt: null }, NOW)).toBeNull();
  });
});

describe("status bar", () => {
  test("each subscription shows its mark and both windows; the awake mark stays", () => {
    const html = bar(snap());
    for (const h of ["claude", "codex", "grok", "agy"])
      expect(html).toContain(`data-harness="${h}"`);
    // A bar and its percent per window, the session's first (owner's pick, 12-16).
    expect(figure(snap(), "claude")).toEqual({ text: "8 % · 29 %", tone: "ok" });
    expect(figure(snap(), "codex")).toEqual({ text: "13 %", tone: "ok" });
    const claude = subscriptions(snap()).find((x) => x.key === "claude");
    if (!claude) throw new Error("no claude");
    expect(subFigure(claude, NOW).windows.map((w) => [w.minutes, w.share, w.text])).toEqual([
      [300, 8, "8 %"],
      [10080, 29, "29 %"],
    ]);
    expect(html).toContain('aria-label="Claude: Session (5 h) 8 %, Week 29 %"');
    expect(html).toContain('title="The Mac stays awake"');
  });

  test("a stale or missing reading is flagged, never shown as zero", () => {
    const old = codex();
    if (!("error" in old)) old.updatedAt = new Date(NOW - PLAN_STALE_MS - 1).toISOString();
    expect(figure(snap({ plans: plans({ codex: old }) }), "codex").tone).toBe("warn");
    expect(bar(snap({ plans: plans({ codex: old }) }))).toContain("old reading");
    const none = snap({ plans: plans({ claude: { error: "no_source" } }) });
    expect(figure(none, "claude")).toEqual({ text: "—", tone: "warn" });
    expect(bar(none)).toContain('aria-label="Claude: no reading"');
  });

  test("Grok and agy not signed in are muted; a failed or unreadable agy is a warning", () => {
    expect(figure(snap(), "grok").tone).toBe("quiet");
    expect(figure(snap(), "agy").tone).toBe("quiet");
    for (const error of ["bad_data", "failed"] as const)
      expect(figure(snap({ plans: plans({ agy: { error } }) }), "agy").tone).toBe("warn");
    // A first answer still coming after the server starts is no fault either, for any harness.
    expect(figure(snap({ plans: plans({ codex: { error: "reading" } }) }), "codex").tone).toBe(
      "quiet",
    );
  });

  test("a used-up window says so; one that renewed since the reading shows no number", () => {
    const s = snap({ plans: plans({ agy: agy() }) });
    expect(figure(s, "agy/Gemini Models")).toEqual({ text: "used up", tone: "bad" });
    expect(figure(s, "agy/Claude and GPT models")).toEqual({ text: "0 % · 40 %", tone: "ok" });
    // A window renewed since its reading keeps its place, empty and "—".
    expect(figure(snap(), "claude", NOW + 4 * 3_600_000).text).toBe("— · 29 %");
    expect(figure(snap(), "claude", Date.parse("2026-10-10T00:00:00Z")).text).toBe("— · —");
  });

  test("the Computer group: CPU, RAM in use of the total, swap and free disk, each with its tone", () => {
    const m = machine();
    expect(barFigures(m).map((f) => `${f.label} ${f.value}`)).toEqual([
      "CPU 40 %",
      "RAM 11.5/16 GB",
      "swap 1 GB",
      "disk 120 GB",
    ]);
    expect(worstFigure(m).key).toBe("cpu");
    const tight = machine({
      disk: { freeBytes: 8 * GB, totalBytes: 500 * GB },
      swap: { usedBytes: 3.5 * GB, totalBytes: 4 * GB },
    });
    expect(barFigures(tight).find((f) => f.key === "swap")?.tone).toBe("warn");
    expect(worstFigure(tight)).toMatchObject({ key: "disk", tone: "bad" });
    expect(text(bar(snap({ machine: tight })))).toContain("disk 8 GB");
    // The bar says CPU and RAM one way, in percent; the GB stay in the block's title.
    const shown = bar(snap());
    expect(text(shown)).toContain("RAM 72 %");
    expect(text(shown)).not.toContain("11.5/16 GB");
    expect(shown).toContain("RAM 11.5/16 GB");
  });

  test("no reading of the Mac (another OS, or a server from before): the Mac's button alone", () => {
    const html = bar(snap({ machine: null }));
    expect(html).toContain('aria-label="Mac"');
    const old = { ...snap(), machine: undefined } as unknown as SystemSnapshot;
    expect(bar(old)).toContain('aria-label="Mac"');
  });

  test("a Mac short of memory, or with work paused, says so on the Computer button", () => {
    expect(text(bar(snap()))).not.toContain("short of memory");
    // A server from before the field: no reading is no alarm.
    const old = { ...snap(), memory: undefined } as unknown as SystemSnapshot;
    expect(text(bar(old))).not.toContain("short of memory");
    expect(bar(snap({ memory: "warn" }))).toContain(
      '<span class="text-warn">short of memory</span>',
    );
    expect(bar(snap({ memory: "warn" }))).toContain("The Mac is short of memory");
    expect(bar(snap({ memory: "critical" }))).toContain(
      '<span class="text-bad">short of memory</span>',
    );
    const paused = [
      { key: "120:a", label: "lead: bun", mb: 1536, pausedAt: "2026-10-06T13:40:00Z" },
      { key: "500:b", label: "bun app index.ts", mb: 300, pausedAt: "2026-10-06T13:55:00Z" },
    ];
    const held = bar(snap({ paused }));
    expect(held).toContain('<span class="text-warn">2 paused</span>');
    expect(held).toContain("2 paused until memory eases");
    const before = { ...snap(), paused: undefined } as unknown as SystemSnapshot;
    expect(text(bar(before))).not.toContain("paused");
  });

  test("a host kept from older code is named on the Computer button", () => {
    const s = snap();
    s.app.hostStale = true;
    expect(bar(s)).toContain("PTY host on old code");
  });

  test("processes without a terminal: a warning only when there are some", () => {
    expect(text(bar(snap()))).not.toContain("without a terminal");
    expect(text(bar(snap(), NOW, 1))).toContain("1 without a terminal");
    expect(text(bar(snap(), NOW, 29))).toContain("29 without a terminal");
  });

  test("a failed poll keeps the last reading, dimmed, with the reason on hover", async () => {
    const indicator = (data?: unknown) =>
      renderWith(<SystemBar />, [], failQuery(["system"], data, "ps failed"));
    const kept = await indicator(snap());
    expect(kept).toContain('title="Not updated: ps failed"');
    expect(kept).toContain("opacity-50");
    expect(await indicator()).toContain("System unavailable");
  });

  test("the screen held unlocked shows its own mark", () => {
    const held = snap({
      awake: { held: true, since: null, screen: { until: "2026-10-07T12:30:00Z", auto: false } },
    });
    expect(bar(held)).toContain('title="The screen does not lock"');
  });
});

describe("subscriptions dialog", () => {
  test("each card gives every window its percent, its reset and how fresh the reading is", async () => {
    const t = text(await subsView(snap()));
    expect(t).toMatch(/Session \(5 h\)8 %Renews \d\d:30/);
    expect(t).toMatch(/Week29 %Renews Fri \d\d:00/);
    expect(t).toContain("1 min. ago");
    expect(t).toMatch(/Week13 %Renews Mon \d\d:03/);
    expect(t).toContain("2 min. ago");
  });

  test("a missing reading says why, muted when it is no fault", async () => {
    const html = await subsView(snap({ plans: plans({ claude: { error: "no_source" } }) }));
    expect(text(html)).toContain("No reading yet: Claude writes it during a session.");
    expect(text(html)).toContain(
      "Grok shows its usage only inside a session (/usage), so it cannot be read here.",
    );
    const failed = text(await subsView(snap({ plans: plans({ agy: { error: "failed" } }) })));
    expect(failed).toContain("The last reading failed; it is tried again within a minute.");
    const reading = text(await subsView(snap({ plans: plans({ codex: { error: "reading" } }) })));
    expect(reading).toContain("Reading its limits…");
  });

  test("an old reading is marked on its card, never hidden", async () => {
    const old = codex();
    if (!("error" in old)) old.updatedAt = new Date(NOW - PLAN_STALE_MS - 60_000).toISOString();
    const html = await subsView(snap({ plans: plans({ codex: old }) }));
    expect(html).toMatch(/<span class="text-warn">old reading, 16 min. ago<\/span>/);
  });

  test("a reading from before a window renewed shows no number for that window", async () => {
    const t = text(await subsView(snap(), NOW + 4 * 3_600_000));
    expect(t).toContain("Session (5 h)renewedRenewed: no reading since");
    expect(t).toMatch(/Week29 %Renews Fri/);
  });

  test("agy's groups are two cards; a used-up week heads the dialog with when it renews", async () => {
    const s = snap({ plans: plans({ agy: agy() }) });
    const t = text(await subsView(s));
    expect(t).toContain("GeminiAntigravity · 1 min. ago");
    expect(t).toContain("Claude and GPTAntigravity · 1 min. ago");
    expect(t).toContain("does not applyOff while the week is used up");
    expect(limitAlerts(subscriptions(s), NOW)).toEqual([
      expect.stringMatching(/^Gemini: Week used up\. It renews Thu \d\d:00( [AP]M)?\.$/),
    ]);
    expect(limitAlerts(subscriptions(snap()), NOW)).toEqual([]);
  });

  test("each window is a meter with its value in words", async () => {
    const html = await subsView(snap({ plans: plans({ agy: agy() }) }));
    expect(html).toContain('role="meter" aria-label="Claude · Session (5 h)"');
    expect(html).toMatch(/aria-valuenow="100" aria-valuetext="used up"/);
  });
});

describe("PC dialog", () => {
  test("the strip names each figure with its tone", () => {
    const figures = pcFigures(machine({ swapins: 12 }));
    expect(figures.map((f) => f.key)).toEqual([
      "pressure",
      "swap",
      "cpu",
      "load",
      "disk",
      "procs",
      "uptime",
    ]);
    expect(figures.find((f) => f.key === "swap")).toMatchObject({
      value: "1 GB",
      sub: "of 4 GB · paging in",
      tone: "warn",
    });
    expect(figures.find((f) => f.key === "procs")).toMatchObject({
      value: "612",
      sub: "41 node or bun",
    });
    expect(figures.find((f) => f.key === "uptime")?.value).toBe("3 d");
    const battery = pcFigures(
      machine({ battery: { percent: 12, onAc: false, state: "discharging", remaining: "0:40" } }),
    );
    expect(battery.find((f) => f.key === "battery")).toMatchObject({
      value: "12 %",
      sub: "discharging · 0:40",
      tone: "warn",
    });
  });

  test("processes without a terminal group by command, largest group first", () => {
    const o = (pid: number, command: string, footprintMb: number | null): Orphan => ({
      pid,
      startedAt: "2026-12-06T10:00:00Z",
      command,
      family: "codex",
      ageS: 60,
      footprintMb,
      reason: "parentless",
    });
    expect(
      groupOrphans([
        o(1, "node broker", 100),
        o(2, "codex app-server", 400),
        o(3, "node broker", null),
      ]),
    ).toEqual([
      { command: "node broker", n: 2, mb: 100 },
      { command: "codex app-server", n: 1, mb: 400 },
    ]);
  });

  test("memory parts, who uses it, the app's processes and its running terminals", async () => {
    const t = text(await pc(snap({ awake: { held: false, since: null, screen: null } })));
    expect(t).toContain("Memory · 16 GB");
    expect(t).toContain("Pressure: Normal");
    expect(t).toContain("Apps8 GB");
    expect(t).toContain("Agents6 GBclaude");
    expect(t).toContain("Server2.5 % CPU · 200 MB");
    expect(t).toContain("Running terminals (2)");
    expect(t).toContain("api fix30 % CPU · 400 MB");
    expect(t).toContain("bnot found");
    expect(t).toContain("Free: no terminals are running.");
    expect(t).toContain("Restart…");
    expect(t).not.toContain("old code");
  });

  test("no reading of the Mac says why instead of empty cards", async () => {
    const t = text(await pc(snap({ machine: null })));
    expect(t).toContain("No reading of the Mac yet");
    expect(t).not.toContain("Memory ·");
  });

  test("a host kept from older code says why new terminals still get its flags", async () => {
    const s = snap();
    s.app.hostStale = true;
    expect(text(await pc(s))).toContain("The PTY host is running old code");
  });

  test("a Mac out of memory says what it does to resting agents", async () => {
    expect(text(await pc(snap({ memory: "critical" })))).toContain(
      "The Mac is out of memory: resting agents hibernate sooner",
    );
  });

  test("what the memory guard paused shows with its way back", async () => {
    const paused = [
      { key: "120:a", label: "lead: bun", mb: 1536, pausedAt: "2026-10-06T13:40:00Z" },
      { key: "500:b", label: "bun app index.ts", mb: 300, pausedAt: "2026-10-06T13:55:00Z" },
    ];
    const shown = text(await pc(snap({ paused })));
    expect(shown).toContain("Paused: memory is short (2)");
    expect(shown).toContain("lead: bun1.5 GB · since");
    expect(shown).toContain("bun app index.ts300 MB · since");
    const section = (pending: boolean, error: string | null) =>
      renderToStaticMarkup(
        <PausedSection paused={paused} pending={pending} error={error} onResume={() => {}} />,
      );
    expect(section(false, null)).toMatch(
      /<button type="button" class="btn self-start">Resume now<\/button>/,
    );
    const busy = section(true, "host gone");
    expect(busy).toMatch(/<button type="button" class="btn self-start" disabled="">Resuming…/);
    expect(text(busy)).toContain("Not resumed: host gone");
    const old = { ...snap(), paused: undefined } as unknown as SystemSnapshot;
    for (const s of [snap(), old]) expect(text(await pc(s))).not.toContain("Paused");
  });

  test("the screen switch offers its times and says until when it holds", () => {
    const settings = (s: SystemSnapshot) => text(renderToStaticMarkup(<SettingsView s={s} />));
    const off = settings(snap());
    expect(off).toContain("The Mac will not sleep");
    expect(off).toContain("Do not lock the screen");
    expect(off).toContain("The screen locks by itself");
    for (const label of ["1 h", "2 h", "4 h", "No limit"]) expect(off).toContain(label);
    expect(off).not.toContain("Remove");

    const until = "2026-10-07T12:30:00Z";
    const on = settings(
      snap({ awake: { held: true, since: null, screen: { until, auto: false } } }),
    );
    const hhmm = new Date(until).toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(on).toContain(`Active until ${hhmm}.`);
    expect(on).toContain("Remove");

    // Held by the config while agents work: nothing to take off by hand.
    const a = settings(
      snap({ awake: { held: true, since: null, screen: { until: null, auto: true } } }),
    );
    expect(a).toContain("Active while an agent is working.");
    expect(a).not.toContain("Remove");
  });

  test("system notifications: a button to ask, or what the browser decided", () => {
    const settings = (permission: "default" | "granted" | "denied") =>
      text(
        renderToStaticMarkup(<SettingsView s={snap()} desktop={{ permission, onAsk: () => {} }} />),
      );
    expect(settings("default")).toContain("Turn on system notifications");
    expect(settings("granted")).toContain("macOS notifies you when the app is not in front");
    expect(settings("denied")).toContain("System Settings → Notifications → Google Chrome");
  });

  test("terminal drawing: three choices, the pressed one and who draws now", () => {
    const settings = (state: RendererState) =>
      renderToStaticMarkup(<SettingsView s={snap()} renderer={{ state, onChoose: () => {} }} />);
    const m3 = "ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)";
    const gpu = settings({ choice: "auto", gpuName: m3, onGpu: 6, total: 6 });
    expect(gpu).toMatch(/aria-pressed="true"[^>]*>Automatic/);
    expect(gpu).toMatch(/aria-pressed="false"[^>]*>Forced GPU/);
    expect(gpu).toMatch(/aria-pressed="false"[^>]*>CPU/);
    expect(text(gpu)).toContain("Now: GPU on 6 of 6 terminals.");
    expect(text(gpu)).toContain(`GPU: ${m3}`);
    const cpu = text(settings({ choice: "dom", gpuName: m3, onGpu: 0, total: 1 }));
    expect(cpu).toContain("Now: CPU on 1 terminal.");
    const soft = "SwiftShader Device";
    expect(text(settings({ choice: "auto", gpuName: soft, onGpu: 0, total: 2 }))).toContain(
      "Automatic draws on the CPU",
    );
    expect(text(settings({ choice: "gpu", gpuName: soft, onGpu: 2, total: 2 }))).toContain(
      "can use several cores",
    );
    expect(text(settings({ choice: "auto", gpuName: null, onGpu: 0, total: 0 }))).toContain(
      "has no WebGL2",
    );
  });
});

describe("doors", () => {
  test("⌥⌘S on a Mac by its physical key, whatever layout types there", () => {
    const key = (over: Partial<KeyboardEvent>) => ({
      code: "KeyS",
      altKey: true,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      ...over,
    });
    expect(isSystemKey(key({}), true)).toBe(true);
    expect(isSystemKey(key({ altKey: false }), true)).toBe(false);
    expect(isSystemKey(key({ code: "KeyA" }), true)).toBe(false);
  });

  test("a door opens its view; ⌥⌘S reopens the last one seen and closes an open one", () => {
    openSystem("pc", "processes");
    expect(systemDialog.get()).toEqual({ open: "pc", last: "pc", focus: "processes" });
    closeSystem();
    toggleSystem();
    expect(systemDialog.get()).toMatchObject({ open: "pc", focus: null });
    toggleSystem();
    expect(systemDialog.get().open).toBeNull();
    openSystem("restart");
    expect(systemDialog.get()).toMatchObject({ open: "restart", last: "pc" });
    closeSystem();
  });
});

describe("restart", () => {
  test("what a full restart costs, and when it moves aside", async () => {
    const list = [
      terminal({ id: "a", harness: "claude" }),
      terminal({ id: "b", harness: "shell" }),
      terminal({ id: "c", harness: "codex" }),
      terminal({ id: "d", harness: "env", action: "start" }),
      terminal({ id: "e", harness: "grok", state: "exited" }),
    ];
    expect(restartLosses(list)).toEqual({ closed: 2, resumed: 2 });
    const dialog = (hostStale: boolean) =>
      renderWith(<RestartDialog list={list} hostStale={hostStale} onClose={() => {}} />);
    const html = text(await dialog(false));
    expect(html).toContain("2 shells or environment commands close.");
    expect(html).toContain("2 agents resume with its session");
    expect(html).not.toContain("old code");
    expect(text(await dialog(true))).toContain("only “Restart everything” updates it");
    // A current host moves "Restart everything" aside; stale or unread keeps it beside the server.
    const everything = (html: string) =>
      html.match(/<button[^>]*class="([^"]*)"[^>]*>Restart everything</)?.[1];
    expect(everything(await dialog(false))).toBe("btn-ghost mr-auto px-2");
    expect(text(await dialog(false))).toContain("The PTY host is current, so terminals");
    expect(everything(await dialog(true))).toBe("btn btn-danger");
    const unknown = await renderWith(
      <RestartDialog list={list} hostStale={undefined} onClose={() => {}} />,
    );
    expect(everything(unknown)).toBe("btn btn-danger");
    expect(text(unknown)).not.toContain("is current");
    const unchecked = text(
      await renderWith(
        <RestartDialog
          list={list}
          hostStale={undefined}
          hostError="timed out"
          onClose={() => {}}
        />,
      ),
    );
    expect(unchecked).toContain("Could not check the PTY host: timed out.");
    const idle = text(
      await renderWith(<RestartDialog list={[]} hostStale={false} onClose={() => {}} />),
    );
    expect(idle).toContain("No terminals are running.");
    // Unread is not none: a restart confirmed on "no terminals" may close real ones.
    const unread = (listError?: string) =>
      renderWith(
        <RestartDialog
          list={undefined}
          listError={listError}
          hostStale={false}
          onClose={() => {}}
        />,
      );
    const loading = text(await unread());
    expect(loading).not.toContain("No terminals are running");
    expect(loading).toContain("Reading which terminals are running…");
    const failed = text(await unread("timed out"));
    expect(failed).not.toContain("No terminals are running");
    expect(failed).toContain("Could not read which terminals are running: timed out.");
  });

  test("the page waits through a down server and an ingress 502 for a server with another pid", async () => {
    let t = 0;
    const answers: (Response | Error)[] = [
      new Error("connection refused"),
      new Response("bad gateway", { status: 502 }),
      Response.json({ ok: true, pid: 7 }),
      Response.json({ ok: true, pid: 8 }),
    ];
    const get = async () => {
      const next = answers.shift() ?? Response.json({ ok: true, pid: 8 });
      if (next instanceof Error) throw next;
      return next;
    };
    const clock = {
      get,
      sleep: async (ms: number) => {
        t += ms;
      },
      now: () => t,
    };
    expect(await newServerUp(7, clock)).toBe(true);
    expect(t).toBe(4000);
    // The old server still answering past the limit: the page says so instead of waiting.
    t = 0;
    const stuck = { ...clock, get: async () => Response.json({ ok: true, pid: 7 }) };
    expect(await newServerUp(7, stuck, 5000)).toBe(false);
  });
});
