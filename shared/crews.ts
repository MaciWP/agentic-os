import { z } from "zod";
import { AgentHarness, plainText } from "./coordination.ts";
import { EffortSchema, ModelSchema } from "./harness-capabilities.ts";
import { DeckName } from "./workspace.ts";

// A crew: a lead and up to 19 members, agent terminals in one Deck with a shared room
// (docs/adr/0017-crews.md). Members take no tile (the room lists them), so the Deck's panel cap
// does not bound them; the lead decides how many the work needs, and the crews' pool of running
// terminals (MAX_CREW_RUNNING) bounds all crews together.
export const MAX_AGENTS = 20;
// What a crew's texts hold, in UTF-8 bytes: a mission or a task, and the shorter ones (a purpose,
// a reason, a question, an answer).
export const MISSION_BYTES = 4 * 1024;
export const TEXT_BYTES = 1024;

// A crew's room as a Deck tile: a panel id (workspace.ts isPanelId) that shows the room.
const ROOM = "room:";
export const roomTile = (crew: string) => `${ROOM}${crew}`;
export const roomCrew = (tile: string) => (tile.startsWith(ROOM) ? tile.slice(ROOM.length) : null);

// A role is how the room names an agent: `@writer`. Lower case, so a mention is found as typed;
// "all" and "user" are the room's own addresses.
export const Role = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,23}$/, "a role is lower case letters, digits and dashes")
  .refine((r) => r !== "all" && r !== "user", "all and user are reserved");
export type Role = z.infer<typeof Role>;

export const Slot = z.object({
  role: Role,
  harness: AgentHarness,
  model: ModelSchema.optional(),
  effort: EffortSchema.optional(),
  mission: plainText(MISSION_BYTES).optional(),
});
export type Slot = z.infer<typeof Slot>;
const distinctRoles = (slots: { role: string }[]) =>
  new Set(slots.map((s) => s.role)).size === slots.length;

// A crew's optional budget, a challenge for the whole crew: dollars at API prices (what the room
// shows), minutes since the launch, or both. It never stops the crew: the lead is told at each
// step (docs/adr/0017-crews.md, "Budget").
export const CrewBudget = z
  .object({
    usd: z.number().positive().max(100_000).optional(),
    minutes: z
      .number()
      .int()
      .positive()
      .max(30 * 24 * 60)
      .optional(),
  })
  .refine((b) => b.usd !== undefined || b.minutes !== undefined, "a budget needs usd or minutes");
export type CrewBudget = z.infer<typeof CrewBudget>;
export const BUDGET_STEPS = [80, 100] as const;

// What a crew used of its budget, each part in whole percent. `spent` null: no model it ran
// has a price, so its dollars are unknown.
export type BudgetUse = {
  usd?: { spent: number | null; cap: number; percent: number | null };
  minutes?: { spent: number; cap: number; percent: number };
};
export function budgetUse(
  budget: CrewBudget,
  usd: number | null,
  since: { createdAt: string; stoppedAt: string | null },
  at: number,
): BudgetUse {
  const end = since.stoppedAt ? Math.min(at, Date.parse(since.stoppedAt)) : at;
  const minutes = Math.max(0, Math.floor((end - Date.parse(since.createdAt)) / 60_000));
  const pct = (spent: number, cap: number) => Math.floor((spent / cap) * 100);
  return {
    ...(budget.usd !== undefined && {
      usd: { spent: usd, cap: budget.usd, percent: usd === null ? null : pct(usd, budget.usd) },
    }),
    ...(budget.minutes !== undefined && {
      minutes: { spent: minutes, cap: budget.minutes, percent: pct(minutes, budget.minutes) },
    }),
  };
}
// The highest step each part has reached, as "usd:80" or "minutes:100".
export function budgetSteps(use: BudgetUse): string[] {
  return (["usd", "minutes"] as const).flatMap((part) => {
    const percent = use[part]?.percent ?? null;
    const step = percent === null ? undefined : BUDGET_STEPS.findLast((s) => percent >= s);
    return step === undefined ? [] : [`${part}:${step}`];
  });
}
const dollars = (n: number) => `$${n.toFixed(2)}`;
// The caps alone, as the launch prompts state them: "$20.00 and 120 min".
export const budgetCaps = (b: CrewBudget) =>
  [b.usd !== undefined && dollars(b.usd), b.minutes !== undefined && `${b.minutes} min`]
    .filter(Boolean)
    .join(" and ");
// The budget as an agent reads it: "$12.40 of $20.00 (62 %), 45 of 120 min (37 %)".
export function budgetText(use: BudgetUse): string {
  const parts = [
    use.usd &&
      (use.usd.spent === null
        ? `${dollars(use.usd.cap)} (spend unknown: no price for its models)`
        : `${dollars(use.usd.spent)} of ${dollars(use.usd.cap)} (${use.usd.percent} %)`),
    use.minutes && `${use.minutes.spent} of ${use.minutes.cap} min (${use.minutes.percent} %)`,
  ];
  return parts.filter(Boolean).join(", ");
}

// What the "New crew" dialog sends. The first slot is the lead; the request id names the crew,
// its Deck and its room, so a retried request lands on the same ones.
export const CrewInput = z.object({
  requestId: z.uuid(),
  name: DeckName,
  purpose: plainText(TEXT_BYTES),
  location: z.string().min(1).max(200),
  slots: z.array(Slot).min(1).max(MAX_AGENTS).refine(distinctRoles, "two slots share a role"),
  budget: CrewBudget.optional(),
});
export type CrewInput = z.infer<typeof CrewInput>;

// `launched`: its terminal exists (whether it still runs is the terminal's state). `failed`:
// refused before anything started, so a retry is safe. `uncertain`: it may have started; the
// user checks the terminals before a retry.
export const SlotState = z.enum(["pending", "launched", "failed", "uncertain"]);
export const SlotRecord = Slot.extend({
  launchRequestId: z.uuid(),
  terminalId: z.string().nullable(),
  state: SlotState,
  error: z.string().nullable(),
  // What the agent was started with, so the room shows exactly what runs.
  prompt: z.string(),
  // Every Claude session the terminal ran, oldest first (a /clear starts another), for its cost.
  // Absent on crews stored before it.
  sessions: z.array(z.string()).default([]),
});
export type SlotRecord = z.infer<typeof SlotRecord>;
export const CrewRecord = z.object({
  id: z.string(),
  name: DeckName,
  purpose: z.string(),
  location: z.string(),
  slots: z.array(SlotRecord).min(1).max(MAX_AGENTS).refine(distinctRoles),
  createdAt: z.string(),
  stoppedAt: z.string().nullable(),
  // 2: the room wakes only whom a post names (`routeOf`). Absent on crews launched before it,
  // whose prompts say an agent's post also reaches the lead.
  contract: z.literal(2).optional(),
  // Absent: no budget, as on every crew launched before it.
  budget: CrewBudget.optional(),
});
export type CrewRecord = z.infer<typeof CrewRecord>;

// As long as a paste to an agent's terminal (MAX_BRING_BYTES): each agent's copy is cut to a
// message, with where to read it whole.
export const MAX_POST_BYTES = 60 * 1024;
export const PostInput = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  text: plainText(MAX_POST_BYTES),
  // The post this one answers (`aos room post --reply <id>`, the room's Reply).
  replyTo: z.string().max(64).optional(),
});
export type PostInput = z.infer<typeof PostInput>;

// What the lead asks the user for: another member, a task for one, or a choice only the user
// makes (answered with one of the options or the user's own words).
export const Proposal = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("member"),
      role: Role,
      mission: plainText(MISSION_BYTES),
      model: ModelSchema.optional(),
      effort: EffortSchema.optional(),
      why: plainText(TEXT_BYTES),
    }),
    z.object({
      kind: z.literal("task"),
      to: Role,
      text: plainText(MISSION_BYTES),
      why: plainText(TEXT_BYTES),
    }),
    // A member to take out of the crew, or to start again in a new terminal (with a new
    // mission, or its own); never the lead.
    z.object({
      kind: z.literal("remove"),
      role: Role,
      why: plainText(TEXT_BYTES),
    }),
    z.object({
      kind: z.literal("replace"),
      role: Role,
      mission: plainText(MISSION_BYTES).optional(),
      why: plainText(TEXT_BYTES),
    }),
    z.object({
      kind: z.literal("ask"),
      question: plainText(TEXT_BYTES),
      options: z
        .array(plainText(200))
        .min(2)
        .max(6)
        .refine((o) => new Set(o).size === o.length, "two options are the same"),
      why: plainText(TEXT_BYTES).optional(),
      // The option the lead recommends, by index.
      recommend: z.number().int().min(0).optional(),
    }),
  ])
  .refine(
    (p) => p.kind !== "ask" || p.recommend === undefined || p.recommend < p.options.length,
    "recommend names no option",
  );
export type Proposal = z.infer<typeof Proposal>;
export const ProposalInput = z.object({ requestId: PostInput.shape.requestId, proposal: Proposal });
export type ProposalInput = z.infer<typeof ProposalInput>;
// The user's call. A member runs on the agent the user picks; the lead's model and effort
// apply only when the user picks no harness, which means Claude. An ask is approved with its
// answer, or ignored.
export const DecideInput = z.object({
  state: z.enum(["approved", "rejected", "ignored"]),
  harness: AgentHarness.optional(),
  model: Slot.shape.model,
  effort: Slot.shape.effort,
  answer: plainText(TEXT_BYTES).optional(),
  // The user's edit of a member's mission or a task's text, approved instead of the lead's.
  mission: plainText(MISSION_BYTES).optional(),
  text: plainText(MISSION_BYTES).optional(),
});
export type DecideInput = z.infer<typeof DecideInput>;

// `from` is "user" (also for the app's own notices, of kind "system") or a terminal id;
// `recipients` were resolved when it was posted.
export const RoomPost = z.object({
  id: z.string(),
  crew: z.string(),
  from: z.string(),
  fromRole: z.string(),
  kind: z.enum(["post", "proposal", "system"]),
  text: z.string(),
  recipients: z.array(z.string()),
  messageIds: z.array(z.string()),
  createdAt: z.string(),
  proposal: Proposal.optional(),
  // For a member proposal: the prompt it would run with.
  prompt: z.string().optional(),
  decision: z
    .object({
      state: DecideInput.shape.state,
      at: z.string(),
      error: z.string().nullable(),
      answer: z.string().optional(),
      // What ran when the user edited it before approving.
      mission: z.string().optional(),
      text: z.string().optional(),
    })
    .nullable()
    .optional(),
  // A member card the lead proposed again: the newer card's id. It counts as ignored.
  replacedBy: z.string().optional(),
  replyTo: z.string().optional(),
  // When the user marked a post to them as dealt with (answered elsewhere, or nothing to do).
  done: z.string().optional(),
  // Who must answer (`addressedOf`), and the terminals that read it on their next wake instead
  // of waking now (`routeOf`). Absent on posts from before them.
  addressed: z.array(z.string()).optional(),
  fyi: z.array(z.string()).optional(),
});
export type RoomPost = z.infer<typeof RoomPost>;

// The room as the page and `aos room read` see it.
export const CrewStatus = z.enum(["launching", "running", "partial", "ended", "stopped"]);
export type CrewStatus = z.infer<typeof CrewStatus>;
export const Delivery = z.object({
  to: z.string(),
  role: z.string(),
  status: z.string(),
  error: z.string().nullable(),
});
export const CrewView = CrewRecord.extend({
  status: CrewStatus,
  // What waits on the user: undecided cards and posts for @user it has not answered.
  waiting: z.number(),
  members: z.array(
    SlotRecord.extend({
      // The terminal's own state, or null while it has none.
      terminalState: z.string().nullable(),
      asks: z.boolean(),
    }),
  ),
  posts: z.array(RoomPost.extend({ deliveries: z.array(Delivery) })),
}).omit({ slots: true });
export type CrewView = z.infer<typeof CrewView>;

// A live crew in the Deck list: enough to mark its Deck and raise an alert.
export const CrewSummary = z.object({
  id: z.string(),
  name: z.string(),
  waiting: z.number(),
  // How many of those are @user posts, not cards: the alert names both.
  mentions: z.number().optional(),
  // Its members' terminals: they belong to its Deck without a tile.
  terminals: z.array(z.string()).optional(),
});
export type CrewSummary = z.infer<typeof CrewSummary>;

// The roles a text names (`@writer`, `@all`, `@user`), as the room reads them.
const MENTION = /(?:^|[^A-Za-z0-9_@-])@([a-z][a-z0-9-]{0,23})(?![A-Za-z0-9_-])/g;
export const mentions = (text: string) =>
  new Set(Array.from(text.matchAll(MENTION), (m) => m[1] as string));

// Who a post is for: the roles its first line names (`@all` and `@user` included), so a role
// named in passing further down a report does not make it an addressee. Empty: nobody named.
export const firstLine = (text: string) => text.trimStart().split("\n", 1)[0] ?? "";
export const addressedOf = (text: string) => [...mentions(firstLine(text))];
// A stored post's addressees; a post from before they were stored reads its first line.
export const addressedOfPost = (p: Pick<RoomPost, "addressed" | "text">) =>
  p.addressed ?? addressedOf(p.text);

// The lead reads posts between members on its next wake, but never more than this many nor
// this long without one (D10).
export const LEAD_FYI_MAX = 4;
export const LEAD_FYI_MS = 15 * 60_000;

type RouteSlot = { role: string; terminalId: string | null };
export type Route =
  | { ok: true; wake: string[]; fyi: string[]; addressed: string[]; unknown: string[] }
  | { ok: false; roles: string[] };

// Whom a new post wakes (a turn each) and who reads it on their next wake, as terminal ids,
// never the author nor a slot with no terminal (docs/adr/0017-crews.md, contract 2):
// - the user's post wakes the roles its first line names, or everyone when it names nobody;
// - an agent's post must name someone (a role, @all or @user), else it is refused; it wakes
//   the roles named (everyone for @all) and the rest read it later;
// - on any post the lead also wakes when it already holds LEAD_FYI_MAX unread posts or one
//   older than LEAD_FYI_MS (D10).
// A crew from before contract 2 wakes the lead on every agent post and needs no addressee.
// `posts`: the room so far, in room order. `reached`: whether a post's copy reached a terminal
// (the server passes "not failed", as roomPrefix reads the same window).
type RoutePost = Pick<RoomPost, "recipients" | "fyi" | "createdAt">;
export function routeOf<P extends RoutePost>(
  crew: { slots: RouteSlot[]; contract?: 2 },
  from: string,
  text: string,
  posts: readonly P[] = [],
  now = new Date().toISOString(),
  reached: (p: P, terminal: string) => boolean = (p, t) => p.recipients.includes(t),
): Route {
  const addressed = addressedOf(text);
  const roles = new Set(crew.slots.map((s) => s.role));
  const author = crew.slots.find((s) => s.terminalId === from)?.role;
  const named = addressed.filter((r) => r !== author);
  const valid = named.filter((r) => roles.has(r) || r === "all" || r === "user");
  const unknown = named.filter((r) => !valid.includes(r));
  const agent = from !== "user";
  if (agent && crew.contract === 2 && valid.length === 0)
    return { ok: false, roles: [...roles].filter((r) => r !== author) };
  const everyone = valid.includes("all") || (!agent && valid.length === 0);
  const live = crew.slots.filter(
    (s): s is RouteSlot & { terminalId: string } => s.terminalId !== null && s.terminalId !== from,
  );
  const lead = crew.slots[0]?.terminalId ?? null;
  const wakes = (s: RouteSlot) =>
    everyone ||
    valid.includes(s.role) ||
    (s.terminalId === lead && (crew.contract === 2 ? leadWakes() : agent));
  function leadWakes() {
    const last = posts.findLastIndex((p) => lead !== null && reached(p, lead));
    const unread = posts.slice(last + 1).filter((p) => lead !== null && p.fyi?.includes(lead));
    const oldest = unread[0]?.createdAt;
    return (
      unread.length >= LEAD_FYI_MAX ||
      (oldest !== undefined && Date.parse(now) - Date.parse(oldest) > LEAD_FYI_MS)
    );
  }
  const wake = [...new Set(live.filter(wakes).map((s) => s.terminalId))];
  const fyi = [...new Set(live.map((s) => s.terminalId))].filter((t) => !wake.includes(t));
  return { ok: true, wake, fyi: crew.contract === 2 ? fyi : [], addressed, unknown };
}

// A card approved that did not start, whose cause may be gone: the user approves it again. A
// member whose slot exists starts from the roster's Retry instead.
export const approveAgain = (p: RoomPost, roles: ReadonlySet<string>) =>
  p.decision?.state === "approved" &&
  p.decision.error !== null &&
  !(p.proposal?.kind === "member" && roles.has(p.proposal.role)) &&
  // A member removed or started again by other means: nothing is left to approve.
  !(
    (p.proposal?.kind === "remove" || p.proposal?.kind === "replace") &&
    !roles.has(p.proposal.role)
  );

// The crew's roles, as `approveAgain` and `waitingItems` take them.
export const rolesOf = (slots: readonly { role: string }[]) => new Set(slots.map((s) => s.role));

// What waits on the user, in room order: cards with no decision (a replaced card counts as
// ignored) or to approve again, and agents' posts addressed first to @user (a copy to @user
// after another role waits on that role) that the user has not answered: a later user post that
// replies to it (`replyTo`) or whose first line names its author, or a "Done" on it (`done`).
// Another answer or decision leaves it waiting. `roles`: the crew's members.
export function waitingItems<P extends RoomPost>(
  posts: P[],
  roles: ReadonlySet<string>,
  contract?: 2,
): P[] {
  // A crew from before contract 2 had no addressee rule: its agents named @user in passing
  // ("@ia @user approved it"). There a post waits only when @user is its first mention, and any
  // later post of the user's answers it.
  const toUser = (p: P) =>
    contract === 2
      ? addressedOfPost(p)[0] === "user"
      : addressedOfPost(p).filter((r) => r !== p.fromRole)[0] === "user";
  const answers = (u: P, p: P) =>
    u.from === "user" &&
    (contract !== 2 ||
      (u.kind === "post" && (u.replyTo === p.id || addressedOfPost(u).includes(p.fromRole))));
  return posts.filter((p, i) =>
    p.proposal
      ? !p.replacedBy && (!p.decision || approveAgain(p, roles))
      : p.kind === "post" &&
        !p.done &&
        p.from !== "user" &&
        toUser(p) &&
        !posts.slice(i + 1).some((u) => answers(u, p)),
  );
}
