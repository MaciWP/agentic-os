import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { AgendaEvent } from "../../../server/features/google/client.ts";
import type { Meeting } from "../../../shared/meetings.ts";
import { LOCALE } from "../../locale.ts";
import { failQuery, renderWith } from "../../test-render.tsx";
import { TodayList } from "./today-list.tsx";
import { localDay, syncBody } from "./today-model.ts";

// The day by the clock as the server draws it: no width is measured, so one lane fits and
// every block is narrow.
describe("the day by the clock", () => {
  const day = localDay(0);
  // Now is 10:00 of that day whenever the test runs: the free time and "live" depend on it.
  const now = Date.parse(day.from) + 10 * 3600_000;
  const clock = spyOn(Date, "now");
  beforeAll(() => clock.mockReturnValue(now));
  afterAll(() => clock.mockRestore());
  // Minutes from now.
  const in_ = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const event = (id: string, title: string, start: string, end: string): AgendaEvent => ({
    source: "google",
    id,
    occurrence: null,
    title,
    start,
    end,
    allDay: false,
    location: null,
    meet: null,
    link: null,
    attendees: [],
  });
  const meeting = (id: number, e: AgendaEvent, over: Partial<Meeting> = {}): Meeting => ({
    id,
    source: "google",
    eventKey: e.id,
    occurrence: null,
    title: e.title,
    start: e.start,
    end: e.end,
    allDay: false,
    noteId: null,
    closedAt: null,
    ...over,
  });
  const render = (events: AgendaEvent[], meetings: Meeting[], fail = false) =>
    renderWith(
      <TodayList day={day} mailOf={() => null} onNote={() => {}} />,
      [
        [["mac", "outlook", "agenda"], { disabled: true }],
        [["meetings", "open", day.from], { meetings: [] }],
        [["objectives", "tasks", day.from], { tasks: [] }],
        ...(fail
          ? []
          : ([
              [["google", "agenda"], { events }],
              [
                ["meetings", "day", syncBody(day, { google: events, outlook: undefined })],
                { meetings },
              ],
            ] as [unknown[], unknown][])),
      ],
      fail ? failQuery(["google", "agenda"], undefined, "boom") : undefined,
    );
  const between = (html: string, from: string, to: string) =>
    html.slice(html.indexOf(from), to ? html.indexOf(to) : undefined);

  test("an overlap that does not fit sits under “At the same time”; the live block says now", async () => {
    const live = event("a", "Design review", in_(-10), in_(50));
    const other = event("b", "Planning", in_(-5), in_(40));
    const html = await render([live, other], [meeting(1, live), meeting(2, other)]);
    const line = between(
      html,
      'aria-label="The day by the clock"',
      'aria-label="At the same time"',
    );
    const rest = between(html, 'aria-label="At the same time"', 'aria-label="Tasks"');
    expect(line).toContain("Design review");
    expect(line).toMatch(/aria-label="Design review, [^"]+, Google, now"/);
    expect(line).toContain("ring-2");
    expect(rest).toContain("Planning");
    expect(line).not.toContain("Planning");
  });

  test("a closed block drops the tint and keeps its line; an open one is tinted", async () => {
    const open = event("a", "Daily", in_(-180), in_(-165));
    const shut = event("b", "Retro", in_(-120), in_(-60));
    const html = await render(
      [open, shut],
      [meeting(1, open), meeting(2, shut, { closedAt: in_(-50) })],
    );
    const block = (title: string) => {
      const at = html.indexOf(`>${title}<`);
      return html.slice(html.lastIndexOf("<li", at), at);
    };
    const tint = "bg-[var(--glass-selected)]";
    expect(block("Daily")).toContain(tint);
    expect(block("Retro")).not.toContain(tint);
    expect(block("Retro")).toContain("bg-white/[0.03]");
    expect(block("Retro")).toContain("border-[var(--border-hairline)]");
    expect(block("Retro")).not.toContain("opacity-55");
  });

  test("a block is one button that opens the note, with no actions of its own", async () => {
    const saved = event("a", "Early", in_(-600), in_(-590));
    const unsaved = event("b", "Sprint review", in_(60), in_(90));
    const html = await render([saved, unsaved], [meeting(1, saved)]);
    const line = between(html, 'aria-label="The day by the clock"', 'aria-label="Tasks"');
    // A meeting from midnight is today's: its own time, not "Until".
    expect(line).toContain('aria-label="Early, 12:00 AM–12:10 AM, Google"');
    expect(line).not.toMatch(/>(Notes|Close|Reopen|Join|Outlook)</);
    // Free time is not drawn: the empty hours say it.
    expect(line).not.toContain(">Free ");
    // Not saved yet: no note to open, so no button, and its title says why.
    const at = line.indexOf(">Sprint review<");
    const block = line.slice(line.lastIndexOf("<li", at), at);
    expect(block).not.toContain("<button");
    expect(block).toContain("Its note opens once the meeting is saved.");
  });

  test("a calendar that failed says so instead of a quiet empty line", async () => {
    const failed = await render([], [], true);
    expect(failed).toContain("Google: boom");
  });

  test("a timed meeting that runs past midnight sits with the all-day ones, not on the line", async () => {
    const night = event(
      "a",
      "On call",
      new Date(Date.parse(day.from) - 3600_000).toISOString(),
      in_(0),
    );
    const html = await render([night], [meeting(1, night)]);
    const band = between(html, 'aria-label="All day"', 'aria-label="The day by the clock"');
    expect(band).toContain("On call");
    expect(band).toContain("Until ");
    expect(between(html, 'aria-label="The day by the clock"', 'aria-label="Tasks"')).not.toContain(
      "On call",
    );
  });
});

// Now's time and an hour's label share the gutter, both centred on their lines.
describe("the gutter near now", () => {
  const day = localDay(0);
  // Made here, not when the file is collected: the block above restores its own spy.
  let clock: ReturnType<typeof spyOn<DateConstructor, "now">>;
  // 10:45: a quarter before 11, 10px at the shortest hour (40px), as the server draws it.
  beforeAll(() => {
    clock = spyOn(Date, "now").mockReturnValue(Date.parse(day.from) + (10 * 60 + 45) * 60_000);
  });
  afterAll(() => clock.mockRestore());

  test("the next hour's label gives way to now's time", async () => {
    const html = await renderWith(<TodayList day={day} mailOf={() => null} onNote={() => {}} />, [
      [["mac", "outlook", "agenda"], { disabled: true }],
      [["meetings", "open", day.from], { meetings: [] }],
      [["objectives", "tasks", day.from], { tasks: [] }],
      [["google", "agenda"], { events: [] }],
      [["meetings", "day", syncBody(day, { google: [], outlook: undefined })], { meetings: [] }],
    ]);
    const gutter = (hour: number) =>
      new RegExp(
        `>${new Intl.DateTimeFormat(LOCALE, { hour: "numeric" }).format(new Date(2026, 0, 1, hour))}<`,
      );
    expect(html).toMatch(gutter(10));
    expect(html).not.toMatch(gutter(11));
    expect(html).toMatch(gutter(12));
  });
});
