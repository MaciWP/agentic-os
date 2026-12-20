import { describe, expect, test } from "bun:test";
import type { Proposal, ProposalItem } from "../../../shared/mail-sort.ts";
import { ApiError } from "../../api.ts";
import { renderWith } from "../../test-render.tsx";
import {
  agentState,
  applyError,
  applyLabel,
  firstTicked,
  ProposalView,
  proposalGroups,
  resultLine,
  SortActions,
  shouldAutoSort,
  toSend,
} from "./mail-sort.tsx";

const item = (id: string, over: Partial<ProposalItem> = {}): ProposalItem => ({
  id,
  op: "move",
  folder: "Invoices",
  newFolder: false,
  outside: false,
  drop: [],
  reason: "You always file their invoices here",
  from: "Ana",
  subject: `Subject ${id}`,
  result: null,
  ...over,
});

const proposal: Proposal = {
  id: 7,
  account: "personal",
  createdAt: "2026-10-16T08:00:00.000Z",
  status: "pending",
  items: [
    item("t1", { op: "trash", folder: null, reason: "Spam: you never open it" }),
    item("t2", { folder: "Travel" }),
    item("t3"),
  ],
};

describe("a proposal's groups", () => {
  test("one per folder by name, the account's trash last", () => {
    expect(
      proposalGroups("personal", proposal.items).map((g) => [g.title, g.items.length]),
    ).toEqual([
      ["Invoices", 1],
      ["Travel", 1],
      ["Trash", 1],
    ]);
    expect(proposalGroups("work", [item("a", { op: "trash", folder: null })])[0]?.title).toBe(
      "Deleted items",
    );
  });

  test("a new folder says so, and the archive goes before the trash", () => {
    const groups = proposalGroups("personal", [
      item("a", { op: "trash", folder: null }),
      item("b", { op: "archive", folder: null }),
      item("c", { folder: "Travel", newFolder: true }),
      item("d"),
    ]);
    expect(groups.map((g) => [g.title, g.isNew])).toEqual([
      ["Invoices", false],
      ["Travel", true],
      ["Archive (no label)", false],
      ["Trash", false],
    ]);
  });

  test("the result line counts each outcome once, in a fixed order", () => {
    const items = [
      item("a", { result: "ok" }),
      item("b", { result: "ok" }),
      item("c", { result: "gone" }),
      item("d", { result: "skipped" }),
    ];
    expect(resultLine(items)).toBe("2 sorted · 1 not marked · 1 no longer in the inbox");
  });
});

const access = (desktop: boolean): [unknown[], unknown] => [
  ["access"],
  { remote: !desktop, desktop },
];

describe("the review", () => {
  test("every mail starts ticked under its folder, with the agent's reason", async () => {
    const html = await renderWith(<ProposalView account="personal" onClose={() => {}} />, [
      [["mail", "proposal", "personal"], { proposal }],
      access(true),
    ]);
    expect(html).toContain("Sort Personal");
    expect(html).toContain("→ Trash");
    expect(html).toContain("Spam: you never open it");
    expect(html).toContain("Apply all 3");
    // One per group too, with its ticked mail.
    expect(html.match(/>Apply 1</g)?.length).toBe(3);
    expect(html).toContain("A dialog will appear on the Mac");
    expect(html.match(/checked=""/g)?.length).toBe(6);
    // And one per mail.
    expect(html.match(/>Apply</g)?.length).toBe(3);
    // A subject cut by the column's width keeps its full text on hover.
    expect(html).toContain('title="Subject t2"');
  });

  test("from another device it cannot apply: the dialog is on the Mac", async () => {
    const html = await renderWith(<ProposalView account="personal" onClose={() => {}} />, [
      [["mail", "proposal", "personal"], { proposal }],
      access(false),
    ]);
    expect(html).toContain("Applied from the Mac");
  });

  test("after an apply cut short, what moved shows sorted and what was unticked stays so", async () => {
    const cut: Proposal = {
      ...proposal,
      items: [
        item("t1", { result: "ok" }),
        item("t2", { result: "skipped" }),
        item("t3"),
        item("t4", { folder: "Travel", result: "ok" }),
      ],
    };
    const html = await renderWith(<ProposalView account="personal" onClose={() => {}} />, [
      [["mail", "proposal", "personal"], { proposal: cut }],
      access(true),
    ]);
    expect(html).toContain("2 mails are already sorted");
    expect(html).toContain("Apply all 1");
    expect(html.match(/>Sorted</g)?.length).toBe(2);
    // Travel is all sorted: no group button; Invoices offers its one left.
    expect(html.match(/>Apply \d+</g)?.length).toBe(1);
    // Sorted rows offer nothing: only t2 and t3 can still be applied alone.
    expect(html.match(/>Apply</g)?.length).toBe(2);
    expect(html).toContain("1 of 2 · 1 sorted");
    // t3 and the Invoices group, half ticked; Travel's group has nothing left to tick.
    expect(html.match(/checked=""/g)?.length).toBe(1);
    expect(html.match(/type="checkbox"/g)?.length).toBe(4);
  });

  test("a retry sends only what did not move, and leaves out what the user unticks now", () => {
    const items = [
      item("t1", { result: "ok" }),
      item("t2", { result: "skipped" }),
      item("t3", { result: "error" }),
      item("t4"),
    ];
    const kept = firstTicked(items);
    expect([...kept]).toEqual(["t3", "t4"]);
    // A batch saved while applying turns t3 "ok": it is not sent again.
    const later = items.map((i) => (i.id === "t3" ? { ...i, result: "ok" as const } : i));
    expect(toSend(later, kept)).toEqual(["t4"]);
    expect(toSend(items, new Set(["t1", "t4"]))).toEqual(["t4"]);
  });

  test("the button asks for the Mac until a batch lands, then counts against what was sent", () => {
    expect(applyLabel(3, 2, null)).toBe("Apply all 3");
    // A retry: 2 sorted before, 3 sent; nothing new yet, so the dialog still waits.
    expect(applyLabel(3, 2, { sorted: 2, total: 5 })).toBe("Confirm on the Mac…");
    expect(applyLabel(3, 4, { sorted: 2, total: 5 })).toBe("Sorting… 4 of 5");
  });

  test("a busy proposal says it is being applied, never that a dialog is open", () => {
    const text = applyError(new ApiError(409, "busy", "mail proposal 7 is being applied"));
    expect(text).toContain("already being applied");
    expect(text).not.toContain("dialog is already open");
  });

  test("the background agent runs until a proposal newer than its start lands", () => {
    const agent = { startedAt: "2026-10-29T10:00:00.000Z", endedAt: null, agent: null };
    expect(agentState(agent, null)).toBe("running");
    // The proposal already pending at the click is not its own.
    expect(agentState(agent, { createdAt: "2026-10-29T09:00:00.000Z" })).toBe("running");
    expect(agentState(agent, { createdAt: "2026-10-29T10:05:00.000Z" })).toBe("done");
    expect(agentState({ ...agent, endedAt: "2026-10-29T10:02:00.000Z" }, null)).toBe("gone");
    // Its turn ended with no proposal: it waits on the user, and the button frees up.
    const waits = { ...agent, agent: { sessionId: null, state: "needs_you" as const } };
    expect(agentState(waits, null)).toBe("stopped");
    expect(agentState(waits, { createdAt: "2026-10-29T10:05:00.000Z" })).toBe("done");
    expect(agentState(undefined, null)).toBe("gone");
  });

  test("new mail starts the agent on its own, once, and never over a proposal or a run", () => {
    const base = {
      newest: "2026-11-05T09:00:00.000Z",
      last: "2026-11-05T08:00:00.000Z",
      pending: false,
      agent: null,
      launching: false,
    };
    expect(shouldAutoSort(base)).toBe(true);
    expect(shouldAutoSort({ ...base, last: "" })).toBe(true);
    expect(shouldAutoSort({ ...base, agent: "gone" })).toBe(true);
    expect(shouldAutoSort({ ...base, last: base.newest })).toBe(false);
    expect(shouldAutoSort({ ...base, pending: true })).toBe(false);
    expect(shouldAutoSort({ ...base, agent: "running" })).toBe(false);
    expect(shouldAutoSort({ ...base, agent: "stopped" })).toBe(false);
    expect(shouldAutoSort({ ...base, launching: true })).toBe(false);
    expect(shouldAutoSort({ ...base, newest: null })).toBe(false);
  });

  test("a mail with no subject keeps its visible fallback on hover too", async () => {
    const html = await renderWith(<ProposalView account="personal" onClose={() => {}} />, [
      [
        ["mail", "proposal", "personal"],
        { proposal: { ...proposal, items: [item("t9", { subject: null })] } },
      ],
      access(true),
    ]);
    expect(html).toContain('title="(no subject)"');
  });

  test("nothing pending says how to get a proposal", async () => {
    const html = await renderWith(<ProposalView account="work" onClose={() => {}} />, [
      [["mail", "proposal", "work"], { proposal: null }],
    ]);
    expect(html).toContain("No pending proposal");
  });

  test("the column offers the agent, and the review once a proposal waits", async () => {
    const none = await renderWith(<SortActions account="work" onReview={() => {}} />, [
      [["mail", "proposal", "work"], { proposal: null }],
    ]);
    expect(none).toContain("Categorize");
    expect(none).not.toContain("Review proposal");
    const waiting = await renderWith(<SortActions account="personal" onReview={() => {}} />, [
      [["mail", "proposal", "personal"], { proposal }],
    ]);
    expect(waiting).toContain("Review proposal · 3");
    // Home's one primary is not this: both accounts can wait at once.
    expect(waiting).not.toContain("btn-primary");
  });
});
