import { describe, expect, test } from "bun:test";
import { renderWith } from "../../test-render.tsx";
import { clock, RecView } from "./tile.tsx";

const transcript = (over: Record<string, unknown> = {}) => ({
  id: "r1",
  meetingId: null,
  status: "ready",
  speakers: null,
  error: null,
  createdAt: "2026-10-22T09:00:00.000Z",
  updatedAt: "2026-10-22T09:40:00.000Z",
  names: { "Speaker 1": "Pedro" },
  labels: ["me", "Speaker 1"],
  progress: { done: 4, total: 4 },
  warnings: [],
  segments: [
    { start: 3, end: 5, speaker: "me", text: "hello" },
    { start: 6, end: 9, speaker: "Pedro", text: "hi there" },
  ],
  markdown: "[00:00:03] me: hello",
  ...over,
});
const item = (over: Record<string, unknown>) => ({
  kind: "action",
  text: "ask for the validation",
  owner: "Pedro",
  dueOn: null,
  at: 125,
  id: "a1",
  decision: null,
  ...over,
});
const render = (t: unknown, proposals?: unknown) => {
  const data: [unknown[], unknown][] = [[["transcripts", "r1"], { transcript: t }]];
  if (proposals !== undefined)
    data.push([["transcripts", "r1", "proposals"], { proposals, reviewAt: null }]);
  return renderWith(<RecView recording="r1" />, data);
};

describe("RecView", () => {
  test("while recording it shows the progress, the warnings and a way to stop", async () => {
    const html = await render(
      transcript({
        status: "recording",
        progress: { done: 2, total: 3 },
        warnings: ["mic_silent"],
        segments: [{ start: 1, end: 2, speaker: "others", text: "I hear you" }],
      }),
    );
    expect(html).toContain('data-harness="rec"');
    expect(html).toContain("Recording");
    expect(html).toContain(">Stop</button>");
    expect(html).toContain("2 of 3 five-minute blocks transcribed.");
    expect(html).toContain("The mic is barely picking up voice");
    expect(html).toContain("Others");
    expect(html).not.toContain("Proposals");
  });

  test("a ready one lists the proposals by kind, with the user's call on each", async () => {
    const html = await render(transcript(), {
      summary: "The deployment was discussed.",
      items: [
        item({}),
        item({ kind: "decision", text: "Merge tomorrow", id: "d1", owner: null }),
        item({
          kind: "memory",
          text: "Pedro is out",
          id: "m1",
          decision: { state: "accepted", at: "t" },
        }),
      ],
    });
    expect(html).toContain("The deployment was discussed.");
    expect(html.indexOf("Actions")).toBeLessThan(html.indexOf("Decisions"));
    expect(html).toContain("Pedro · min 02:05");
    expect(html).toContain("Accepted: in the note, To remember");
    expect(html.match(/>Accept<\/button>/g)).toHaveLength(2);
    expect(html).toContain('value="Pedro"');
    expect(html).toContain("Me");
  });

  test("before the agent proposes it says where the agent works", async () => {
    const html = await render(transcript(), null);
    expect(html).toContain("Deck “Meetings” of the System block");
    expect(html).toContain("Review again");
  });

  test("a failed recording says why", async () => {
    const html = await render(transcript({ status: "failed", error: "helper crashed" }));
    expect(html).toContain("helper crashed");
  });

  test("a tile id with no recording says so", async () => {
    const html = await renderWith(<RecView recording={null} />, []);
    expect(html).toContain("does not say which recording it is for");
  });

  test("times read as minutes, hours only past the hour", () => {
    expect(clock(125)).toBe("02:05");
    expect(clock(3725)).toBe("01:02:05");
  });
});
