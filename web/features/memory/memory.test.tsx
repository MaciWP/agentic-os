import { describe, expect, test } from "bun:test";
import { failQuery, renderWith } from "../../test-render.tsx";
import { ticket } from "../home/test-fixtures.ts";
import { NotesDesk } from "./desk.tsx";
import { type Doc, HARNESS_SOURCES, snippetParts } from "./queries.ts";

const doc = (over: Partial<Doc>): Doc => ({
  id: "notes:a.md",
  source: "notes",
  rel: "a.md",
  title: "A",
  description: null,
  mtime: Date.now(),
  writable: true,
  body: "# A\n<script>x</script>\n",
  ...over,
});

describe("snippets", () => {
  test("server marks become highlighted runs; stray marks are dropped", () => {
    expect(snippetParts("a \u0002migration\u0003 b")).toEqual([
      { text: "a ", mark: false },
      { text: "migration", mark: true },
      { text: " b", mark: false },
    ]);
    expect(snippetParts("x\u0003y\u0002z")).toEqual([
      { text: "xy", mark: false },
      { text: "z", mark: false },
    ]);
  });
});

describe("Notes desk", () => {
  const T0 = new Date("2026-10-05T09:00:00").getTime();
  const notes = [
    doc({ id: "notes:ABC-1.md", rel: "ABC-1.md", title: "ABC-1 · Export", mtime: T0 + 3 }),
    doc({ id: "notes:loose.md", rel: "loose.md", title: "Loose idea", mtime: T0 + 2 }),
    doc({ id: "notes:NOTA-0.md", rel: "NOTA-0.md", title: "NOTA-0 template", mtime: T0 + 1 }),
  ];
  const harnessDoc = doc({
    id: "claude-memory:m.md",
    source: "claude-memory",
    rel: "m.md",
    title: "Memoria",
    mtime: T0,
    writable: false,
  });
  const seed = (tickets: unknown, extra: [unknown[], unknown][] = []): [unknown[], unknown][] => [
    [["memory", "docs", "notes"], { docs: notes }],
    [["memory", "docs", "memory"], { docs: [] }],
    [["memory", "docs", "prompts"], { docs: [] }],
    ...HARNESS_SOURCES.map((s): [unknown[], unknown] => [
      ["memory", "docs", s],
      { docs: s === "claude-memory" ? [harnessDoc] : [] },
    ]),
    [
      ["memory", "sources"],
      {
        sources: [
          {
            id: "claude-memory",
            label: "Claude Code · memory",
            writable: false,
            count: 1,
            missing: false,
          },
        ],
      },
    ],
    [["tickets"], tickets],
    [["tickets", "team"], { jql: "j", tickets: [], me: null }],
    ...extra,
  ];
  const mine = { jql: "j", tickets: [{ ...ticket("ABC-1", "indeterminate"), summary: "Export" }] };
  const sections = (html: string) =>
    [...html.matchAll(/<section aria-label="([^"]+)">/g)].map((m) => m[1]);
  const pills = (html: string) => html.match(/class="pill inline-flex/g)?.length ?? 0;

  test("by ticket by default: only the user's projects count, and loose notes go last", async () => {
    const html = await renderWith(<NotesDesk search={{}} />, seed(mine));
    expect(sections(html)).toEqual(["ABC-1", "No ticket"]);
    expect(html).toContain(">Notes</h1>");
    expect(html).toMatch(/aria-pressed="true"[^>]*>By ticket</);
    // The key is said once, in its group's head, never again on the group's rows.
    expect(pills(html)).toBe(0);
    expect(html).toContain('aria-label="Notes by last change over 13 weeks: Notes ');
  });

  test("by day on demand, and without Jira the list says why it goes by day", async () => {
    const byDay = await renderWith(<NotesDesk search={{ v: "day" }} />, seed(mine));
    expect(sections(byDay)).toEqual(["2026-10-05"]);
    expect(pills(byDay)).toBe(1);
    const off = await renderWith(<NotesDesk search={{}} />, seed({ disabled: true }));
    expect(off).toContain("Jira is not configured.");
    expect(off).toContain("Jira tickets not loaded, so notes are grouped by day.");
    expect(off).toMatch(/aria-pressed="true"[^>]*>By day</);
    expect(sections(off)).toEqual(["2026-10-05"]);
  });

  test("a ticket is called not the user's only once the team's tickets were read", async () => {
    const other = doc({ id: "notes:ABC-2.md", rel: "ABC-2.md", title: "ABC-2 · Login" });
    const withOther = (seeded: [unknown[], unknown][]) =>
      seeded.map(([key, value]): [unknown[], unknown] =>
        key.join() === "memory,docs,notes" ? [key, { docs: [...notes, other] }] : [key, value],
      );
    const read = await renderWith(<NotesDesk search={{}} />, withOther(seed(mine)));
    expect(read).toContain("ABC-2 · not among your tickets");
    const failed = await renderWith(
      <NotesDesk search={{}} />,
      withOther(seed(mine)).filter(([key]) => key.join() !== "tickets,team"),
      failQuery(["tickets", "team"], undefined, "jira 502"),
    );
    expect(failed).not.toContain("not among your tickets");
    expect(failed).toContain("ABC-2 · no team data");
  });

  test("with Jira unread, the configured project still sends a ticket's line to its note", async () => {
    const atlassian = {
      provider: "atlassian",
      status: "error",
      account: null,
      detail: null,
      project: "ABC",
    };
    const html = await renderWith(
      <NotesDesk search={{}} />,
      seed(undefined, [[["connections"], { connections: [atlassian] }]]).filter(
        ([key]) => key.join() !== "tickets",
      ),
      failQuery(["tickets"], undefined, "jira 502"),
    );
    expect(html).toContain("name ABC-123 to file it under the ticket");
  });

  test("a failed refetch keeps the desk and the open note, with a warning above", async () => {
    const open = { ...notes[0], body: "# ABC-1 · Export\n\n- 09:00 done\n" } as Doc;
    const kept = await renderWith(
      <NotesDesk search={{ id: open.id }} />,
      seed(mine, [
        [["memory", "doc", open.id], { doc: open }],
        [["memory", "search", "ABC-1"], { hits: [] }],
      ]),
      failQuery(["memory", "docs", "notes"], { docs: notes }, "disk gone"),
    );
    expect(kept).toContain(
      'Could not refresh; what you see may be out of date: <span data-i18n="server">disk gone</span>',
    );
    expect(kept).toContain(">Edit<");
    expect(kept).toContain("Export");
    // Never read at all: nothing to keep, so the error takes the page.
    const blank = await renderWith(
      <NotesDesk search={{}} />,
      seed(mine).filter(([key]) => key.join() !== "memory,docs,notes"),
      failQuery(["memory", "docs", "notes"]),
    );
    expect(blank).toContain("Could not load the data");
    expect(blank).not.toContain("Note list");
  });

  test("a source not found says so beside its label in the river, never in the chart", async () => {
    const html = await renderWith(
      <NotesDesk search={{}} />,
      seed(mine).map(([key, value]): [unknown[], unknown] =>
        key.join() === "memory,sources"
          ? [
              key,
              {
                sources: [
                  { id: "codex", label: "Codex", writable: false, count: 0, missing: true },
                ],
              },
            ]
          : [key, value],
      ),
    );
    expect(html).toContain(">Codex · not found</span>");
    const chart = html.indexOf('role="img"');
    expect(html.slice(chart, html.indexOf("</section>", chart))).not.toContain("not found");
  });

  test("a harness note reads as Markdown, read-only, its raw HTML never rendered", async () => {
    const html = await renderWith(
      <NotesDesk search={{ id: harnessDoc.id }} />,
      seed(mine, [
        [["memory", "doc", harnessDoc.id], { doc: harnessDoc }],
        [["memory", "search", "Memoria"], { hits: [] }],
      ]),
    );
    expect(html).toContain("Read only");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain(">Edit<");
  });

  test("a note of the user's opens to read, with its ticket and an edit button", async () => {
    const open = { ...notes[0], body: "# ABC-1 · Export\n\n- 09:00 done\n" } as Doc;
    const html = await renderWith(
      <NotesDesk search={{ id: open.id }} />,
      seed(mine, [
        [["memory", "doc", open.id], { doc: open }],
        [["memory", "search", "ABC-1"], { hits: [] }],
      ]),
    );
    expect(html).toContain(">Edit<");
    expect(html).not.toContain("<textarea");
    expect(html).toContain("Same ticket");
    expect(html).toContain("Export");
  });
});
