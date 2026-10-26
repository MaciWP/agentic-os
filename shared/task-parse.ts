import { type Language, LOCALES } from "./language.ts";

// What a task line says beyond its title, read by fixed rules (no AI) in the configured
// language: a day, a time, urgency and the ticket it is about. Each find is a chip the user can remove; a removed chip's words
// stay in the title. Nothing found means the defaults: no day (today), no time, normal.

export type ChipKind = "day" | "time" | "priority" | "about";
export type Chip = { kind: ChipKind; label: string };
export type ParsedTask = {
  title: string;
  dueOn: string | null;
  dueHm: string | null;
  priority: 0 | 1;
  about: string | null;
  chips: Chip[];
};

// Accents fold to plain letters, one character for one, so match offsets stay the same.
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const foldKeep = (s: string) =>
  [...s].map((ch) => (fold(ch).length === 1 ? fold(ch) : ch.toLowerCase())).join("");

const pad = (n: number) => String(n).padStart(2, "0");
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const plus = (now: Date, days: number) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);

type Find = { kind: ChipKind; start: number; end: number; keep?: boolean } & (
  | { kind: "day"; date: Date }
  | { kind: "time"; hm: string }
  | { kind: "priority" }
  | { kind: "about"; key: string }
);
type Day = { m: RegExpExecArray; date: Date };
type Time = { m: RegExpExecArray; hm: string };

// The next one of a weekday (0 is Sunday): on a Friday, "Friday" is a week from today.
const nextWeekday = (now: Date, weekday: number) =>
  plus(now, (weekday - now.getDay() + 7) % 7 || 7);
// A day and month already gone this year is next year's.
const onDate = (now: Date, mo: number, d: number) => {
  const date = new Date(now.getFullYear(), mo, d);
  if (date.getMonth() !== mo) return null;
  return date < plus(now, 0) ? new Date(now.getFullYear() + 1, mo, d) : date;
};
// A day of the month already gone is next month's.
const onNth = (now: Date, d: number) => {
  if (d < 1 || d > 31) return null;
  for (let k = d < now.getDate() ? 1 : 0; k < 3; k++) {
    const date = new Date(now.getFullYear(), now.getMonth() + k, d);
    if (date.getDate() === d) return date;
  }
  return null;
};
const dated = (m: RegExpExecArray | null, date: Date | null) => (m && date ? { m, date } : null);
// "at 4" is four in the afternoon at work.
const afternoon = (h: number) => (h >= 1 && h <= 7 ? h + 12 : h);

// The words each language's rules read, longest first inside each kind: "pasado mañana"
// before "mañana". Text arrives folded: lower case, no accents.
type Rules = {
  day: (t: string, now: Date) => Day | null;
  time: (t: string) => Time | null;
  urgent: RegExp;
  words: [today: string, tomorrow: string, afterTomorrow: string];
};

const ES_WEEKDAYS = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
const EN_WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const RULES: Record<Language, Rules> = {
  es: {
    day(t, now) {
      const after = /\bpasado manana\b/.exec(t);
      if (after) return { m: after, date: plus(now, 2) };
      // "por la mañana" is a time of day, not tomorrow.
      const tomorrow = /(?<!\b(?:la|esta|de) )\bmanana\b/.exec(t);
      if (tomorrow) return { m: tomorrow, date: plus(now, 1) };
      const today = /\bhoy\b/.exec(t);
      if (today) return { m: today, date: plus(now, 0) };
      const weekday =
        /\b(?:(?:el|este|proximo|el proximo) )?(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/.exec(
          t,
        );
      if (weekday)
        return { m: weekday, date: nextWeekday(now, ES_WEEKDAYS.indexOf(weekday[1] as string)) };
      const slash = /\b([0-3]?\d)\/([01]?\d)\b/.exec(t);
      if (slash) return dated(slash, onDate(now, Number(slash[2]) - 1, Number(slash[1])));
      const nth = /\bel (?:dia )?([0-3]?\d)\b(?!:)/.exec(t);
      return nth ? dated(nth, onNth(now, Number(nth[1]))) : null;
    },
    time(t) {
      const clock = /\b(?:a las? )?([01]?\d|2[0-3]):([0-5]\d)\s*h?\b/.exec(t);
      if (clock) {
        const h = Number(clock[1]);
        return { m: clock, hm: `${pad(/^a las? /.test(clock[0]) ? afternoon(h) : h)}:${clock[2]}` };
      }
      const atHour = /\ba las? ([01]?\d|2[0-3])(?:\s*h\b)?(?! ?[:\d])( de la manana)?/.exec(t);
      if (atHour) {
        // "a las 4 de la mañana" says it is not the afternoon.
        const h = Number(atHour[1]);
        return { m: atHour, hm: `${pad(atHour[2] ? h : afternoon(h))}:00` };
      }
      const hourH = /\b([01]?\d|2[0-3])h\b/.exec(t);
      return hourH ? { m: hourH, hm: `${pad(Number(hourH[1]))}:00` } : null;
    },
    urgent: /(?<!\bno )\b(urgente|importante)\b|(?:^|\s)(!+)(?=\s|$)|(?<=\S)(!+)$/,
    words: ["hoy", "mañana", "pasado mañana"],
  },
  en: {
    day(t, now) {
      const after = /\b(?:the )?day after tomorrow\b/.exec(t);
      if (after) return { m: after, date: plus(now, 2) };
      const tomorrow = /\btomorrow\b/.exec(t);
      if (tomorrow) return { m: tomorrow, date: plus(now, 1) };
      const today = /\b(?:today|tonight)\b/.exec(t);
      if (today) return { m: today, date: plus(now, 0) };
      const weekday =
        /\b(?:(?:on|this|next) )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(
          t,
        );
      if (weekday)
        return { m: weekday, date: nextWeekday(now, EN_WEEKDAYS.indexOf(weekday[1] as string)) };
      // Month first, as en-US writes it.
      const slash = /\b([01]?\d)\/([0-3]?\d)\b/.exec(t);
      if (slash) return dated(slash, onDate(now, Number(slash[1]) - 1, Number(slash[2])));
      const nth = /\b(?:on )?the ([0-3]?\d)(?:st|nd|rd|th)\b/.exec(t);
      return nth ? dated(nth, onNth(now, Number(nth[1]))) : null;
    },
    time(t) {
      const half = (h: number, ap: string) => (h % 12) + (ap === "pm" ? 12 : 0);
      const clock = /\b(?:at )?([01]?\d|2[0-3]):([0-5]\d)(?:\s*(am|pm)\b)?/.exec(t);
      if (clock) {
        const h = Number(clock[1]);
        const hour = clock[3] ? half(h, clock[3]) : /^at /.test(clock[0]) ? afternoon(h) : h;
        return { m: clock, hm: `${pad(hour)}:${clock[2]}` };
      }
      const ampm = /\b(?:at )?(1[0-2]|0?[1-9])\s*(am|pm)\b/.exec(t);
      if (ampm) return { m: ampm, hm: `${pad(half(Number(ampm[1]), ampm[2] as string))}:00` };
      const atHour = /\bat ([01]?\d|2[0-3])\b(?! ?[:\d])/.exec(t);
      return atHour ? { m: atHour, hm: `${pad(afternoon(Number(atHour[1])))}:00` } : null;
    },
    urgent: /(?<!\bnot )\b(urgent|important|asap)\b|(?:^|\s)(!+)(?=\s|$)|(?<=\S)(!+)$/,
    words: ["today", "tomorrow", "day after tomorrow"],
  },
};

const dayLabel = (d: Date, now: Date, language: Language) => {
  const diff = Math.round((plus(d, 0).getTime() - plus(now, 0).getTime()) / 86_400_000);
  const word = RULES[language].words[diff];
  if (word) return word;
  const parts = { weekday: "short", day: "numeric", month: "short" } as const;
  return d.toLocaleDateString(LOCALES[language], parts);
};

function finds(text: string, now: Date, rules: Rules): Find[] {
  const t = foldKeep(text);
  const out: Find[] = [];
  const at = (m: RegExpExecArray) => ({ start: m.index, end: m.index + m[0].length });
  const day = rules.day(t, now);
  if (day) out.push({ kind: "day", ...at(day.m), date: day.date });
  const time = rules.time(t);
  if (time) out.push({ kind: "time", ...at(time.m), hm: time.hm });

  const urgent = rules.urgent.exec(t);
  if (urgent) {
    const word = Boolean(urgent[1]);
    const start = urgent.index + (urgent[0].length - urgent[0].trimStart().length);
    // A word stays in the title: "review contract urgent" still reads right.
    out.push({ kind: "priority", start, end: urgent.index + urgent[0].length, keep: word });
  }

  const key = /\b[A-Z][A-Z0-9_]+-\d+\b/.exec(text);
  if (key) out.push({ kind: "about", ...at(key), keep: true, key: key[0] });
  return out;
}

export function parseTask(
  text: string,
  now = new Date(),
  drop: ReadonlySet<ChipKind> = new Set(),
  language: Language = "en",
): ParsedTask {
  const found = finds(text, now, RULES[language]).filter((f) => !drop.has(f.kind));
  const cut = found.filter((f) => !f.keep).sort((a, b) => b.start - a.start);
  let title = text;
  for (const f of cut) title = `${title.slice(0, f.start)} ${title.slice(f.end)}`;
  title = title
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/^[\s,.;:-]+|[\s,;:-]+$/g, "");
  const parsed: ParsedTask = {
    title: title || text.trim(),
    dueOn: null,
    dueHm: null,
    priority: 0,
    about: null,
    chips: [],
  };
  for (const f of found) {
    if (f.kind === "day") {
      parsed.dueOn = isoDay(f.date);
      parsed.chips.push({ kind: "day", label: dayLabel(f.date, now, language) });
    } else if (f.kind === "time") {
      parsed.dueHm = f.hm;
      parsed.chips.push({ kind: "time", label: f.hm });
    } else if (f.kind === "priority") {
      parsed.priority = 1;
      parsed.chips.push({ kind: "priority", label: "priority" });
    } else {
      parsed.about = f.key;
      parsed.chips.push({ kind: "about", label: f.key });
    }
  }
  // A time with no day is today's.
  if (parsed.dueHm && !parsed.dueOn) parsed.dueOn = isoDay(now);
  return parsed;
}
