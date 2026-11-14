import { describe, expect, test } from "bun:test";
import type { QueryClient } from "@tanstack/react-query";
import type { AgendaEvent } from "../../../server/features/google/client.ts";
import type { Meeting } from "../../../shared/meetings.ts";
import type { Task } from "../../../shared/objectives.ts";
import { ApiError } from "../../api.ts";
import { failQuery, renderWith } from "../../test-render.tsx";
import { MailColumn, macTitle } from "./mail-column.tsx";
import { MeetingNoteView } from "./meeting-note.tsx";
import { TodayList } from "./today-list.tsx";
import { localDay, type MailItem } from "./today-model.ts";

const mail: MailItem = {
  account: "outlook",
  id: "42",
  key: "abc@example.test",
  from: "Ana Perez",
  subject: null,
  at: "2026-10-16T08:00:00Z",
  unread: true,
  flagged: true,
  snippet: null,
};

const read = (over: object) => ({
  isPending: false,
  isFetching: false,
  isError: false,
  error: null,
  data: undefined,
  refetch: () => {},
  ...over,
});

const column = (q: object, linked: string[] = []) =>
  renderWith(
    <MailColumn
      label="Work"
      provider="Outlook"
      q={read(q)}
      read={(d: { items: MailItem[]; total: number }) => d}
      open="42"
      linked={new Set(linked)}
      onOpen={() => {}}
      onTask={() => {}}
      errorTitle={macTitle}
    />,
  );

describe("a mail column", () => {
  test("a row opens in place, can be dragged, and says unread, flagged and no subject", async () => {
    const html = await column({ data: { items: [mail], total: 300 } });
    expect(html).toContain('draggable="true"');
    expect(html).toContain('data-thread="42"');
    expect(html).toContain('aria-current="true"');
    expect(html).toContain("(no subject)");
    expect(html).toContain("Flagged");
    expect(html).toContain("1 unread of 300");
    expect(html).toContain("Create task: (no subject)");
  });

  test("a mail already behind a task says so instead of offering another", async () => {
    const html = await column({ data: { items: [mail], total: 1 } }, ["abc@example.test"]);
    expect(html).toContain("In Today");
    expect(html).not.toContain("Create task");
  });

  test("“All work mail” sits under the list that scrolls, never inside it", async () => {
    const html = await column({ data: { items: [mail], total: 1 } });
    expect(html).toMatch(/lg:overflow-y-auto">.*<\/ol><\/div><button[^>]*>All work mail</s);
  });

  test("the inbox can be read again, and says so while it reads", async () => {
    const idle = await column({ data: { items: [mail], total: 1 } });
    expect(idle).toContain('aria-label="Read Work again"');
    const reading = await column({ data: { items: [mail], total: 1 }, isFetching: true });
    expect(reading).toContain('aria-label="Reading Work…"');
    expect(reading).toContain("animate-spin");
  });

  test("a closed Mail is named, never an empty inbox", async () => {
    const error = new ApiError(503, "mail_closed", "");
    const html = await column({ isError: true, error });
    expect(html).toContain("Open Mail to read Outlook");
    expect(html).toContain("Retry");
    expect(html).not.toContain("empty");
    expect(await column({ data: { disabled: true } })).toContain(
      "Outlook is turned off in this profile",
    );
  });
});

describe("“Today”", () => {
  const day = localDay(0);
  const at = (h: number) => new Date(Date.parse(day.from) + h * 3600_000).toISOString();
  const event: AgendaEvent = {
    source: "google",
    id: "g1",
    occurrence: null,
    title: "Sprint review",
    start: at(10),
    end: at(11),
    allDay: false,
    location: null,
    meet: "https://meet.example/x",
    link: "https://calendar.example/g1",
    attendees: [],
  };
  const task = (id: number, over: Partial<Task>): Task => ({
    id,
    title: `t${id}`,
    createdAt: day.from,
    closedAt: null,
    dueOn: null,
    dueHm: null,
    priority: 0,
    position: id,
    about: null,
    source: null,
    sourceKey: null,
    ...over,
  });
  const yesterday: Meeting = {
    id: 9,
    source: "outlook",
    eventKey: "o1",
    occurrence: null,
    title: "Yesterday committee",
    start: at(-14),
    end: at(-13),
    allDay: false,
    noteId: null,
    closedAt: null,
  };
  const render = (extra: [unknown[], unknown][] = [], setup?: Parameters<typeof renderWith>[2]) =>
    renderWith(
      <TodayList
        day={day}
        mailOf={(t) => (t.source === "mail:outlook" ? "moved" : null)}
        onNote={() => {}}
      />,
      [
        [["mac", "outlook", "agenda"], { disabled: true }],
        [["meetings", "open", day.from], { meetings: [yesterday] }],
        [
          ["objectives", "tasks", day.from],
          {
            tasks: [
              task(1, { title: "Call Luis", dueOn: day.day, dueHm: "12:30" }),
              task(2, { title: "Send offer", dueOn: "2020-01-01", priority: 1 }),
              task(3, { title: "Reply to Ana", source: "mail:outlook", sourceKey: "x@y" }),
            ],
          },
        ],
        ...extra,
      ],
      setup,
    );

  test("meetings and timed tasks by the clock, the rest by priority, and what earlier days left", async () => {
    const html = await render([[["google", "agenda"], { events: [event] }]]);
    expect(html.indexOf("Sprint review")).toBeLessThan(html.indexOf("Call Luis"));
    // The block carries no actions: Join lives in the meeting's note.
    expect(html).toMatch(
      /title="Sprint review, [^"]+, Google(, now)?\. Its note opens once the meeting is saved\."/,
    );
    expect(html).toContain("Mail moved");
    // What earlier days left sits under today's tasks: the meeting, then the overdue task.
    const carried = html.indexOf(">Carried over<");
    expect(html.indexOf("Reply to Ana")).toBeLessThan(carried);
    expect(carried).toBeLessThan(html.indexOf("Yesterday committee"));
    expect(html.indexOf("Yesterday committee")).toBeLessThan(html.indexOf("Send offer"));
    expect(html).toMatch(/\d+ days overdue/);
    // One meeting left open closes on its own row; the bulk close shows from two.
    expect(html).not.toContain("Close those from earlier days");
    // With no note and no recording the meeting is just its row: nothing to open.
    expect(html).not.toContain("aria-expanded");
  });

  test("a task done today is folded at the end, after what earlier days left", async () => {
    const html = await render([
      [
        ["objectives", "tasks", day.from],
        {
          tasks: [
            task(1, { title: "Open one" }),
            task(2, { title: "Done one", closedAt: day.from }),
            task(3, { title: "Late one", dueOn: "2020-01-01" }),
          ],
        },
      ],
    ]);
    expect(html).toContain("<details");
    expect(html.indexOf("Late one")).toBeLessThan(html.indexOf("Done one"));
    expect(html.indexOf("<details")).toBeLessThan(html.indexOf("Done one"));
    expect(html.indexOf("Open one")).toBeLessThan(html.indexOf("<details"));
  });

  test("a meeting with a recording or a note opens in place", async () => {
    const html = await render([
      [["meetings", "open", day.from], { meetings: [{ ...yesterday, noteId: "notes:a.md" }] }],
      [["transcripts"], { recordings: [] }],
    ]);
    expect(html).toContain('aria-expanded="false"');
  });

  test("a calendar that failed says so with its retry; one that is off says nothing", async () => {
    const html = await render([], failQuery(["google", "agenda"], undefined, "boom"));
    expect(html).toContain("Google: boom");
    expect(html).toContain("Retry");
    expect(html).not.toContain("Outlook:");
  });

  test("Outlook without the Calendars grant offers “Give permission”; Google never does", async () => {
    const missing = (key: unknown[], code: string) => (client: QueryClient) =>
      client
        .getQueryCache()
        .build(client, { queryKey: key })
        .setState({ status: "error", error: new ApiError(503, code, ""), fetchStatus: "idle" });
    const html = await render([], missing(["mac", "outlook", "agenda"], "not_granted"));
    expect(html).toContain("Outlook: AgenticMac needs permission");
    expect(html).toContain("Give permission");
    const google = await render([], missing(["google", "agenda"], "not_granted"));
    expect(google).not.toContain("Give permission");
    const closed = await render([], missing(["mac", "outlook", "agenda"], "timeout"));
    expect(closed).not.toContain("Give permission");
  });

  test("a calendar never connected says so, not its error code", async () => {
    const html = await render([], (client) =>
      client
        .getQueryCache()
        .build(client, { queryKey: ["google", "agenda"] })
        .setState({
          status: "error",
          error: new ApiError(401, "reconnect_required", "not connected", "google"),
          fetchStatus: "idle",
        }),
    );
    expect(html).toContain("Google: not connected");
    expect(html).not.toContain("reconnect_required");
  });
});

describe("a meeting's note", () => {
  const meeting: Meeting = {
    id: 4,
    source: "outlook",
    eventKey: "o4",
    occurrence: null,
    title: "Committee",
    start: "2026-10-16T09:00:00.000Z",
    end: "2026-10-16T10:00:00.000Z",
    allDay: false,
    noteId: "notes:Reunion 2026-10-16 abcd1234.md",
    closedAt: null,
  };
  const doc = (body: string) => ({
    doc: {
      id: meeting.noteId,
      source: "notes",
      rel: "Reunion 2026-10-16 abcd1234.md",
      title: "Meeting · Committee",
      description: null,
      mtime: 1,
      writable: true,
      body,
    },
  });
  const view = (body: string, made: { sourceKey: string }[]) =>
    renderWith(
      <MeetingNoteView meeting={meeting} noteId={meeting.noteId as string} onBack={() => {}} />,
      [
        [["memory", "doc", meeting.noteId], doc(body)],
        [["objectives", "tasks", "source", "meeting:4"], { tasks: made }],
      ],
    );

  test("counts the open lines not passed yet and edits the saved note", async () => {
    const html = await view("## Tasks\n- [ ] Send minutes\n- [ ] Call Ana\n- [x] Done\n", [
      { sourceKey: "call ana" },
    ]);
    expect(html).toContain("Move 1 to tasks");
    expect(html).toContain("Close meeting");
    expect(html).toContain("Send minutes");
    expect(html).toContain('aria-label="Content"');
  });

  test("nothing left to pass says so", async () => {
    const html = await view("- [ ] Call Ana\n", [{ sourceKey: "call ana" }]);
    expect(html).toContain("Nothing to move to tasks");
  });
});
