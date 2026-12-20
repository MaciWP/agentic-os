import { describe, expect, test } from "bun:test";
import type { AgendaEvent } from "../../../server/features/google/client.ts";
import { failQuery, renderWith } from "../../test-render.tsx";
import type { InboxData } from "./data.ts";
import {
  AttentionStrip,
  mailText,
  nextMeeting,
  type SummaryInput,
  SummaryView,
} from "./summary.tsx";

const now = Date.parse("2026-10-14T10:00:00Z");
const event = (id: string, start: string, end: string, over: Partial<AgendaEvent> = {}) =>
  ({
    id,
    title: id,
    start,
    end,
    allDay: false,
    location: null,
    meet: null,
    link: `l/${id}`,
    ...over,
  }) as AgendaEvent;

const emptyInbox = (over: Partial<InboxData> = {}): InboxData => ({
  inbox: { needs: [], running: [], todo: [] },
  terminals: [],
  sources: [{ id: "prs", label: "PRs", state: "ok" }],
  coverage: {
    needs: { complete: true, gaps: [], codexBlind: false },
    running: { complete: true, gaps: [], codexBlind: false },
    todo: { complete: true, gaps: [], codexBlind: false },
  },
  now,
  ...over,
});

const ok = <T,>(data: T) => ({ isPending: false, isError: false, data });

const render = (over: Partial<SummaryInput>) =>
  renderWith(
    <SummaryView
      agenda={ok({ events: [] })}
      asking={0}
      mail={[
        { name: "Work", unread: 0 },
        { name: "Personal", unread: 0 },
      ]}
      now={now}
      {...over}
    />,
  );

describe("Home's bar line", () => {
  test("the meeting going on wins; an all-day or ended event never counts", () => {
    const events = [
      event("allday", "2026-10-14", "2026-10-15", { allDay: true }),
      event("ended", "2026-10-14T08:00:00Z", "2026-10-14T09:00:00Z"),
      event("live", "2026-10-14T09:30:00Z", "2026-10-14T10:30:00Z"),
      event("later", "2026-10-14T12:00:00Z", "2026-10-14T13:00:00Z"),
    ];
    expect(nextMeeting(events, now)).toMatchObject({ e: { id: "live" }, live: true });
    expect(nextMeeting(events.slice(3), now)).toMatchObject({ e: { id: "later" }, live: false });
    expect(nextMeeting(events.slice(0, 2), now)).toBeNull();
  });

  test("says the next meeting, who is asking and the unread mail", async () => {
    const html = await render({
      agenda: ok({ events: [event("Daily sync", "2026-10-14T10:45:00Z", "2026-10-14T11:00:00Z")] }),
      asking: 1,
      mail: [
        { name: "Work", unread: 2 },
        { name: "Personal", unread: 1 },
      ],
    });
    expect(html).toContain("Next ");
    expect(html).toContain("Daily sync");
    expect(html).toContain("1 asking");
    expect(html).toContain('href="/agents"');
    expect(html).toContain("3 unread");
  });

  test("asking count renders plain text with no link when zero", async () => {
    const html = await render({ asking: 0 });
    expect(html).toContain("0 asking");
    expect(html).not.toContain('href="/agents"');
  });

  test("a source not read is said, never a zero", async () => {
    const html = await render({
      agenda: { isPending: false, isError: true },
      asking: "failed",
      mail: [
        { name: "Work", unread: "failed" },
        { name: "Personal", unread: 4 },
      ],
    });
    expect(html).toContain("Agenda: could not be read");
    expect(html).toContain("Agents: could not be read");
    expect(html).toContain("4 unread · Work mail could not be read");
    expect(html).not.toContain("0 asking");
  });
});

describe("Home summary and AttentionStrip", () => {
  test("the meeting going on wins; an all-day or ended event never counts", () => {
    const events = [
      event("allday", "2026-10-14", "2026-10-15", { allDay: true }),
      event("ended", "2026-10-14T08:00:00Z", "2026-10-14T09:00:00Z"),
      event("live", "2026-10-14T09:30:00Z", "2026-10-14T10:30:00Z"),
      event("later", "2026-10-14T12:00:00Z", "2026-10-14T13:00:00Z"),
    ];
    expect(nextMeeting(events, now)).toMatchObject({ e: { id: "live" }, live: true });
    expect(nextMeeting(events.slice(3), now)).toMatchObject({ e: { id: "later" }, live: false });
    expect(nextMeeting(events.slice(0, 2), now)).toBeNull();
  });

  test("the mail says unread count, partial failures, reading, failed, or nothing when both inboxes are off", () => {
    expect(
      mailText([
        { name: "Work", unread: 2 },
        { name: "Personal", unread: 1 },
      ]),
    ).toBe("3 unread");
    expect(
      mailText([
        { name: "Work", unread: "failed" },
        { name: "Personal", unread: 4 },
      ]),
    ).toBe("4 unread · Work mail could not be read");
    expect(mailText([{ name: "Work", unread: "reading" }])).toBe("Mail: reading…");
    expect(
      mailText([
        { name: "Work", unread: "failed" },
        { name: "Personal", unread: "off" },
      ]),
    ).toBe("Mail: could not be read");
    expect(mailText([{ name: "Work", unread: "off" }])).toBeNull();
  });

  test("AttentionStrip shows live meeting, no-agent state, and PR review count", async () => {
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    const later = new Date(Date.now() + 60 * 60_000).toISOString();
    const html = await renderWith(
      <AttentionStrip
        data={emptyInbox({
          inbox: {
            needs: [
              {
                kind: "pr",
                id: "pr-1",
                urgency: "review",
                pr: {} as never,
              } as InboxData["inbox"]["needs"][number],
            ],
            running: [],
            todo: [],
          },
        })}
        onLanes={() => {}}
      />,
      [
        [["google", "agenda"], { events: [event("Daily sync", soon, later)] }],
        [["mac", "outlook", "agenda"], { disabled: true }],
        [["terminals"], { terminals: [] }],
      ],
    );
    expect(html).toContain("No agent needs you.");
    expect(html).toContain("Daily sync");
    expect(html).toContain("1 review requested");
  });

  test("AttentionStrip reports failed sources instead of zero", async () => {
    const html = await renderWith(
      <AttentionStrip
        data={emptyInbox({
          sources: [
            { id: "prs", label: "PRs", state: "error", error: new Error("down"), retry() {} },
          ],
        })}
        onLanes={() => {}}
      />,
      [[["mac", "outlook", "agenda"], { disabled: true }]],
      (client) => {
        failQuery(["google", "agenda"])(client);
        failQuery(["terminals"])(client);
      },
    );
    expect(html).toContain("Agenda: could not be read");
    expect(html).toContain("Agents: could not be read");
    expect(html).toContain("Could not read the GitHub PRs");
  });
});
