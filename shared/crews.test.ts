import { expect, test } from "bun:test";
import {
  addressedOf,
  budgetCaps,
  budgetSteps,
  budgetText,
  budgetUse,
  CrewBudget,
  LEAD_FYI_MAX,
  Proposal,
  type RoomPost,
  routeOf,
  waitingItems,
} from "./crews.ts";

const slots = [
  { role: "lead", terminalId: "t1" },
  { role: "web", terminalId: "t2" },
  { role: "api", terminalId: "t3" },
  { role: "ia", terminalId: null },
];
const crew = { slots, contract: 2 as const };
const route = (from: string, text: string, posts: Parameters<typeof routeOf>[3] = []) => {
  const r = routeOf(crew, from, text, posts, "2026-11-18T10:00:00.000Z");
  return r.ok ? { wake: r.wake, fyi: r.fyi, unknown: r.unknown } : { refused: r.roles };
};

test("addressees: only the first line names them", () => {
  expect(addressedOf("@web @api **Go.**\nthen ask @user")).toEqual(["web", "api"]);
  expect(addressedOf("\n\n  @lead done")).toEqual(["lead"]);
  expect(addressedOf("Done.\n@lead see above")).toEqual([]);
});

test("route: who wakes and who reads it later", () => {
  // The user: everyone when nobody is named, else only the named.
  expect(route("user", "how is it going?")).toEqual({
    wake: ["t1", "t2", "t3"],
    fyi: [],
    unknown: [],
  });
  expect(route("user", "@web fix it")).toEqual({ wake: ["t2"], fyi: ["t1", "t3"], unknown: [] });
  expect(route("user", "@ia start")).toEqual({ wake: [], fyi: ["t1", "t2", "t3"], unknown: [] });
  // An agent: the named wake, the rest (the lead included) read it later.
  expect(route("t2", "@api **Contract?**")).toEqual({ wake: ["t3"], fyi: ["t1"], unknown: [] });
  expect(route("t2", "@user which key?")).toEqual({ wake: [], fyi: ["t1", "t3"], unknown: [] });
  expect(route("t1", "@all go")).toEqual({ wake: ["t2", "t3"], fyi: [], unknown: [] });
  expect(route("t2", "@api @frontend hi")).toEqual({
    wake: ["t3"],
    fyi: ["t1"],
    unknown: ["frontend"],
  });
  // An agent that names nobody real, or only itself, is refused with the roles it can name.
  expect(route("t2", "Done, all green.")).toEqual({ refused: ["lead", "api", "ia"] });
  expect(route("t2", "@frontend done")).toEqual({ refused: ["lead", "api", "ia"] });
  expect(route("t2", "@web note to self")).toEqual({ refused: ["lead", "api", "ia"] });
});

test("route: the lead wakes once its unread posts pile up or age", () => {
  const fyiLead = (createdAt: string) => ({ recipients: ["t3"], fyi: ["t1"], createdAt });
  const recent = "2026-11-18T09:58:00.000Z";
  const few = Array.from({ length: LEAD_FYI_MAX - 1 }, () => fyiLead(recent));
  expect(route("t2", "@api next", few)).toMatchObject({ wake: ["t3"] });
  expect(route("t2", "@api next", [...few, fyiLead(recent)])).toMatchObject({ wake: ["t1", "t3"] });
  expect(route("t2", "@api next", [fyiLead("2026-11-18T09:40:00.000Z")])).toMatchObject({
    wake: ["t1", "t3"],
  });
  // The user's posts count too; a copy that never reached the lead empties nothing.
  expect(route("user", "@api next", [...few, fyiLead(recent)])).toMatchObject({
    wake: ["t1", "t3"],
  });
  const failed = { recipients: ["t1"], fyi: [], createdAt: recent, lost: true };
  const r = routeOf(
    crew,
    "t2",
    "@api next",
    [...few, failed, fyiLead(recent)],
    "2026-11-18T10:00:00.000Z",
    (p, t) => !("lost" in p) && p.recipients.includes(t),
  );
  expect(r).toMatchObject({ wake: ["t1", "t3"] });
  // A wake of the lead empties its pile.
  const woke = { recipients: ["t1"], fyi: [], createdAt: recent };
  expect(route("t2", "@api next", [...few, fyiLead(recent), woke])).toMatchObject({ wake: ["t3"] });
});

test("route: a crew from before contract 2 wakes the lead on every agent post", () => {
  const old = routeOf({ slots }, "t2", "done", [], "2026-11-18T10:00:00.000Z");
  expect(old).toEqual({ ok: true, wake: ["t1"], fyi: [], addressed: [], unknown: [] });
});

test("an ask recommends one of its options", () => {
  const ask = { kind: "ask", question: "q", options: ["a", "b"] };
  expect(Proposal.safeParse({ ...ask, recommend: 1 }).success).toBe(true);
  expect(Proposal.safeParse({ ...ask, recommend: 2 }).success).toBe(false);
});

const post = (over: Partial<RoomPost>): RoomPost => ({
  id: over.id ?? "p",
  crew: "c",
  from: "t1",
  fromRole: "lead",
  kind: "post",
  text: "",
  recipients: [],
  messageIds: [],
  createdAt: "2026-11-18T08:00:00.000Z",
  ...over,
});
const member = (role: string) => ({ kind: "member" as const, role, mission: "m", why: "w" });

test("what waits: open cards, cards to approve again, and @user posts not answered", () => {
  const posts = [
    post({ id: "open", kind: "proposal", proposal: member("web") }),
    post({ id: "replaced", kind: "proposal", proposal: member("ia"), replacedBy: "x" }),
    post({
      id: "again",
      kind: "proposal",
      proposal: member("qa"),
      decision: { state: "approved", at: "2026-11-18T07:00:00.000Z", error: "deck_full" },
    }),
    post({
      id: "started",
      kind: "proposal",
      proposal: member("lead"),
      decision: { state: "approved", at: "2026-11-18T07:00:00.000Z", error: "x" },
    }),
    post({ id: "asks", text: "@user which file?", createdAt: "2026-11-18T09:00:00.000Z" }),
    post({ id: "aside", text: "@lead done\nthen @user may want it" }),
  ];
  const ids = (ps: RoomPost[]) => ps.map((p) => p.id);
  expect(ids(waitingItems(posts, new Set(["lead"]), 2))).toEqual(["open", "again", "asks"]);
  // Another post or decision of the user leaves the question waiting.
  const other = [...posts, post({ id: "u", from: "user", fromRole: "user", text: "@web go" })];
  expect(ids(waitingItems(other, new Set(["lead"]), 2))).toEqual(["open", "again", "asks"]);
  // A reply to it, or a post naming its author first, answers it.
  const reply = [...posts, post({ id: "u", from: "user", text: "the first", replyTo: "asks" })];
  expect(ids(waitingItems(reply, new Set(["lead"]), 2))).toEqual(["open", "again"]);
  const named = [...posts, post({ id: "u", from: "user", text: "@lead the first" })];
  expect(ids(waitingItems(named, new Set(["lead"]), 2))).toEqual(["open", "again"]);
  // Before contract 2: @user waits only as the first mention, and any later post answers it.
  const legacy = [...posts, post({ id: "third", text: "@ia @user approved it" })];
  expect(ids(waitingItems(legacy, new Set(["lead"])))).toEqual(["open", "again", "asks"]);
  expect(ids(waitingItems(other, new Set(["lead"])))).toEqual(["open", "again"]);
  const self = [post({ id: "self", text: "@lead @user approve it?" })];
  expect(ids(waitingItems(self, new Set(["lead"])))).toEqual(["self"]);
  // Under contract 2 a decision's notice (from the user, to the lead) answers no question.
  const decided = [
    ...posts,
    post({ id: "d", from: "user", fromRole: "user", kind: "system", text: "@lead approved" }),
  ];
  expect(ids(waitingItems(decided, new Set(["lead"]), 2))).toEqual(["open", "again", "asks"]);
});

test("an ask's options must differ", () => {
  const ask = { kind: "ask", question: "Which?", options: ["A", "B"] };
  expect(Proposal.safeParse(ask).success).toBe(true);
  expect(Proposal.safeParse({ ...ask, options: ["A", "A"] }).success).toBe(false);
});

test("a budget needs dollars or minutes, and counts each in whole percent up to the stop", () => {
  expect(CrewBudget.safeParse({}).success).toBe(false);
  expect(CrewBudget.safeParse({ minutes: 0 }).success).toBe(false);
  expect(CrewBudget.parse({ usd: 2.5 })).toEqual({ usd: 2.5 });
  const since = { createdAt: "2026-12-16T10:00:00.000Z", stoppedAt: null };
  const at = Date.parse("2026-12-16T10:59:59.000Z");
  const use = budgetUse({ usd: 3, minutes: 60 }, 2.999, since, at);
  expect(use).toEqual({
    usd: { spent: 2.999, cap: 3, percent: 99 },
    minutes: { spent: 59, cap: 60, percent: 98 },
  });
  expect(budgetSteps(use)).toEqual(["usd:80", "minutes:80"]);
  expect(budgetText(use)).toBe("$3.00 of $3.00 (99 %), 59 of 60 min (98 %)");
  // A stopped crew's minutes end at its stop; only the highest step of each part counts.
  const stopped = { ...since, stoppedAt: "2026-12-16T10:30:00.000Z" };
  expect(budgetUse({ minutes: 60 }, null, stopped, at)).toEqual({
    minutes: { spent: 30, cap: 60, percent: 50 },
  });
  expect(budgetSteps(budgetUse({ usd: 1 }, 5, since, at))).toEqual(["usd:100"]);
  // Unknown dollars reach no step.
  expect(budgetSteps(budgetUse({ usd: 1 }, null, since, at))).toEqual([]);
  expect(budgetCaps({ usd: 20, minutes: 90 })).toBe("$20.00 and 90 min");
});
