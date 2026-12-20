// Count and time wording shared by every page.

import { LOCALE } from "./locale.ts";

export const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString(LOCALE)} ${n === 1 ? one : many}`;

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];
// "2 min ago" follows the language, as the sentences around it do.
const rtf = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto", style: "short" });

export function relativeTime(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  if (Number.isNaN(seconds)) return "";
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return rtf.format(Math.trunc(seconds / size), unit);
  }
  return rtf.format(0, "second");
}

const hhmm = new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" });

// "07:05": a time of day, from a timestamp in ms or an ISO string.
export const clockTime = (at: number | string) => hhmm.format(new Date(at));

// "1:05": a duration in whole seconds.
export const minSec = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

const oneDecimal = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });

// "40 ms", "1.5 s", "12 min", "20 h 42 min": a measured span, from milliseconds.
// Each unit is picked on the value already rounded, so 999.6 ms is "1 s", never "1000 ms".
export function msText(ms: number): string {
  if (Math.round(ms) < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 100) / 10;
  if (s < 60) return `${oneDecimal.format(s)} s`;
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

// "340 KiB", "1,2 MiB": a file's size, in the units the limits are written in, the number in
// the locale's digits and a space that never breaks from its unit.
export const byteSize = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${oneDecimal.format(bytes / 1024 / 1024)}\u00A0MiB`
    : `${Math.ceil(bytes / 1024)}\u00A0KiB`;
