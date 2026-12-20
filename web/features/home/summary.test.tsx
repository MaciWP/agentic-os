import { describe, expect, test } from "bun:test";
import type { AgendaEvent } from "../../../server/features/google/client.ts";
import { failQuery, renderWith } from "../../test-render.tsx";
import type { InboxData } from "./data.ts";
import { AttentionStrip, mailText, nextMeeting } from "./summary.tsx";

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
