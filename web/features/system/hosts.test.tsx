import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Meter, workerFigures, workerState } from "./hosts.tsx";

const GB = 1024 ** 3;
const load = { cpu: 42.4, ramUsed: 12 * GB, ramTotal: 32 * GB, ageMs: 0 };

test("a worker's CPU and RAM read as the bar says them, each with how full it is", () => {
  expect(workerFigures(load)).toEqual([
    { key: "cpu", label: "CPU", value: "42 %", share: 42.4, tone: "ok" },
    { key: "ram", label: "RAM", value: "12/32 GB", share: 37.5, tone: "ok" },
  ]);
  const busy = workerFigures({ ...load, cpu: 95, ramUsed: 30 * GB });
  expect(busy?.map((f) => f.tone)).toEqual(["bad", "bad"]);
});

test("an unknown CPU reads a dash; a worker on older code has no figures", () => {
  const [cpu] = workerFigures({ ...load, cpu: null }) ?? [];
  expect(cpu?.value).toBe("—");
  if (!cpu) throw new Error("no cpu");
  expect(renderToStaticMarkup(<Meter f={cpu} />)).toContain("—");
  // A known figure reads as a percent, RAM included: the GB stay in the title and the dialog.
  const [, ram] = workerFigures(load) ?? [];
  if (!ram) throw new Error("no ram");
  expect(renderToStaticMarkup(<Meter f={ram} />).replace(/<[^>]+>/g, "")).toBe("RAM 38 %");
  expect(workerFigures(null)).toBeNull();
});

test("a worker that does not answer is never called off; one without figures says so", () => {
  expect(workerState({ online: false, error: "no answer (timeout)", load: null })).toMatchObject({
    dot: "bg-bad",
    words: "no answer",
  });
  // Tailscale Serve without its server: on after a reboot, waiting for a login.
  expect(
    workerState({
      online: false,
      error: "Tailscale Serve answers…",
      load: null,
      waitingSignIn: true,
    }).words,
  ).toBe("waiting for sign-in");
  expect(workerState({ online: true, error: null, load: null }).words).toBe("no figures");
  expect(workerState({ online: true, error: null, load }).words).toBeNull();
});
