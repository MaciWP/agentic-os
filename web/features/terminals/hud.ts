// What Poneglyph's hud mod draws at the foot of a Claude terminal, read from the screen's text:
// the figures that exist nowhere else per terminal (context, cache, cost, and
// when the 5-hour window fills at this pace). The 5-hour and week figures themselves come from
// the system read (server/features/system/plan-usage.ts), which is fresher than a screen.
// Every field is optional: a bar that changes its words loses a figure here, never the strip.
// ponytail: tied to the hud's wording; upgrade when the hud posts its figures to the app.

export type Tone = "ok" | "warn" | "bad" | "info" | "plan" | "quiet";
export type Hud = {
  // Percent of the context window in use.
  context?: number;
  // As the bar says it ("55 min", "1 h 00", "4:32"), or cold.
  cache?: { text: string; cold: boolean; soon: boolean };
  cost?: string;
  // "14:16": when the 5-hour window fills at this pace.
  fullAt?: string;
  // The work in hand as the frame's TRABAJO section says it ("plan ▰▰▱▱ 4 de 12  CI 7/7").
  work?: string;
};

// The context, by its long word or its short one.
const CONTEXT = /(?:CONTEXTO|\bctx)\s+[▀-▟\s]*?(\d{1,3})\s?%/;
const CACHE =
  /cach[ée]\s+(?:caduca en\s+)?(fr[ií]a|\d+\s?h(?:\s?\d{1,2})?|\d+\s?min|\d{1,2}:\d{2})/i;
const COST = /GASTO\s+(<?\$\d[\d.,]*)/;
const FULL = /lleno\s+(\d{1,2}:\d{2})/;
// The bar sits in the last rows; a number of rows above it is the conversation's own text.
const ROWS = 12;

// The hud as a frame of three rows (poneglyph plugins/hud core.ts `framed`): section titles on
// the top edge between `┬`, one cell each on the row below between `│`. A section with nothing
// to say is left out (no TRABAJO without work), so cells go by title, never by place.
const TITLED = /─ (?:SESIÓN|TRABAJO|CONTEXTO|LÍMITES) ─/;
const PERCENT = /(\d{1,3})\s?%/;
const MONEY = /(<?\$\d[\d.,]*)/;
const FILLS = /(?:se llena a las|→)\s+(\d{1,2}:\d{2})/;

function frameOf(lines: string[]): Record<string, string> | null {
  const at = lines.findLastIndex((l) => l.trimStart().startsWith("╭─") && TITLED.test(l));
  const row = lines[at + 1];
  if (at < 0 || !row) return null;
  // Cut at `╮`: the hud's fold button (" [-]") and any pane beside the frame are not its cells.
  const top = lines[at]?.trimStart().slice(1).split("╮")[0] ?? "";
  const titles = top.split("┬").map((t) => t.replaceAll("─", " ").trim());
  const cells = row
    .trimStart()
    .split("│")
    .slice(1, titles.length + 1);
  if (cells.length < titles.length) return null;
  return Object.fromEntries(titles.map((t, i) => [t, (cells[i] ?? "").trim()]));
}

function frameHud(cells: Record<string, string>): Hud {
  const session = cells.SESIÓN ?? "";
  const hud = figures(session);
  const cost = MONEY.exec(session)?.[1];
  if (cost) hud.cost = cost;
  const context = percentIn(PERCENT, cells.CONTEXTO);
  if (context !== undefined) hud.context = context;
  const fullAt = FILLS.exec(cells.LÍMITES ?? "")?.[1];
  if (fullAt) hud.fullAt = fullAt;
  if (cells.TRABAJO) hud.work = cells.TRABAJO;
  return hud;
}

const percentIn = (re: RegExp, text: string | undefined) => {
  const n = Number(re.exec(text ?? "")?.[1]);
  return Number.isFinite(n) && n <= 100 ? n : undefined;
};

export function hudOf(text: string | undefined): Hud | null {
  const lines = text?.split("\n").slice(-ROWS);
  if (!lines) return null;
  const frame = frameOf(lines);
  if (frame) return frameHud(frame);
  // The older one-row bar. Two of its figures on one line: a bar that renames one keeps the
  // others, and a sentence of the conversation that names one is not taken for the bar.
  const line = lines
    .toReversed()
    .find((l) => [CONTEXT, CACHE, COST, FULL].filter((r) => r.test(l)).length >= 2);
  if (!line) return null;
  const hud = figures(line);
  const context = percentIn(CONTEXT, line);
  if (context !== undefined) hud.context = context;
  return hud;
}

// The cache, cost and fill time a line of the hud says.
function figures(line: string): Hud {
  const hud: Hud = {};
  const cache = CACHE.exec(line)?.[1];
  if (cache) {
    const cold = /^fr/i.test(cache);
    // Under five minutes the bar shows a clock ("4:32") or its minutes.
    const minutes = /min/.test(cache) ? Number.parseInt(cache, 10) : null;
    hud.cache = {
      text: cache,
      cold,
      soon: cache.includes(":") || (minutes !== null && minutes < 5),
    };
  }
  const cost = COST.exec(line)?.[1];
  if (cost) hud.cost = cost;
  const fullAt = FULL.exec(line)?.[1];
  if (fullAt) hud.fullAt = fullAt;
  return hud;
}

// The hud's thresholds (poneglyph plugins/hud/hooks/core.ts contextTone, windowTone), with one
// change: amber is kept for a wait, so the hud's orange band (50 to 85) is grey here, said in bold
// from 70 by the strip, and a cache about to expire is grey too.
export const HUD_LIMITS = { contextOk: 50, contextWarn: 70, high: 85, cacheSoonMin: 5 } as const;
export const contextTone = (percent: number): Tone =>
  percent < HUD_LIMITS.contextOk ? "ok" : percent < HUD_LIMITS.high ? "quiet" : "bad";
export const windowTone = (percent: number): Tone => (percent < HUD_LIMITS.high ? "info" : "bad");
export const cacheTone = (cache: NonNullable<Hud["cache"]>): Tone =>
  cache.cold ? "bad" : cache.soon ? "quiet" : "plan";
