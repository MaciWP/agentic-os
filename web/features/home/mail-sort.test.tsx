import { describe, expect, test } from "bun:test";
import type { Proposal, ProposalItem } from "../../../shared/mail-sort.ts";
import { renderWith } from "../../test-render.tsx";
import { ProposalView, proposalGroups, resultLine, SortActions } from "./mail-sort.tsx";

const item = (id: string, over: Partial<ProposalItem> = {}): ProposalItem => ({
  id,
  op: "move",
  folder: "Invoices",
  newFolder: false,
  outside: false,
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
    expect(html).toContain("Apply 3");
    expect(html).toContain("A dialog will appear on the Mac");
    expect(html.match(/checked=""/g)?.length).toBe(6);
  });

  test("from another device it cannot apply: the dialog is on the Mac", async () => {
    const html = await renderWith(<ProposalView account="personal" onClose={() => {}} />, [
      [["mail", "proposal", "personal"], { proposal }],
      access(false),
    ]);
    expect(html).toContain("Applied from the Mac");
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
  });
});
