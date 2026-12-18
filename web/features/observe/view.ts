import { byWorst, type PainReading } from "../../../shared/observe/pain.ts";
import { t } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";

// The entry rule (plan 010, U5): a pain shows its figure on /observe only once a second route
// reproduced it at the same cut. Each id maps to the room post that confirmed it; edit this map
// when a confirmation lands (DECISIONS.md TG1). Every other reading is named, never figured.
export const CONFIRMED: Readonly<Record<string, string>> = {
  // The weekly readings only; the projection has its own key below.
  A1: "47c37d06",
  B5: "3830c458",
  C1: "031bd8ea",
  // 111 of 203 at 2026-12-05T15:00Z; unchanged by the window-edge fix that followed.
  C5: "7857772b",
  D3: "9e182625",
  // Each card's own confirming post, as the lead mapped them in 8d12fadf.
  A2a: "15b279cb",
  A2b: "15b279cb",
  A3a: "15b279cb",
  A3b: "15b279cb",
  A5: "15b279cb",
  B1: "15b279cb",
  // The aggregation only.
  B4: "15b279cb",
  C3: "15b279cb",
  B2: "4b29a1f3",
  B9: "4b29a1f3",
  D1: "e5b928a0",
  D2: "e5b928a0",
  // The live figure, not the episodes.
  C6: "0b334974",
};
// A1's projection, its band and its "reaches 100 % on" line: owner-measured until a second route
// scores them (42356bb8 asks for it). null hides them.
export const PROJECTION_CONFIRMED: string | null = null;

// The register's four groups, in the page's order; a reading joins the one its id starts with.
export const GROUPS = [
  { letter: "A", title: t("Your work") },
  { letter: "B", title: "Poneglyph" },
  { letter: "C", title: "Agentic OS" },
  { letter: "D", title: t("Added by the crew") },
] as const;

export type Group = {
  letter: string;
  title: string;
  // Confirmed figures, worst first.
  shown: PainReading[];
  // No figure yet: since when each counts and when its first figure is due.
  counting: PainReading[];
  // A figure that no second route has reproduced yet: named, never drawn.
  waiting: PainReading[];
};

// The report's readings sorted into the page's groups, worst first across historical and live as
// `bin/aos pains` prints them (the report sorts each list apart). A1 has its own section (the
// quota chart), so it never repeats as a block.
export function groupsOf(readings: PainReading[]): Group[] {
  const sorted = [...readings].sort(byWorst);
  return GROUPS.map(({ letter, title }) => {
    const mine = sorted.filter((r) => r.id.startsWith(letter) && r.id !== "A1");
    return {
      letter,
      title,
      shown: mine.filter((r) => r.value !== null && r.id in CONFIRMED),
      counting: mine.filter((r) => r.value === null),
      waiting: mine.filter((r) => r.value !== null && !(r.id in CONFIRMED)),
    };
  }).filter((g) => g.shown.length + g.counting.length + g.waiting.length > 0);
}

const NUM = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });

// A figure in its unit: "14.8 %", "460", "33.9 h". A count needs no unit word.
export function valueText(value: number, unit: string): string {
  if (unit === "count") return NUM.format(value);
  return `${NUM.format(value)} ${unit}`;
}

export type Change =
  | { kind: "none"; text: string }
  | { kind: "change"; text: string; worse: boolean | null };

// The figure against the window before, in the figure's own unit, never as a share: a share of a
// small number reads louder than it is. The reason the two cannot be compared wins.
export function changeOf(r: PainReading): Change {
  if (r.notComparable) return { kind: "none", text: r.notComparable };
  if (r.value === null) return { kind: "none", text: t("no figure yet") };
  if (r.previous === null) return { kind: "none", text: t("nothing before to compare") };
  const d = r.value - r.previous;
  if (Math.abs(d) < 0.05)
    return {
      kind: "change",
      text: r.previousAt ? t("same as a week before") : t("same as the window before"),
      worse: null,
    };
  const unit = r.unit === "count" ? "" : r.unit === "%" ? t(" points") : ` ${r.unit}`;
  const worse = r.better === "lower" ? d > 0 : d < 0;
  const delta = `${d > 0 ? "+" : "−"}${NUM.format(Math.abs(d))}${unit}`;
  return {
    kind: "change",
    text: r.previousAt
      ? t("{delta} against a week before", { delta })
      : t("{delta} against the window before", { delta }),
    worse,
  };
}

const DAY = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short", timeZone: "UTC" });
const MOMENT = new Intl.DateTimeFormat(LOCALE, {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
  hourCycle: "h23",
});

// When a figure is from: "29 Nov – 6 Dec 12:46 UTC" for a window, "read 6 Dec 12:46 UTC" for a
// live snapshot. UTC, as the cut is typed (`--until`) and the register quotes it.
export function spanText(r: Pick<PainReading, "since" | "at">): string {
  const at = `${MOMENT.format(new Date(r.at))} UTC`;
  return r.since ? `${DAY.format(new Date(r.since))} – ${at}` : t("read {moment}", { moment: at });
}

export const weekText = (iso: string) => DAY.format(new Date(iso));

export const momentText = (iso: string) => `${MOMENT.format(new Date(iso))} UTC`;

// The weekly series as one sentence, for the chart's accessible name and its tooltip.
export function seriesText(r: Pick<PainReading, "series" | "unit">): string {
  if (!r.series.length) return t("no weekly history yet");
  return r.series
    .map(
      (p) =>
        `${weekText(p.weekStart)}: ${p.value === null ? t("no data") : valueText(p.value, r.unit)}`,
    )
    .join(", ");
}

// ISO times inside a server sentence ("counting since 2026-12-06T12:31:00.000Z; …") as the
// page writes times elsewhere; the rest of the sentence stays the server's.
const ISO_IN_TEXT = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z/g;
export const timesIn = (text: string) =>
  text.replace(ISO_IN_TEXT, (iso) => {
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? iso : momentText(new Date(ms).toISOString());
  });
