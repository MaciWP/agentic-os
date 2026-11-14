import { z } from "zod";
import type { ColumnAge } from "../../../shared/column-age.ts";
import { deadline } from "../../deadline.ts";
import { mapLimit } from "../google/client.ts";
import type { JiraClient } from "./client.ts";
import type { Ticket } from "./issues.ts";

// One page of an issue's changelog (GET /rest/api/3/issue/{key}/changelog).
const ChangelogPage = z.looseObject({
  total: z.number().int().nonnegative().optional(),
  isLast: z.boolean().optional(),
  values: z.array(
    z.looseObject({
      created: z.string(),
      items: z.array(
        z.looseObject({
          field: z.string(),
          fieldId: z.string().optional(),
          to: z.string().nullish(),
        }),
      ),
    }),
  ),
});

type AgeTicket = Pick<Ticket, "key" | "status" | "created" | "updated">;

const PAGE = 100;
// ponytail: 2,000 changes (20 pages); a ticket past it is an error, read from the end if one is.
const MAX_PAGES = 20;

// Reads every page of the ticket's changelog and keeps the latest change of `status` into the
// status it has now, by id (names come in the user's language).
export async function statusSince(
  jira: Pick<JiraClient, "request">,
  t: AgeTicket,
  signal: AbortSignal = deadline(),
): Promise<ColumnAge> {
  let since: number | null = null;
  let read = 0;
  for (let n = 0; ; n++) {
    if (n === MAX_PAGES) throw new Error(`${t.key}: changelog longer than ${MAX_PAGES} pages`);
    const page = await jira.request(
      ChangelogPage,
      `/rest/api/3/issue/${t.key}/changelog?startAt=${read}&maxResults=${PAGE}`,
      { signal },
    );
    for (const h of page.values) {
      const into = h.items.some((i) => (i.fieldId ?? i.field) === "status" && i.to === t.status.id);
      const at = Date.parse(h.created);
      if (into && !Number.isNaN(at) && (since === null || at >= since)) since = at;
    }
    read += page.values.length;
    if (page.values.length === 0 || page.isLast === true || read >= (page.total ?? Infinity)) break;
  }
  if (since !== null) return { since: new Date(since).toISOString(), from: "status" };
  const created = t.created ? Date.parse(t.created) : Number.NaN;
  if (Number.isNaN(created))
    return { error: `${t.key}: no status change and no creation date from Jira` };
  return { since: new Date(created).toISOString(), from: "created" };
}

// ponytail: 500 tickets kept, oldest dropped first; raise it if a board holds more.
const MAX_KEPT = 500;
const LIMIT = 5;

// Each ticket's age, kept in memory while its `updated` stays the same (a status change
// changes it). A failure is answered as that ticket's error and never kept, so the next load
// asks again. `read` is the Jira call, swappable in tests.
export function ageCache(
  jira: Pick<JiraClient, "request">,
  read: typeof statusSince = statusSince,
  max = MAX_KEPT,
) {
  const kept = new Map<string, { updated: string; age: ColumnAge }>();
  const one = async (t: AgeTicket, signal: AbortSignal): Promise<ColumnAge> => {
    const hit = kept.get(t.key);
    if (hit?.updated === t.updated) return hit.age;
    try {
      const age = await read(jira, t, signal);
      kept.delete(t.key);
      kept.set(t.key, { updated: t.updated, age });
      if (kept.size > max) kept.delete(kept.keys().next().value as string);
      return age;
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  };
  return {
    // One deadline for the whole board, every page of every ticket.
    ages: async (tickets: AgeTicket[]): Promise<Record<string, ColumnAge>> => {
      const signal = deadline();
      const list = await mapLimit(tickets, LIMIT, (t) => one(t, signal));
      return Object.fromEntries(tickets.map((t, i) => [t.key, list[i] as ColumnAge]));
    },
    size: () => kept.size,
  };
}
export type AgeCache = ReturnType<typeof ageCache>;
