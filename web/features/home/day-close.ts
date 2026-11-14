// "Close the day" writes "- HH:MM Day closed" to today's journal; Home's "Since" reads the last
// such line back. The time is written in the user's locale (journal.ts `entryLine`), so both
// "19:40" and "07:40 PM" read, with any space before the AM/PM mark.

export const DAY_CLOSED = "Day closed";

// How many journals, newest first, are read back for a close before "Since" falls to midnight.
export const LOOK_BACK = 7;

const LINE = /^-\s+(\d{1,2})[:.](\d{2})(?:\s*([ap])\.?\s*m\.?)?\s+Day closed\s*$/i;

// The time of the last "Day closed" line in a journal's body, or null when it has none.
export function lastClosed(body: string): { h: number; m: number } | null {
  let found: { h: number; m: number } | null = null;
  for (const line of body.split(/\r?\n/)) {
    const hit = LINE.exec(line);
    if (!hit) continue;
    let h = Number(hit[1]);
    const m = Number(hit[2]);
    const half = hit[3]?.toLowerCase();
    if (half === "p" && h < 12) h += 12;
    if (half === "a" && h === 12) h = 0;
    if (h < 24 && m < 60) found = { h, m };
  }
  return found;
}

// A journal note's day from its id, "notes:Diario 2026-10-26.md" or "notes:Journal …".
const JOURNAL = /^notes:(?:Diario|Journal) (\d{4}-\d{2}-\d{2})\.md$/;
export function journalsOf<T extends { id: string }>(docs: T[]): (T & { day: string })[] {
  return docs
    .flatMap((d) => {
      const day = JOURNAL.exec(d.id)?.[1];
      return day ? [{ ...d, day }] : [];
    })
    .sort((a, b) => b.day.localeCompare(a.day));
}

// The local instant of "HH:MM" on that day.
export function closedAt(day: string, { h, m }: { h: number; m: number }): number {
  const [y = 0, mo = 1, d = 1] = day.split("-").map(Number);
  return new Date(y, mo - 1, d, h, m).getTime();
}
