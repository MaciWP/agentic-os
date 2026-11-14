import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import { ageCache, statusSince } from "./changelog.ts";

// A Jira that answers each changelog path from `pages` (by key and startAt) through the real
// schema, and counts the calls.
function fakeJira(pages: Record<string, unknown[]>) {
  const paths: string[] = [];
  return {
    paths,
    request: async <S extends z.ZodType>(schema: S, path: string) => {
      paths.push(path);
      const m = /issue\/([A-Z]+-\d+)\/changelog\?startAt=(\d+)/.exec(path);
      const list = pages[m?.[1] ?? ""] ?? [];
      const at = list.findIndex((p) => (p as { startAt?: number }).startAt === Number(m?.[2]));
      if (at === -1) throw new Error(`Jira 404 on ${path}`);
      return schema.parse(list[at]) as z.infer<S>;
    },
  };
}

const change = (created: string, to: string, field = "status") => ({
  created,
  items: [
    { field, fieldtype: "jira", fieldId: field, from: "1", fromString: "x", to, toString: "y" },
  ],
});
const t = (over: Record<string, unknown> = {}) => ({
  key: "ABC-1",
  status: { id: "3", name: "En curso", category: "indeterminate" },
  created: "2026-09-01T10:00:00.000+0200",
  updated: "2026-10-20T10:00:00.000+0200",
  ...over,
});

describe("statusSince", () => {
  test("reads every page and keeps the latest move into the current status, by id", async () => {
    const jira = fakeJira({
      "ABC-1": [
        {
          startAt: 0,
          total: 4,
          isLast: false,
          values: [
            change("2026-09-02T09:00:00.000+0200", "3"),
            change("2026-09-03T09:00:00.000+0200", "5"),
          ],
        },
        {
          startAt: 2,
          total: 4,
          isLast: true,
          values: [
            change("2026-10-05T09:00:00.000+0200", "3"),
            // Another field that ends in the same id is not a status change.
            change("2026-10-09T09:00:00.000+0200", "3", "priority"),
          ],
        },
      ],
    });
    expect(await statusSince(jira, t())).toEqual({
      since: "2026-10-05T07:00:00.000Z",
      from: "status",
    });
    expect(jira.paths).toEqual([
      "/rest/api/3/issue/ABC-1/changelog?startAt=0&maxResults=100",
      "/rest/api/3/issue/ABC-1/changelog?startAt=2&maxResults=100",
    ]);
  });

  test("with no move into the status, the age counts from `created` and says so", async () => {
    const jira = fakeJira({
      "ABC-1": [
        { startAt: 0, isLast: true, values: [change("2026-09-02T09:00:00.000+0200", "5")] },
      ],
    });
    expect(await statusSince(jira, t())).toEqual({
      since: "2026-09-01T08:00:00.000Z",
      from: "created",
    });
  });

  test("with no move and no `created`, it is an error, never a zero", async () => {
    const jira = fakeJira({ "ABC-1": [{ startAt: 0, isLast: true, values: [] }] });
    const age = await statusSince(jira, t({ created: undefined }));
    expect(age).toEqual({ error: "ABC-1: no status change and no creation date from Jira" });
  });

  test("a page that is not a changelog fails the read", async () => {
    const jira = fakeJira({ "ABC-1": [{ startAt: 0, isLast: true, histories: [] }] });
    expect(statusSince(jira, t())).rejects.toThrow();
  });
});

describe("ageCache", () => {
  const page = (when: string) => [{ startAt: 0, isLast: true, values: [change(when, "3")] }];

  test("keeps an age while `updated` stays; a new `updated` reads it again", async () => {
    const jira = fakeJira({ "ABC-1": page("2026-10-05T09:00:00.000+0200") });
    const cache = ageCache(jira);
    await cache.ages([t()]);
    await cache.ages([t()]);
    expect(jira.paths).toHaveLength(1);
    await cache.ages([t({ updated: "2026-10-21T10:00:00.000+0200" })]);
    expect(jira.paths).toHaveLength(2);
  });

  test("one ticket's failure is its own error, never kept, and the others still come", async () => {
    const jira = fakeJira({ "ABC-1": page("2026-10-05T09:00:00.000+0200") });
    const cache = ageCache(jira);
    const two = [t(), t({ key: "ABC-2" })];
    const first = await cache.ages(two);
    expect(first["ABC-1"]).toEqual({ since: "2026-10-05T07:00:00.000Z", from: "status" });
    expect(first["ABC-2"]).toEqual({
      error: "Jira 404 on /rest/api/3/issue/ABC-2/changelog?startAt=0&maxResults=100",
    });
    await cache.ages(two);
    // ABC-1 came from the cache; ABC-2 was asked again.
    expect(jira.paths.filter((p) => p.includes("ABC-2"))).toHaveLength(2);
    expect(jira.paths.filter((p) => p.includes("ABC-1"))).toHaveLength(1);
  });

  test("keeps at most `max` tickets, dropping the oldest first", async () => {
    const when = "2026-10-05T09:00:00.000+0200";
    const jira = fakeJira({ "ABC-1": page(when), "ABC-2": page(when), "ABC-3": page(when) });
    const cache = ageCache(jira, statusSince, 2);
    await cache.ages([t(), t({ key: "ABC-2" }), t({ key: "ABC-3" })]);
    expect(cache.size()).toBe(2);
    await cache.ages([t({ key: "ABC-3" })]);
    await cache.ages([t()]);
    expect(jira.paths.filter((p) => p.includes("ABC-1"))).toHaveLength(2);
    expect(jira.paths.filter((p) => p.includes("ABC-3"))).toHaveLength(1);
  });
});
