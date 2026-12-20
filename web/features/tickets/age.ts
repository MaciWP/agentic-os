import { type ColumnAge, ColumnAges } from "../../../shared/column-age.ts";
import { plural, t } from "../../i18n.ts";

export type { ColumnAge };

const DAY_MS = 86_400_000;

// The board's `ages` read with zod: an Error when they do not parse or none came, so the page
// says so instead of drawing zeros.
export function readAges(raw: unknown): Record<string, ColumnAge> | Error {
  if (raw === undefined) return new Error(t("the server's answer had no ages"));
  const parsed = ColumnAges.safeParse(raw);
  return parsed.success
    ? parsed.data
    : new Error(t("unreadable ages: {error}", { error: parsed.error.message }));
}

// Whole days since `since`, at `now`.
export const daysSince = (since: string, now: number) =>
  Math.max(0, Math.floor((now - Date.parse(since)) / DAY_MS));

// A read age in words: "4 d" short, and the long form for names and tooltips.
export function ageWords(age: { since: string; from: "status" | "created" }, now: number) {
  const days = daysSince(age.since, now);
  const short = days === 0 ? t("today") : t("{n} d", { n: days });
  const long =
    age.from === "status"
      ? days === 0
        ? t("in column since today")
        : plural(days, { one: "{n} day in column", other: "{n} days in column" })
      : days === 0
        ? t("created today")
        : plural(days, { one: "{n} day since created", other: "{n} days since created" });
  return { days, short, long };
}
