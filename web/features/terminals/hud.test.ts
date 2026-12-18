import { expect, test } from "bun:test";
import { cacheTone, contextTone, hudOf, windowTone } from "./hud.ts";

// Lines as real terminals drew them (2026-11-25), side panel and all.
const FULL =
  " ◆ Fable 5.2 · medio   CONTEXTO █▊         18 %  5 HORAS █▋     28 % ↻ 3 h 22  SEMANA ██▎    37 %  CACHÉ 1 h 00  GASTO $23,06        [-] ││ sin medir ·  │";
const PACE =
  " ◆ Fable 5.2 · medio   CONTEXTO █ 17 %  5 HORAS 16 % → lleno 14:16  SEMANA 35 %  CACHÉ 55 min  GASTO $21,90";
const COLD =
  " ◆ Opus 5.5 · medio   CONTEXTO █▉         19 %  5 HORAS █████▊ 95 % ↻ 0 min  SEMANA █▋     28 %  CACHÉ fría  GASTO $53,53   [-] │ Terminados (63)";
const NO_EFFORT =
  " Opus 5.5   CONTEXTO ██▌        25 %  5 HORAS        0 % ↻ 0 min  SEMANA ▎      4 %  GASTO $23,88";
const MINIMAL = " Opus 5.5  ctx 26% · 5h 47% · caché fría                 [-] │ Terminados (39)";

const screen = (bar: string) =>
  `some answer\n  ROBIN: done 40 % of it\n\n> \n${bar}\n  ⏵⏵ accept edits on`;

test("reads the full bar", () => {
  expect(hudOf(screen(FULL))).toEqual({
    context: 18,
    cache: { text: "1 h 00", cold: false, soon: false },
    cost: "$23,06",
  });
});

test("reads when the window fills, a cold cache and a bar without effort", () => {
  expect(hudOf(screen(PACE))).toMatchObject({ context: 17, fullAt: "14:16", cost: "$21,90" });
  expect(hudOf(screen(PACE))?.cache).toEqual({ text: "55 min", cold: false, soon: false });
  expect(hudOf(screen(COLD))?.cache).toEqual({ text: "fría", cold: true, soon: false });
  expect(hudOf(screen(NO_EFFORT))).toEqual({ context: 25, cost: "$23,88" });
});

test("reads the bar at its narrowest", () => {
  expect(hudOf(screen(MINIMAL))).toEqual({
    context: 26,
    cache: { text: "fría", cold: true, soon: false },
  });
});

test("a cache about to go reads as soon", () => {
  expect(hudOf(" ◆ X · alto   CONTEXTO 5 %  CACHÉ 4:32")?.cache?.soon).toBe(true);
  expect(hudOf(" ◆ X · alto   CONTEXTO 5 %  CACHÉ 3 min")?.cache?.soon).toBe(true);
});

test("no bar, a bar far up the screen or a changed bar gives nothing or less, never an error", () => {
  expect(hudOf(undefined)).toBeNull();
  expect(hudOf("just text\nwith 40 % in it")).toBeNull();
  expect(hudOf(`${FULL}\n${"line\n".repeat(20)}`)).toBeNull();
  // A bar reworded: what still reads stays, the rest is left out.
  expect(hudOf(" ◆ Fable 5.2   CONTEXTO 18 %  CACHE-LEFT soon  GASTO $3,10")).toEqual({
    context: 18,
    cost: "$3,10",
  });
  expect(hudOf(" CONTEXTO 180 %  GASTO $1,00")).toEqual({ cost: "$1,00" });
  // One figure alone is a sentence of the conversation, not the bar.
  expect(hudOf("the hud said CONTEXTO 18 % a while ago")).toBeNull();
  // The context renamed: the cost still finds the bar.
  expect(hudOf(" ◆ Fable 5.2   WINDOW 18 %  CACHÉ 55 min  GASTO $3,10")).toEqual({
    cache: { text: "55 min", cold: false, soon: false },
    cost: "$3,10",
  });
});

test("tones follow the hud's own limits", () => {
  expect([49, 50, 84, 85].map(contextTone)).toEqual(["ok", "quiet", "quiet", "bad"]);
  expect([84, 85].map(windowTone)).toEqual(["info", "bad"]);
  expect(cacheTone({ text: "fría", cold: true, soon: false })).toBe("bad");
  expect(cacheTone({ text: "4:32", cold: false, soon: true })).toBe("quiet");
  expect(cacheTone({ text: "55 min", cold: false, soon: false })).toBe("plan");
});

// The frame of three rows the hud draws since 2026-11 (poneglyph plugins/hud core.ts `framed`),
// as real terminals and the hud's README drew it.
const frame = (top: string, row: string, bottom = "╰────────╯") =>
  `    ╭──────────╮\n    │ ROBIN ✓  │\n    ╰──────────╯\n✻ Cogitated for 9m 33s\n${top}\n${row}\n${bottom}\n\n───\n❯\n───\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`;
const REAL = frame(
  "╭─ SESIÓN ────┬─ TRABAJO ───────────────────┬─ CONTEXTO ──────┬─ LÍMITES ──────────────────────╮ [-]",
  "│  Fable 5.2  │ plan ▱▱▱▱▱▱▱▱ 6 sin cerrar  │ ███▉       39 % │ 5 h 12 % ↻ 4 h 47  semana 84 % │",
);
const NO_WORK = frame(
  "╭─ SESIÓN ────────────────────┬─ CONTEXTO ──────┬─ LÍMITES ────────────────────────────────────╮ [-]",
  "│  ◆ Opus 5.5 · medio   $2,93 │ ████▍      44 % │ 5 h █      17 % ↻ 4 h 47  semana █████  84 % │",
);
const WIDE = frame(
  "╭─ SESIÓN ────────────────────────────────────────────────────┬─ TRABAJO ──────────────────────────────────────────────────────────────────┬─ CONTEXTO ──────────────┬─ LÍMITES ────────────────────────────────────────────────╮",
  "│  ◆ Opus 5.5 · alto    caché caduca en 54 min   gasto $12,46 │ plan ▰▰▰▱▱▱▱▱ 4 de 12   CI 7/7   cobertura 82 %   tests ✓   2 agentes      │ ██▋        26 % de 200k │ 5 h █▉     31 % · renueva en 2 h 10   semana ▊      13 % │",
);
const NARROW = frame(
  "╭─ SESIÓN ─────────────────────────┬─ TRABAJO ───────────────────────────────────┬─ CONTEXTO ──┬─ LÍMITES ─────────────╮",
  "│  Opus 5.5   caché 54 min  $12,46 │ plan ▰▰▰▱▱▱▱▱ 4 de 12  tests ✓              │ █▌     26 % │ 5 h 31 %  semana 13 % │",
);

test("reads the hud's frame by its section titles", () => {
  expect(hudOf(REAL)).toEqual({ context: 39, work: "plan ▱▱▱▱▱▱▱▱ 6 sin cerrar" });
  // No work: TRABAJO is left out, and the cells after it keep their own titles.
  expect(hudOf(NO_WORK)).toEqual({ context: 44, cost: "$2,93" });
  expect(hudOf(WIDE)).toEqual({
    context: 26,
    cache: { text: "54 min", cold: false, soon: false },
    cost: "$12,46",
    work: "plan ▰▰▰▱▱▱▱▱ 4 de 12   CI 7/7   cobertura 82 %   tests ✓   2 agentes",
  });
  expect(hudOf(NARROW)).toMatchObject({
    context: 26,
    cost: "$12,46",
    work: "plan ▰▰▰▱▱▱▱▱ 4 de 12  tests ✓",
  });
});

test("reads when the window fills, in both of the frame's words", () => {
  const fills = (limits: string) =>
    hudOf(
      frame(
        "╭─ SESIÓN ──────┬─ CONTEXTO ─┬─ LÍMITES ─────────╮",
        `│  caché fría   │ █ 80 %     │ ${limits} │`,
      ),
    );
  expect(fills("5 h 91 % · se llena a las 16:40")).toEqual({
    context: 80,
    cache: { text: "fría", cold: true, soon: false },
    fullAt: "16:40",
  });
  expect(fills("5 h 91 % → 16:40")?.fullAt).toBe("16:40");
});

test("a box of the conversation without the hud's titles is not the hud", () => {
  expect(hudOf("    ╭──────────╮\n    │ CONTEXTO 40 % │\n    ╰──────────╯\n❯")).toBeNull();
});
