import { describe, expect, test } from "bun:test";
import type { Meeting } from "../../../shared/meetings.ts";
import { renderWith } from "../../test-render.tsx";
import { CarriedOver, latest, MeetingDetail } from "./carried-over.tsx";

const meeting: Meeting = {
  id: 7,
  source: "outlook",
  eventKey: "o7",
  occurrence: null,
  title: "Committee",
  start: "2026-10-26T09:00:00.000Z",
  end: "2026-10-26T10:00:00.000Z",
  allDay: false,
  noteId: "notes:Reunion abcd.md",
  closedAt: null,
};
const rec = (over: object = {}) => ({
  id: "r1",
  meetingId: 7,
  status: "ready",
  error: null,
  createdAt: "2026-10-26T09:00:00.000Z",
  ...over,
});
const note = (body: string) => [
  ["memory", "doc", meeting.noteId],
  {
    doc: {
      id: meeting.noteId,
      source: "notes",
      rel: "Reunion abcd.md",
      title: "Meeting · Committee",
      description: null,
      mtime: 1,
      writable: true,
      body,
    },
  },
];
const made = (keys: string[]): [unknown[], unknown] => [
  ["objectives", "tasks", "source", "meeting:7"],
  { tasks: keys.map((sourceKey) => ({ sourceKey })) },
];
const proposals = {
  proposals: {
    summary: "We agreed the rollout date.",
    items: [
      { id: "a1", kind: "action", text: "Send the minutes", decision: null },
      {
        id: "a2",
        kind: "action",
        text: "Book the room",
        decision: { state: "accepted", at: "2026-10-26T11:00:00.000Z" },
      },
    ],
  },
  reviewAt: null,
};
const detail = (
  recording: ReturnType<typeof rec> | null,
  known: "pending" | "error" | "success",
  data: [unknown[], unknown][],
) =>
  renderWith(
    <MeetingDetail meeting={meeting} recording={recording} known={known} run={() => {}} />,
    data,
  );

describe("a carried-over meeting, opened", () => {
  test("with a ready recording: its summary and proposals, never the note's lines", async () => {
    // The note holds the same work as a checklist line: offering it too would make it twice.
    const html = await detail(rec(), "success", [
      [["transcripts", "r1", "proposals"], proposals],
      note("- [ ] Send the minutes\n") as [unknown[], unknown],
      made([]),
    ]);
    expect(html).toContain("We agreed the rollout date.");
    expect(html).toContain("Accept");
    expect(html).toContain("Accepted: task created");
    expect(html).not.toContain("Add as task");
  });

  test("with no recording: the note's open lines not made into tasks yet", async () => {
    const html = await detail(null, "success", [
      note("- [ ] Send minutes\n- [ ] Call Ana\n- [x] Done\n") as [unknown[], unknown],
      made(["call ana"]),
    ]);
    expect(html).toContain("Add as task: Send minutes");
    // One button per line: none of them is Home's one primary.
    expect(html).not.toContain("btn-primary");
    expect(html).not.toContain("Call Ana");
    expect(html).not.toContain("Add all as tasks");
  });

  test("every line made says so", async () => {
    const html = await detail(null, "success", [
      note("- [ ] Call Ana\n") as [unknown[], unknown],
      made(["call ana"]),
    ]);
    expect(html).toContain("No open lines left in the note.");
  });

  test("a recording still at work says where it is; failed says why", async () => {
    expect(await detail(rec({ status: "transcribing" }), "success", [])).toContain(
      "Recording: Transcribing",
    );
    expect(await detail(rec({ status: "failed", error: "No audio" }), "success", [])).toContain(
      "No audio",
    );
  });

  test("until the recordings are read, the note's lines are not offered", async () => {
    const data = [note("- [ ] Send minutes\n") as [unknown[], unknown], made([])];
    expect(await detail(null, "pending", data)).not.toContain("Add as task");
    expect(await detail(null, "error", data)).toContain(
      "lines show once the recordings can be read.",
    );
  });

  test("the newest recording of the meeting is the one shown", () => {
    const list = [
      rec({ id: "old", createdAt: "2026-10-26T09:00:00.000Z" }),
      rec({ id: "new", createdAt: "2026-10-26T09:30:00.000Z" }),
      rec({ id: "other", meetingId: 8, createdAt: "2026-10-27T09:00:00.000Z" }),
    ];
    expect(latest(list, 7)?.id).toBe("new");
    expect(latest(list, 9)).toBeNull();
  });

  test("caps old meetings to the five most recent until expanded", async () => {
    const day = {
      day: "2026-10-27",
      from: "2026-10-27T00:00:00.000Z",
      to: "2026-10-28T00:00:00.000Z",
    };
    const mk = (n: number): Meeting => ({
      ...meeting,
      id: n,
      eventKey: `o${n}`,
      title: `Standup ${n}`,
    });
    const html = await renderWith(
      <CarriedOver day={day} overdue={[]} mailOf={() => null} run={() => {}} onNote={() => {}} />,
      [
        [["meetings", "open", day.from], { meetings: [1, 2, 3, 4, 5, 6, 7].map(mk) }],
        [["transcripts", "recordings"], { recordings: [] }],
      ],
    );
    expect(html).toContain("Show 2 earlier meetings");
    expect(html).toContain("Standup 7");
    expect(html).toContain("Standup 3");
    expect(html).not.toContain("Standup 1");
    expect(html).not.toContain("Standup 2");

    const few = await renderWith(
      <CarriedOver day={day} overdue={[]} mailOf={() => null} run={() => {}} onNote={() => {}} />,
      [
        [["meetings", "open", day.from], { meetings: [1, 2, 3].map(mk) }],
        [["transcripts", "recordings"], { recordings: [] }],
      ],
    );
    expect(few).not.toContain("earlier meetings");
    expect(few).toContain("Standup 1");
    expect(few).toContain("Standup 3");
  });
});
