import {
  type CoordMessage,
  MAX_MESSAGE_BYTES,
  type RoomRef,
} from "../../../shared/coordination.ts";
import { queueOf, queueWakes, type StaleStep, staleClaims } from "../../../shared/crew-queue.ts";
import {
  addressedOfPost,
  approveAgain,
  type BudgetUse,
  budgetSteps,
  budgetText,
  budgetUse,
  type CrewInput,
  type CrewRecord,
  type CrewStatus,
  type CrewSummary,
  type CrewView,
  type DecideInput,
  firstLine,
  MAX_AGENTS,
  type PostInput,
  type ProposalInput,
  type RoomPost,
  type Route,
  rolesOf,
  routeOf,
  type SlotRecord,
  waitingItems,
} from "../../../shared/crews.ts";
import { isOpen, type TerminalState } from "../../../shared/host-contract.ts";
import type { WorkspaceIntent } from "../../../shared/workspace.ts";
import { errorMessage } from "../../error-message.ts";
import { log } from "../../log.ts";
import { keptSince } from "../../retention.ts";
import type { RoomPrefix } from "../coordination/messages.ts";
import type { CoordinationStore } from "../coordination/store.ts";
import { CoordinationError } from "../coordination/store.ts";
import type { ImageStore } from "../images/store.ts";
import { RESTART_REFUSAL_TEXT, type TerminalInfo, type Terminals } from "../terminals/contract.ts";
import { fitBytes } from "../terminals/ticket-prompt.ts";
import { WorkspaceConflict, type WorkspaceStore } from "../workspace/store.ts";
import { leadPrompt, memberPrompt } from "./prompts.ts";
import type { CrewStore } from "./store.ts";

const logger = log("crews");
const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
export const BLOCK = "crews";
export const roomTile = (crew: string) => `room:${crew}`;

// A crew's next launch waits this long, at most, for the Mac's memory to ease.
export const MEMORY_WAIT_MS = 10 * 60_000;

export type CrewDeps = {
  // How pressed the Mac's memory is (machine/level.ts). Without it nothing waits.
  memory?: { level(): "ok" | "warn" | "critical"; waitMs?: number; pollMs?: number };
  // Why the Mac may sleep under a crew launched now, as the room will read it; null when nothing
  // says so. Asleep, agents only run in the short wakes macOS takes by itself.
  sleepRisk?: () => Promise<string | null>;
  store: CrewStore;
  coordination: Pick<CoordinationStore, "roomMessage" | "getMessage" | "pruneRoom">;
  messenger: { deliver(id: string): Promise<void> };
  terminals: Pick<
    Terminals,
    | "create"
    | "launchStatus"
    | "setParent"
    | "rename"
    | "stop"
    | "get"
    | "list"
    | "remove"
    | "restart"
    | "resume"
  >;
  workspace: Pick<WorkspaceStore, "read" | "apply">;
  // A post's pasted images (`/api/images/<id>`) as file paths, for what an agent reads.
  images: Pick<ImageStore, "notePaths">;
  // The absolute path of `bin/aos`, written into the prompts.
  aos: string;
  // What these Claude or Codex sessions spent since `from`, in dollars at API prices: in all and
  // per session; null where no model has a price (usage/report.ts sessionsUsage). Without it a
  // budget counts minutes only.
  spend?: (
    sessions: string[],
    from: string,
  ) => { total: number | null; sessions: Map<string, number | null> };
};

const lead = (crew: CrewRecord) => crew.slots[0] as SlotRecord;
// A crew's spend in dollars, in all and per role; null where no model has a price.
type Spent = { total: number | null; byRole: Map<string, number | null> };
// How long a stopped member's terminal gets to exit before it is removed (the host kills its
// group after 5 s).
const EXIT_WAIT_MS = 8_000;
// A member started in a new terminal begins by reading what it missed.
const takeover = (prompt: string, aos: string) => {
  const note = `\n\nYour previous terminal in this crew ended. Read the room first (\`${aos} room read\`) to see what you did and what is asked of you, then carry on.`;
  return prompt.endsWith(note) ? prompt : prompt + note;
};
const forbidden = (code: string, detail: string) => new CoordinationError(code, detail, 403);
// A route that wakes nobody, for a stored post replayed under rules it predates.
const NOWHERE: Extract<Route, { ok: true }> = {
  ok: true,
  wake: [],
  fyi: [],
  addressed: [],
  unknown: [],
};
// Posts listed in one room copy's digest; older ones are left to `room read`.
const DIGEST_MAX = 8;

// One crew's life: launch, the room, the lead's proposals and the user's decisions.
// The lead's own question, quoted short in the answer so the answer stays readable.
const clip = (text: string) => {
  const chars = [...text];
  return chars.length > 120 ? `${chars.slice(0, 119).join("")}…` : text;
};

export class Crews {
  constructor(private readonly d: CrewDeps) {}

  // Launches run after the answer: up to 20 agents in an env can outlast the request's idle
  // timeout (server/deadline.ts). Runs of one crew queue behind each other.
  private readonly runs = new Map<string, Promise<void>>();
  private kick(id: string) {
    const run = (this.runs.get(id) ?? Promise.resolve())
      .then(() => this.launchPending(id))
      .catch((err) => logger.error("crew launch failed", { crew: id, err }));
    this.runs.set(id, run);
    void run.finally(() => this.runs.get(id) === run && this.runs.delete(id));
    return run;
  }
  // Resolves once the crew's queued launches are done.
  settled(id: string) {
    return this.runs.get(id) ?? Promise.resolve();
  }
  // At start: a launch the last server left half done carries on. A pending slot reuses its
  // request id, so the host hands back what it already started instead of starting it again.
  // An approved member with no slot means the last server stopped between the two: its card
  // gets an error, so the user can approve it again (approveAgain).
  resume() {
    for (const c of this.d.store.list()) {
      if (c.stoppedAt) continue;
      const roles = rolesOf(c.slots);
      for (const card of this.d.store.posts(c.id))
        if (
          card.proposal?.kind === "member" &&
          card.decision?.state === "approved" &&
          !card.decision.error &&
          !roles.has(card.proposal.role)
        )
          this.d.store.updatePost(c.id, card.id, (x) => ({
            ...x,
            decision: x.decision && {
              ...x.decision,
              error: "the server stopped before it started",
            },
          }));
      if (c.slots.some((s) => s.state === "pending")) void this.kick(c.id);
    }
  }
  // The lead's terminal while it runs: a new member needs a live parent to report to.
  private runningLead(crew: CrewRecord) {
    return this.leadIn(crew, ["running"]);
  }
  // The lead's terminal while it runs or may come back (lost, or hibernated: a message wakes
  // it): its answers and tasks wait for it in the Messenger instead of failing the card.
  private reachableLead(crew: CrewRecord) {
    return this.leadIn(crew, ["running", "lost", "hibernated"]);
  }
  private async leadIn(crew: CrewRecord, states: string[]) {
    const id = lead(crew).terminalId;
    if (!id) return null;
    // Fails closed: a host that cannot answer gives "not running", stored on the card, so the
    // user can approve again and the lead hears of it.
    try {
      const state = (await this.d.terminals.get(id))?.state;
      return state && states.includes(state) ? id : null;
    } catch (err) {
      logger.warn("lead state unknown", { crew: crew.id, err });
      return null;
    }
  }

  // What the host knows of a launch request: its status, null when it never saw it, or
  // "unreachable" when it could not be asked, so nothing can be ruled out.
  private async hostStatus(requestId: string) {
    if (!this.d.terminals.launchStatus) return "unreachable" as const;
    try {
      return (await this.d.terminals.launchStatus(requestId)) ?? null;
    } catch {
      return "unreachable" as const;
    }
  }

  private intent(i: WorkspaceIntent) {
    return this.d.workspace.apply({ requestId: uuid(), action: { kind: "intent", intent: i } });
  }

  async launch(input: CrewInput): Promise<CrewView> {
    const id = input.requestId;
    const prior = this.d.store.list().find((c) => c.id === id);
    if (!prior) {
      // The Deck first: a crew never runs without its room in sight. A workspace no browser
      // has synced yet has no Decks, so the launch stops with that error.
      if (this.d.workspace.read().decks.length === 0)
        throw new CoordinationError(
          "workspace_empty",
          "open Agentic OS in a browser once, so the workspace has Decks",
          409,
        );
      try {
        this.intent({ kind: "block-create", block: BLOCK, name: "Crews", color: "violet" });
      } catch (err) {
        // Every block slot taken: the Deck goes without one.
        if (!(err instanceof WorkspaceConflict && err.message === "blocks_full")) throw err;
      }
      this.intent({
        kind: "create",
        deck: id,
        name: input.name,
        tile: roomTile(id),
        block: BLOCK,
      });
    }
    // Agents already running in this checkout, which do not reserve files: the lead is told.
    const others = prior
      ? []
      : (await this.d.terminals.list())
          .filter((t) => t.location === input.location && isOpen(t.state))
          .map((t) => t.name ?? t.harness);
    const crew = this.d.store.create(input, this.record(input, others)).crew;
    if (!prior) {
      // Said once, at the launch: keeping the Mac awake is the owner's part.
      let risk: string | null = null;
      try {
        risk = (await this.d.sleepRisk?.()) ?? null;
      } catch (err) {
        logger.warn("sleep risk unread", { crew: id, err });
      }
      if (risk) await this.says(crew, "sleep-risk", risk);
    }
    if (crew.slots.some((s) => s.state === "pending")) void this.kick(id);
    if (!prior) await this.prune();
    return this.view(id);
  }

  private record(input: CrewInput, others: string[]): CrewRecord {
    const [first, ...rest] = input.slots;
    if (!first) throw new CoordinationError("bad_request", "a crew needs a lead", 400);
    const slot = (s: typeof first, prompt: string): SlotRecord => ({
      ...s,
      launchRequestId: uuid(),
      terminalId: null,
      state: "pending",
      error: null,
      prompt,
      sessions: [],
    });
    return {
      id: input.requestId,
      name: input.name,
      purpose: input.purpose,
      location: input.location,
      slots: [
        slot(first, leadPrompt(this.d.aos, input, first, rest, others)),
        ...rest.map((s) => slot(s, memberPrompt(this.d.aos, input, s, first.role))),
      ],
      createdAt: now(),
      stoppedAt: null,
      contract: 2,
      ...(input.budget && { budget: input.budget }),
    };
  }

  // Launches the slots still pending, the lead first: without a lead, no member starts.
  private async launchPending(id: string) {
    // One wait for memory per run, whatever the crew's size: its deadline, set the first time
    // the Mac reads as pressed. Past it, what is left starts anyway.
    let until: number | undefined;
    for (let i = 0; i < this.d.store.get(id).slots.length; i++) {
      const crew = this.d.store.get(id);
      if (crew.stoppedAt) return;
      if ((crew.slots[i] as SlotRecord).state !== "pending") continue;
      // No await unless the Mac is pressed. After one the user may have stopped the crew or
      // removed a member, which moves the slots: the scan starts again from the lead.
      const m = this.d.memory;
      if (m && m.level() !== "ok" && (until === undefined || Date.now() < until)) {
        if (until === undefined) {
          const waitMs = m.waitMs ?? MEMORY_WAIT_MS;
          until = Date.now() + waitMs;
          await this.saysMemoryWait(crew, waitMs);
        }
        while (m.level() !== "ok" && Date.now() < until) await Bun.sleep(m.pollMs ?? 5_000);
        i = -1;
        continue;
      }
      // After a wait the lead may have ended: its members wait for a retry, as with no lead.
      const parent =
        i === 0
          ? undefined
          : until === undefined
            ? lead(crew).terminalId
            : await this.runningLead(crew);
      if (i > 0 && !parent) return;
      const done = await this.launchSlot(this.d.store.get(id), i, parent ?? undefined);
      if (i === 0 && !done) return;
    }
  }

  // Each agent takes about 300 MiB: while the Mac's memory is pressed a crew's launch waits, and
  // the room says so once.
  private saysMemoryWait(crew: CrewRecord, waitMs: number) {
    const minutes = Math.max(1, Math.round(waitMs / 60_000));
    return this.says(
      crew,
      "memory-wait",
      `The Mac is short of memory: the agents not started yet wait for it to ease, ${minutes} min at the most.`,
    );
  }

  // A line of the app's own in the room, sent to nobody: it wakes no agent.
  private says(crew: CrewRecord, tag: string, text: string) {
    return this.publish(
      crew,
      `${tag}:${uuid()}`,
      {},
      { from: "user", fromRole: "user", kind: "system", text, recipients: [] },
    );
  }

  // The memory guard stopped a command of this member, or let it run again (machine/guard.ts):
  // its room reads it, so nobody takes the silence for a hang.
  async saysGuard(terminal: string, text: string): Promise<void> {
    const crew = this.crewOf(terminal);
    if (crew) await this.says(crew, "memory-guard", text);
  }

  private async launchSlot(crew: CrewRecord, i: number, parent?: string): Promise<boolean> {
    const slot = crew.slots[i] as SlotRecord;
    try {
      const t = await this.d.terminals.create({
        requestId: slot.launchRequestId,
        harness: slot.harness,
        location: crew.location,
        prompt: slot.prompt,
        model: slot.model,
        effort: slot.effort,
        parent,
      });
      await this.adopt(crew.id, slot.launchRequestId, t, parent);
      return true;
    } catch (err) {
      const status = await this.hostStatus(slot.launchRequestId);
      const known = status === "unreachable" ? undefined : status;
      if (known?.state === "finished" && known.terminal) {
        await this.adopt(crew.id, slot.launchRequestId, known.terminal, parent);
        return true;
      }
      // Refused, or never seen by the host: a retry is safe. Anything else may have started.
      const state = known === null || known?.state === "rejected" ? "failed" : "uncertain";
      logger.warn("crew launch failed", { crew: crew.id, role: slot.role, state });
      this.setSlot(crew.id, slot.launchRequestId, {
        state,
        error: known?.error ?? errorMessage(err),
      });
      return false;
    }
  }

  // A launched terminal joins its crew: its parent and the role as its name. It gets no tile:
  // the room lists its members, and deckTerminals counts them in the crew's Deck. Its slot is
  // found by its launch request id, never by place: a member removed meanwhile moves the others.
  // A slot gone meanwhile (removed while it started) leaves the terminal with no crew: it goes.
  private async adopt(id: string, key: string, t: Pick<TerminalInfo, "id">, parent?: string) {
    const slotOf = () => this.d.store.get(id).slots.find((s) => s.launchRequestId === key);
    const role = slotOf()?.role;
    if (!role) return void this.discard(t.id, id, "(removed)");
    let error: string | null = null;
    try {
      if (parent) this.d.terminals.setParent?.(t.id, parent);
      await this.d.terminals.rename(t.id, role);
    } catch (err) {
      error = `running, but not named in the crew: ${errorMessage(err)}`;
      logger.warn("crew member not placed", { crew: id, role, err });
    }
    if (!slotOf()) return void this.discard(t.id, id, role);
    this.setSlot(id, key, { state: "launched", terminalId: t.id, error });
    // A retry that worked clears the error its card still shows.
    for (const card of this.d.store.posts(id))
      if (card.proposal?.kind === "member" && card.proposal.role === role && card.decision?.error)
        this.d.store.updatePost(id, card.id, (x) => ({
          ...x,
          decision: x.decision && { ...x.decision, error: null },
        }));
    // Stopped while this one was starting: it stops too.
    if (this.d.store.get(id).stoppedAt)
      await Promise.resolve(this.d.terminals.stop(t.id)).catch((err) =>
        logger.warn("crew stop failed", { crew: id, role, err }),
      );
  }

  // The slot whose launch request id is `key`; none when it left the crew meanwhile.
  private setSlot(id: string, key: string, patch: Partial<SlotRecord>) {
    return this.d.store.update(id, (c) => ({
      ...c,
      slots: c.slots.map((s) => (s.launchRequestId === key ? { ...s, ...patch } : s)),
    }));
  }

  // Fills the slots without a terminal. A slot the host finished is adopted; one it refused
  // or never saw starts again; one it may still be starting, or that it could not be asked
  // about, stays for the user to check. A pending slot (say, left by a server restart) starts
  // under its own request id, which the host never runs twice.
  async retry(id: string): Promise<CrewView> {
    const crew = this.live(id);
    for (const [i, slot] of crew.slots.entries()) {
      if (slot.state === "launched" || slot.state === "pending") continue;
      const status = await this.hostStatus(slot.launchRequestId);
      if (status === "unreachable") continue;
      // A run or another retry may have moved this slot while the host answered.
      const now = this.d.store.get(id).slots[i];
      if (now?.launchRequestId !== slot.launchRequestId || now.state !== slot.state) continue;
      if (status?.state === "finished" && status.terminal) {
        const parent = i === 0 ? undefined : (lead(this.d.store.get(id)).terminalId ?? undefined);
        await this.adopt(id, slot.launchRequestId, status.terminal, parent);
      } else if (status === null || status.state === "rejected")
        this.setSlot(id, slot.launchRequestId, {
          state: "pending",
          launchRequestId: uuid(),
          error: null,
        });
      else
        this.setSlot(id, slot.launchRequestId, {
          state: "uncertain",
          error: status.error ?? "still starting",
        });
    }
    void this.kick(id);
    return this.view(id);
  }

  // The way out of a slot that may have started, once the user checked the terminals: it
  // starts again under a new request id. A slot with a terminal never starts twice.
  async restart(id: string, role: string): Promise<CrewView> {
    const crew = this.live(id);
    const i = crew.slots.findIndex((s) => s.role === role);
    const slot = crew.slots[i];
    if (!slot) throw new CoordinationError("unknown_role", role, 404);
    if (slot.state !== "uncertain" || slot.terminalId)
      throw new CoordinationError("not_uncertain", `@${role} is ${slot.state}`, 409);
    this.setSlot(id, slot.launchRequestId, {
      state: "pending",
      launchRequestId: uuid(),
      error: null,
    });
    void this.kick(id);
    return this.view(id);
  }

  private live(id: string) {
    const crew = this.d.store.get(id);
    if (crew.stoppedAt) throw new CoordinationError("crew_stopped", "this crew was stopped", 409);
    return crew;
  }
  private roleOf(crew: CrewRecord, from: string) {
    if (from === "user") return "user";
    const slot = crew.slots.find((s) => s.terminalId === from);
    if (!slot) throw forbidden("not_member", "only this crew's agents post in its room");
    return slot.role;
  }

  // A post wakes whom `routeOf` says (D7): the user's, the roles it names or everyone; an
  // agent's, the roles it names, and the lead once its unread posts pile up (D10). The other
  // members read it on their next wake (roomPrefix). Each copy is a coordination message with
  // a request id derived from the post, so a retry sends none twice.
  async post(id: string, from: string, input: PostInput) {
    const crew = this.live(id);
    const fromRole = this.roleOf(crew, from);
    const posts = this.d.store.posts(id);
    const route = this.route(crew, from, input.text, posts);
    // A retry of a stored post gets it back, whatever the room said since.
    const stored = this.d.store.storedPost(`post:${from}:${input.requestId}`, input);
    // A retry warns of nothing again: its first answer did.
    if (stored)
      return {
        ...(await this.postAs(crew, from, fromRole, input, route.ok ? route : NOWHERE)),
        unread: [] as string[],
      };
    if (!route.ok)
      throw new CoordinationError(
        "no_addressee",
        `Start the first line with who must answer: ${[...route.roles, "all", "user"].map((r) => `@${r}`).join(", ")}. For example: @${route.roles[0] ?? "user"} **One bold sentence.**`,
        400,
      );
    if (input.replyTo && !posts.some((p) => p.id === input.replyTo))
      throw new CoordinationError("bad_request", `no post ${input.replyTo} in this room`, 400);
    if (from !== "user") this.mayAnswer(crew, fromRole, posts, route.addressed, input.replyTo);
    const unread = this.unread(posts, from, fromRole, input.replyTo);
    return { ...(await this.postAs(crew, from, fromRole, input, route)), unread };
  }
  // Posts that name the author whose copy has not reached its terminal yet: it posts without
  // having read them, the crossing `room post` warns of. The post it replies to counts as read.
  private unread(posts: RoomPost[], from: string, role: string, replyTo?: string) {
    return posts
      .filter((p) => {
        const to = addressedOfPost(p);
        const k = p.recipients.indexOf(from);
        if (p.id === replyTo || k < 0 || !(to.includes(role) || to.includes("all"))) return false;
        try {
          const status = this.d.coordination.getMessage(p.messageIds[k] as string).status;
          return status === "pending" || status === "delivering";
        } catch {
          return false;
        }
      })
      .map((p) => p.id);
  }
  // routeOf with the window roomPrefix reads: a wake counts once its copy did not fail. On a
  // contract 2 crew it also wakes the roles the post gives a ready queue item (`queueWakes`).
  private route(crew: CrewRecord, from: string, text: string, posts: RoomPost[]): Route {
    const r = routeOf(crew, from, text, posts, now(), (p, t) =>
      this.copyReached(p.messageIds[p.recipients.indexOf(t)]),
    );
    const fromRole = from === "user" ? "user" : crew.slots.find((s) => s.terminalId === from)?.role;
    if (!r.ok || crew.contract !== 2 || !fromRole) return r;
    const draft = { id: "", fromRole, kind: "post" as const, text, createdAt: now() };
    const roles = new Set(queueWakes(posts, draft, lead(crew).role).map((i) => i.role));
    const more = crew.slots.flatMap((s) =>
      roles.has(s.role) && s.terminalId && s.terminalId !== from ? [s.terminalId] : [],
    );
    if (!more.length) return r;
    const wake = [...new Set([...r.wake, ...more])];
    return { ...r, wake, fyi: r.fyi.filter((t) => !wake.includes(t)) };
  }

  // D3: once the user names roles, only they answer the user, until one of them has.
  // Answering is naming @user first, or replying to that post.
  private mayAnswer(
    crew: CrewRecord,
    fromRole: string,
    posts: RoomPost[],
    addressed: string[],
    replyTo?: string,
  ) {
    const i = posts.findLastIndex((p) => p.from === "user" && p.kind === "post");
    const asked = posts[i];
    if (!asked) return;
    const named = addressedOfPost(asked).filter((r) => r !== "all" && r !== "user");
    if (!named.length || named.includes(fromRole)) return;
    const answers = (to: string[], reply?: string) => to.includes("user") || reply === asked.id;
    if (!answers(addressed, replyTo)) return;
    if (
      posts
        .slice(i + 1)
        .some((p) => named.includes(p.fromRole) && answers(addressedOfPost(p), p.replyTo))
    )
      return;
    const who = named.map((r) => `@${r}`).join(", ");
    const leadRole = lead(crew).role;
    throw forbidden(
      "not_addressed",
      fromRole === leadRole
        ? `The user asked ${who} only. To ask the user something yourself, use: aos crew propose --ask`
        : `The user asked ${who} only; write to @${leadRole} if you have something to add.`,
    );
  }

  // Publishes a post on a route already taken, without the room's rules: the user's decisions
  // use it to hand a task to its member from the lead.
  private async postAs(
    crew: CrewRecord,
    from: string,
    fromRole: string,
    input: PostInput,
    route: Extract<Route, { ok: true }>,
  ) {
    const post = await this.publish(crew, `post:${from}:${input.requestId}`, input, {
      from,
      fromRole,
      kind: "post",
      text: input.text,
      recipients: route.wake,
      fyi: route.fyi,
      addressed: route.addressed,
      ...(input.replyTo && { replyTo: input.replyTo }),
    });
    const roleOf = new Map(crew.slots.map((s) => [s.terminalId, s.role]));
    const roles = (ids: string[]) => ids.map((t) => roleOf.get(t) ?? t);
    return {
      ...post,
      // The user reads the room: an agent's post naming @user reaches the user without a copy.
      reached: [
        ...roles(post.recipients),
        ...(from !== "user" && post.addressed?.includes("user") ? ["user"] : []),
      ],
      // Who reads it with their next wake (roomPrefix).
      later: roles(post.fyi ?? []),
      unmatched: route.unknown,
    };
  }

  // What a room copy adds for its reader (Messenger option): whether the post is for it, and
  // the posts it got without a turn since the last one that woke it, in room order.
  roomPrefix(m: CoordMessage): RoomPrefix | undefined {
    const ref = m.room;
    if (!ref) return;
    const crew = this.d.store.list().find((c) => c.id === ref.crew);
    const role = crew?.slots.find((s) => s.terminalId === m.to)?.role;
    if (!crew || !role) return;
    const posts = this.d.store.posts(crew.id);
    const w = posts.findIndex((p) => p.id === ref.post);
    const post = posts[w];
    if (!post) return;
    const addressed = addressedOfPost(post);
    // Woken for a queue item it made ready: the copy says which, not "do not answer it".
    const yours =
      crew.contract === 2 && post.kind === "post"
        ? queueWakes(posts.slice(0, w), post, lead(crew).role).filter((i) => i.role === role)
        : [];
    const audience =
      addressed.includes(role) || addressed.includes("all")
        ? "To you: answer it."
        : yours.length
          ? `Ready for you: ${yours.map((i) => `Q${i.n}`).join(", ")}. With no item in progress, take the first as the room says (\`**Taking Q${yours[0]?.n}.**\`).`
          : !addressed.length
            ? "To everyone: answer only if you add something of your own, in one post at most."
            : `To ${addressed.map((r) => `@${r}`).join(", ")}: for your information; do not answer it.`;
    let start = 0;
    for (let i = w - 1; i >= 0; i--) {
      const p = posts[i] as RoomPost;
      const k = p.recipients.indexOf(m.to);
      if (k >= 0 && this.copyReached(p.messageIds[k])) {
        start = i + 1;
        break;
      }
    }
    const fyi = posts.slice(start, w).filter((p) => p.fyi?.includes(m.to));
    // An image's URL means nothing to an agent: the line says one is there, `room read` has
    // its path.
    const line = (p: RoomPost) => {
      const first = firstLine(p.text).replace(/!\[[^\]]*\]\([^)]*\)/g, "[image]");
      return `- ${p.id} @${p.fromRole}: ${first.length > 160 ? `${first.slice(0, 159)}…` : first}`;
    };
    const shown = fyi.slice(-DIGEST_MAX);
    const digest = [
      ...(fyi.length > shown.length
        ? [`- +${fyi.length - shown.length} earlier: ${this.d.aos} room read --agent ${m.to}`]
        : []),
      ...shown.map(line),
    ];
    return { audience, digest, ...(crew.budget && { budget: this.budgetLine(crew, role) }) };
  }

  // What a crew spent, as the last budget check measured it (checkBudgets), so a room copy
  // reads it without a query of its own; measured now when no check has run yet.
  private readonly spent = new Map<string, Spent>();
  private measure(crew: CrewRecord): Spent {
    const ids = crew.slots.flatMap((s) => s.sessions);
    const read = ids.length && this.d.spend ? this.d.spend(ids, crew.createdAt) : undefined;
    const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);
    const byRole = new Map(
      crew.slots.map((s) => [
        s.role,
        s.sessions.reduce<number | null>((n, id) => add(n, read?.sessions.get(id) ?? null), null),
      ]),
    );
    // No session yet: nothing spent. No way to read the spend: unknown.
    const spent = { total: read ? read.total : this.d.spend ? 0 : null, byRole };
    this.spent.set(crew.id, spent);
    return spent;
  }
  private use(crew: CrewRecord, at: number, measured = this.spent.get(crew.id)): BudgetUse {
    if (!crew.budget) return {};
    return budgetUse(crew.budget, (measured ?? this.measure(crew)).total, crew, at);
  }
  // The line each room copy starts with, for a crew that has a budget.
  private budgetLine(crew: CrewRecord, role: string) {
    const use = this.use(crew, Date.now());
    const own = this.spent.get(crew.id)?.byRole.get(role);
    const yours = use.usd && typeof own === "number" ? ` Yours so far: $${own.toFixed(2)}.` : "";
    return `Crew budget, a challenge for all of you: ${budgetText(use)}.${yours}`;
  }

  // A crew with a budget that reached a step of it (80 % or 100 % of its dollars or its
  // minutes): one system post to its lead per step, keyed by the step, so none goes out twice.
  // The crew is never stopped: the user decides (docs/adr/0017-crews.md, "Budget"). Returns how
  // many went out.
  async checkBudgets(at = Date.now()): Promise<number> {
    let sent = 0;
    for (const crew of this.d.store.list()) {
      if (crew.stoppedAt || !crew.budget) continue;
      // A crew whose spend cannot be read leaves the others checked.
      try {
        const use = this.use(crew, at, this.measure(crew));
        for (const step of budgetSteps(use)) {
          const key = `budget:${crew.id}:${step}`;
          if (this.d.store.storedPost(key, {})) continue;
          await this.publish(crew, key, {}, this.budgetPost(crew, step, use, at));
          logger.info("crew budget step", { crew: crew.id, step });
          sent++;
        }
      } catch (err) {
        logger.error("crew budget", { crew: crew.id, err });
      }
    }
    return sent;
  }
  private budgetPost(crew: CrewRecord, step: string, use: BudgetUse, at: number) {
    const leadSlot = lead(crew);
    const [part, pct] = step.split(":");
    const what = part === "usd" ? "dollar" : "time";
    const text =
      pct === "100"
        ? `@${leadSlot.role} **The crew has spent its ${what} budget.** ${budgetText(use)}. The app does not stop the crew: post @user a short summary of what is done and what is left, and ask with a card whether to go on.`
        : `@${leadSlot.role} **The crew has used ${pct} % of its ${what} budget.** ${budgetText(use)}. Wrap up within it: finish the items in progress, queue nothing big, and keep the checks.`;
    return {
      from: "user",
      fromRole: "user",
      kind: "system" as const,
      text,
      recipients: leadSlot.terminalId ? [leadSlot.terminalId] : [],
      addressed: [leadSlot.role],
      createdAt: new Date(at).toISOString(),
    };
  }
  private copyReached(id: string | undefined) {
    if (!id) return false;
    try {
      return this.d.coordination.getMessage(id).status !== "failed";
    } catch {
      return false;
    }
  }

  private async publish(
    crew: CrewRecord,
    key: string,
    request: unknown,
    post: Pick<RoomPost, "from" | "fromRole" | "kind" | "text" | "recipients"> &
      Partial<
        Pick<
          RoomPost,
          "proposal" | "prompt" | "decision" | "fyi" | "addressed" | "replyTo" | "createdAt"
        >
      >,
  ): Promise<RoomPost> {
    const stored = this.d.store.addPost(key, request, {
      ...post,
      id: uuid(),
      crew: crew.id,
      messageIds: [],
      createdAt: post.createdAt ?? now(),
    }).post;
    if (!stored.recipients.length) return stored;
    const ref: RoomRef = {
      crew: crew.id,
      post: stored.id,
      name: crew.name,
      fromRole: stored.fromRole,
    };
    // The agents' copy names each pasted image by its path; the post keeps the URL it shows.
    // A copy is a message: a longer post goes cut, with where to read it whole.
    const whole = await this.d.images.notePaths(stored.text);
    const text =
      Buffer.byteLength(whole) <= MAX_MESSAGE_BYTES
        ? whole
        : `${fitBytes(whole, MAX_MESSAGE_BYTES - 1024)}\nThe post goes on: read it whole with \`${this.d.aos} room read\`.`;
    const ids = stored.recipients.map(
      (to, i) =>
        this.d.coordination.roomMessage(
          stored.from,
          { requestId: `room-${stored.id}-${i}`, to, text },
          ref,
        ).id,
    );
    const saved = this.d.store.updatePost(crew.id, stored.id, (p) => ({ ...p, messageIds: ids }));
    for (const m of ids)
      void this.d.messenger
        .deliver(m)
        .catch((err) => logger.error("room delivery failed", { crew: crew.id, err }));
    return saved;
  }

  // Only the lead proposes; the card waits in the room for the user.
  async propose(id: string, from: string, input: ProposalInput): Promise<RoomPost> {
    const crew = this.live(id);
    if (lead(crew).terminalId !== from || from === "user")
      throw forbidden("lead_only", "only the crew's lead proposes");
    const p = input.proposal;
    const roles = rolesOf(crew.slots);
    if (p.kind === "member") {
      if (roles.has(p.role)) throw new CoordinationError("role_taken", p.role, 409);
      if (crew.slots.length >= MAX_AGENTS)
        throw new CoordinationError("crew_full", `a crew holds ${MAX_AGENTS} agents`, 409);
    } else if (p.kind === "task") {
      if (p.to === lead(crew).role)
        throw new CoordinationError("lead_task", "the lead's own work needs no card", 409);
      if (!roles.has(p.to)) throw new CoordinationError("unknown_role", p.to, 409);
    } else if (p.kind === "remove" || p.kind === "replace") {
      if (p.role === lead(crew).role)
        throw new CoordinationError("lead_stays", "the lead is not removed or replaced", 409);
      if (!roles.has(p.role)) throw new CoordinationError("unknown_role", p.role, 409);
    }
    const text =
      p.kind === "member"
        ? `Proposes a new member @${p.role}: ${p.why}`
        : p.kind === "task"
          ? `Proposes a task for @${p.to}: ${p.text}\nWhy: ${p.why}`
          : p.kind === "remove"
            ? `Proposes to remove @${p.role}: ${p.why}`
            : p.kind === "replace"
              ? `Proposes to start @${p.role} again in a new terminal: ${p.why}${p.mission ? `\nNew mission: ${p.mission}` : ""}`
              : `Asks: ${p.question}\nOptions: ${p.options.join(" · ")}${p.why ? `\nWhy: ${p.why}` : ""}`;
    const prompt =
      p.kind === "member"
        ? memberPrompt(this.d.aos, crew, { ...p, harness: "claude" }, lead(crew).role)
        : undefined;
    // A member card still waiting for the same role is replaced by this one. One approved
    // that did not start is kept: approving it again retries it.
    const stale =
      p.kind === "member"
        ? this.d.store
            .posts(id)
            .filter(
              (c) =>
                c.proposal?.kind === "member" &&
                c.proposal.role === p.role &&
                !c.decision &&
                !c.replacedBy,
            )
        : [];
    const card = await this.publish(crew, `proposal:${from}:${input.requestId}`, input, {
      from,
      fromRole: lead(crew).role,
      kind: "proposal",
      text,
      recipients: [],
      proposal: p,
      prompt,
      decision: null,
    });
    for (const old of stale)
      if (old.id !== card.id)
        this.d.store.updatePost(id, old.id, (c) => ({
          ...c,
          replacedBy: card.id,
          decision: { state: "ignored", at: card.createdAt, error: null },
        }));
    return card;
  }

  // The user's call on a card. An approved member starts in the Deck; an approved task goes
  // to its member from the lead. The lead hears of an approval or a rejection.
  async decide(id: string, postId: string, raw: DecideInput): Promise<RoomPost> {
    // A blank edit is no edit: the lead's words run.
    let input: DecideInput = {
      ...raw,
      mission: raw.mission?.trim() || undefined,
      text: raw.text?.trim() || undefined,
    };
    const crew = this.live(id);
    const card = this.d.store.getPost(id, postId);
    if (!card.proposal) throw new CoordinationError("not_a_proposal", postId, 409);
    const p = card.proposal;
    if (p.kind === "ask" && input.state === "rejected")
      throw new CoordinationError("bad_request", "a question is answered or ignored", 400);
    if (p.kind === "ask" && input.state === "approved" && !input.answer)
      throw new CoordinationError("bad_request", "an answer is needed", 400);
    if ((input.mission && p.kind !== "member") || (input.text && p.kind !== "task"))
      throw new CoordinationError("bad_request", "a mission edits a member, a text a task", 400);
    // An approval that did not start can be approved again once its cause is gone, unless its
    // member already has a slot: then the roster's Retry starts it.
    const again = input.state === "approved" && approveAgain(card, rolesOf(crew.slots));
    // Approved again, a card keeps the edit it was first approved with, unless edited anew.
    if (again && card.decision)
      input = {
        ...input,
        mission: input.mission ?? card.decision.mission,
        text: input.text ?? card.decision.text,
      };
    // The lead's own words are no edit (sent back by "Undo edit" on an approval made again).
    if (p.kind === "member" && input.mission === p.mission.trim())
      input = { ...input, mission: undefined };
    if (p.kind === "task" && input.text === p.text.trim()) input = { ...input, text: undefined };
    if (card.decision && !again) {
      if (card.decision.state === input.state) return card;
      throw new CoordinationError("already_decided", card.decision.state, 409);
    }
    // The decision lands first, so a second click finds it and starts nothing twice.
    const at = now();
    const answer = p.kind === "ask" && input.state === "approved" ? input.answer : undefined;
    // What the user approved instead of the lead's words, kept so the card shows what ran.
    const edit = input.state === "approved" ? (input.mission ?? input.text) : undefined;
    const edits = {
      ...(answer && { answer }),
      ...(edit && input.mission && { mission: input.mission }),
      ...(edit && input.text && { text: input.text }),
    };
    this.d.store.updatePost(id, postId, (c) => ({
      ...c,
      decision: { state: input.state, at, error: null, ...edits },
    }));
    let error: string | null = null;
    // The lead must be there to hear the answer: a card it cannot get can be answered again.
    if (answer && !(await this.reachableLead(crew))) error = "the lead is not running";
    if (input.state === "approved" && p.kind === "member")
      error = await this.addMember(crew, card, input);
    if (input.state === "approved" && (p.kind === "remove" || p.kind === "replace"))
      try {
        // Already gone (the user removed it first): the card's ask is met.
        if (p.kind === "remove") {
          if (rolesOf(this.d.store.get(id).slots).has(p.role))
            await this.removeMember(id, p.role, false);
        } else await this.relaunch(id, p.role, { fresh: true, mission: p.mission, tell: false });
      } catch (err) {
        error = errorMessage(err);
      }
    if (input.state === "approved" && p.kind === "task") {
      const leadId = await this.reachableLead(crew);
      if (!leadId) error = "the lead is not running";
      else
        try {
          const text = `@${p.to} ${input.text ?? p.text}`;
          const route = this.route(crew, leadId, text, this.d.store.posts(id));
          if (!route.ok) throw Error(`no member @${p.to} in this crew`);
          await this.postAs(
            crew,
            leadId,
            lead(crew).role,
            { requestId: `task-${card.id}`, text },
            route,
          );
        } catch (err) {
          error = errorMessage(err);
        }
    }
    const decided = error
      ? this.d.store.updatePost(id, postId, (c) => ({
          ...c,
          decision: { state: input.state, at, error, ...edits },
        }))
      : this.d.store.getPost(id, postId);
    // An ignored member or task closes silently; an ignored question is the lead's to settle.
    if (input.state !== "ignored" || p.kind === "ask") {
      const what =
        p.kind === "member"
          ? `the new member @${p.role}`
          : p.kind === "task"
            ? `the task for @${p.to}`
            : p.kind === "remove"
              ? `removing @${p.role}`
              : p.kind === "replace"
                ? `starting @${p.role} again in a new terminal`
                : "";
      const outcome =
        p.kind === "ask"
          ? answer
            ? `answered «${clip(p.question)}»: ${answer}`
            : `ignored the question «${clip(p.question)}»: decide yourself or leave the work where it is`
          : input.state === "rejected"
            ? `rejected ${what}`
            : error
              ? `approved ${what}, but it did not start: ${error}`
              : `approved ${what}${edit ? `, edited to: ${edit}` : ""}`;
      const leadId = lead(crew).terminalId;
      await this.publish(
        crew,
        // One per decision, so an approval made again reaches the lead again; the decision
        // written above is what stops a second click.
        `decision:user:${card.id}:${uuid()}`,
        { post: card.id, state: input.state },
        {
          from: "user",
          fromRole: "user",
          kind: "system",
          text: `The user ${outcome}.`,
          recipients: leadId ? [leadId] : [],
          addressed: [lead(crew).role],
        },
      );
    }
    return decided;
  }

  // The user's "Done" on agents' posts to them: they wait no more. Returns how many changed.
  done(id: string, posts: string[]): { done: number } {
    this.d.store.get(id);
    const at = now();
    let n = 0;
    for (const p of this.d.store.posts(id))
      if (posts.includes(p.id) && p.kind === "post" && p.from !== "user" && !p.done) {
        this.d.store.updatePost(id, p.id, (x) => ({ ...x, done: at }));
        n++;
      }
    return { done: n };
  }

  private slotOf(crew: CrewRecord, role: string) {
    const i = crew.slots.findIndex((s) => s.role === role);
    if (i < 0) throw new CoordinationError("unknown_role", role, 404);
    return { i, slot: crew.slots[i] as SlotRecord };
  }

  // A system line to the lead about its crew: who left or came back.
  private async tell(crew: CrewRecord, text: string) {
    const leadId = lead(crew).terminalId;
    await this.publish(
      crew,
      `member:user:${uuid()}`,
      { text },
      {
        from: "user",
        fromRole: "user",
        kind: "system",
        text,
        recipients: leadId ? [leadId] : [],
        addressed: [lead(crew).role],
      },
    );
  }

  // A claimed queue item whose member went quiet (docs/adr/0017-crews.md, "The queue"): one
  // reminder to the member, then one line to the lead, each a system post whose key names the
  // claim, so none goes out twice. Skips a role that waits on the user and a terminal whose
  // activity cannot tell. Returns how many went out.
  async nudgeStale(at = Date.now()): Promise<number> {
    let sent = 0;
    for (const crew of this.d.store.list()) {
      if (crew.stoppedAt || crew.contract !== 2) continue;
      // A crew whose host fails leaves the others checked.
      try {
        sent += await this.nudgeCrew(crew, at);
      } catch (err) {
        logger.error("stale queue claims", { crew: crew.id, err });
      }
    }
    return sent;
  }
  private async nudgeCrew(crew: CrewRecord, at: number): Promise<number> {
    let sent = 0;
    const posts = this.d.store.posts(crew.id);
    const leadSlot = lead(crew);
    const items = queueOf(posts, leadSlot.role);
    if (![...items.values()].some((i) => i.state === "claimed")) return 0;
    const quiet = new Map<string, number>();
    for (const s of crew.slots) {
      const t = s.terminalId ? await this.d.terminals.get(s.terminalId) : undefined;
      if (t?.activity === "idle" && (t.state === "running" || t.state === "hibernated"))
        quiet.set(s.role, Date.parse(t.lastOutputAt ?? t.startedAt));
    }
    const waits = waitingItems(posts, rolesOf(crew.slots), crew.contract);
    const held = (role: string) =>
      waits.some((p) => {
        const c = p.proposal;
        if (!c) return p.fromRole === role;
        return c.kind === "ask" || ("role" in c && c.role === role) || ("to" in c && c.to === role);
      });
    const key = (claim: string, step: StaleStep) => `stale-claim:${claim}:${step}`;
    const stale = staleClaims(
      items,
      at,
      (role) => quiet.get(role) ?? null,
      (claim, step) => {
        const p = this.d.store.storedPost(key(claim, step), {});
        return p ? Date.parse(p.createdAt) : null;
      },
      held,
    );
    for (const { item, step } of stale) {
      // A post that came in while the terminals were read may have settled it.
      const now = queueOf(this.d.store.posts(crew.id), leadSlot.role).get(item.n);
      if (now?.state !== "claimed" || now.claim?.post !== item.claim.post) continue;
      const to = step === "member" ? crew.slots.find((s) => s.role === item.role) : leadSlot;
      const min = Math.round((at - Date.parse(item.claim.at)) / 60_000);
      const text =
        step === "member"
          ? `@${item.role} **Q${item.n} is still yours.** It has no \`**Q${item.n} done.**\` after ${min} min and your terminal is quiet: carry on with it, post it done, or tell @${leadSlot.role} what blocks you.`
          : `@${leadSlot.role} **Q${item.n} has stalled.** @${item.role} took it ${min} min ago and stayed quiet after a reminder: check on it, drop it and queue it again under a new number, or propose to replace @${item.role}.`;
      await this.publish(
        crew,
        key(item.claim.post, step),
        {},
        {
          from: "user",
          fromRole: "user",
          kind: "system",
          text,
          recipients: to?.terminalId ? [to.terminalId] : [],
          addressed: [to?.role ?? leadSlot.role],
          createdAt: new Date(at).toISOString(),
        },
      );
      logger.info("stale queue claim", { crew: crew.id, item: item.n, role: item.role, step });
      sent++;
    }
    return sent;
  }

  // The user's "Close" on a member: its terminal stops; its place stays, to start again.
  async stopMember(id: string, role: string): Promise<CrewView> {
    const crew = this.live(id);
    const { slot } = this.slotOf(crew, role);
    if (!slot.terminalId)
      throw new CoordinationError("not_running", `@${role} has no terminal`, 409);
    if (!(await this.d.terminals.stop(slot.terminalId)))
      throw new CoordinationError("not_running", `@${role} is not running`, 409);
    await this.tell(crew, `The user closed @${role}.`);
    return this.view(id);
  }

  // The user's "Relaunch", or an approved "replace" card (`fresh`). A running member restarts
  // in its terminal with its session, and a lost one comes back the same way; one whose
  // terminal ended or was removed, or a `fresh` one, starts in a new terminal with its
  // mission (or the card's) and reads the room first.
  async relaunch(
    id: string,
    role: string,
    opts: { fresh?: boolean; mission?: string; tell?: boolean } = {},
  ): Promise<CrewView> {
    const crew = this.live(id);
    const { i, slot } = this.slotOf(crew, role);
    if (slot.state === "pending")
      throw new CoordinationError("starting", `@${role} is starting`, 409);
    const t = slot.terminalId ? await this.d.terminals.get(slot.terminalId) : undefined;
    if (!opts.fresh && t?.state === "running") {
      const r = await this.d.terminals.restart(t.id);
      if (!r || "refused" in r)
        throw new CoordinationError(
          "not_restarted",
          r ? RESTART_REFUSAL_TEXT[r.refused] : "no such terminal",
          409,
        );
    } else if (!opts.fresh && (t?.state === "lost" || t?.state === "hibernated")) {
      if (!(await this.d.terminals.resume(t.id)))
        throw new CoordinationError("not_resumed", `@${role} could not come back`, 409);
    } else {
      // Its place is pending before the old terminal goes, so nothing adopts it meanwhile.
      const base = opts.mission
        ? i === 0
          ? slot.prompt
          : memberPrompt(this.d.aos, crew, { ...slot, mission: opts.mission }, lead(crew).role)
        : slot.prompt;
      this.setSlot(id, slot.launchRequestId, {
        state: "pending",
        terminalId: null,
        launchRequestId: uuid(),
        error: null,
        ...(opts.mission && { mission: opts.mission }),
        prompt: takeover(base, this.d.aos),
      });
      if (t) void this.discard(t.id, id, role);
      void this.kick(id);
    }
    if (opts.tell !== false) await this.tell(crew, `The user started @${role} again.`);
    return this.view(id);
  }

  // The user's "Remove", or an approved "remove" card: the member leaves the crew and its role
  // is free again. The lead stays: stopping the crew is the way to end it.
  // ponytail: the removed member's spend leaves the crew's total; keep removed slots when the
  // user wants a crew's full cost.
  async removeMember(id: string, role: string, tell = true): Promise<CrewView> {
    const crew = this.live(id);
    const { i, slot } = this.slotOf(crew, role);
    if (i === 0)
      throw new CoordinationError("lead_stays", "the lead stays: stop the crew instead", 409);
    this.d.store.update(id, (c) => ({ ...c, slots: c.slots.filter((s) => s.role !== role) }));
    if (slot.terminalId) void this.discard(slot.terminalId, id, role);
    if (tell) await this.tell(crew, `The user removed @${role} from the crew.`);
    return this.view(id);
  }

  // Stops a terminal that left its crew and removes it once it exited.
  private async discard(terminal: string, crew: string, role: string) {
    try {
      await this.d.terminals.stop(terminal);
      for (let waited = 0; waited < EXIT_WAIT_MS; waited += 250) {
        if ((await this.d.terminals.get(terminal))?.state !== "running") break;
        await Bun.sleep(250);
      }
      if (!(await this.d.terminals.remove(terminal)))
        logger.warn("crew member still running, kept", { crew, role, terminal });
    } catch (err) {
      logger.warn("crew member not removed", { crew, role, err });
    }
  }

  // Null once the member started (or is starting); otherwise why it did not.
  private async addMember(
    crew: CrewRecord,
    card: RoomPost,
    input: DecideInput,
  ): Promise<string | null> {
    const p = card.proposal;
    if (p?.kind !== "member" || !card.prompt) return "not a member proposal";
    const leadId = await this.runningLead(crew);
    if (!leadId) return "the lead is not running";
    // Read again after that await, and no await from here to the new slot: two approvals at
    // once never add the same role twice or pass the cap.
    const fresh = this.d.store.get(crew.id);
    if (fresh.stoppedAt) return "crew_stopped: this crew was stopped";
    if (fresh.slots.length >= MAX_AGENTS) return `crew_full: a crew holds ${MAX_AGENTS} agents`;
    if (fresh.slots.some((s) => s.role === p.role)) return `role_taken: ${p.role}`;
    const deck = this.d.workspace.read().decks.find((m) => m.id === crew.id);
    if (!deck) return "deck_missing: the crew's Deck was closed";
    const mission = input.mission ?? p.mission;
    const slot: SlotRecord = {
      role: p.role,
      // The lead's model and effort name a Claude model; another harness runs on the user's.
      ...(input.harness
        ? { harness: input.harness, model: input.model, effort: input.effort }
        : { harness: "claude" as const, model: p.model, effort: p.effort }),
      mission,
      launchRequestId: uuid(),
      terminalId: null,
      state: "pending",
      error: null,
      // An edited mission rebuilds the prompt the card was made with.
      prompt: input.mission
        ? memberPrompt(this.d.aos, crew, { ...p, mission, harness: "claude" }, lead(crew).role)
        : card.prompt,
      sessions: [],
    };
    const next = this.d.store.update(crew.id, (c) => ({ ...c, slots: [...c.slots, slot] }));
    const i = next.slots.length - 1;
    const started = await this.launchSlot(next, i, leadId);
    return started
      ? null
      : (this.d.store.get(crew.id).slots.find((s) => s.launchRequestId === slot.launchRequestId)
          ?.error ?? "launch failed");
  }

  // Marked stopped first, so a launch still running starts no one else (launchPending, adopt).
  async stop(id: string): Promise<CrewView> {
    if (!this.d.store.get(id).stoppedAt)
      this.d.store.update(id, (c) => ({ ...c, stoppedAt: now() }));
    const crew = this.d.store.get(id);
    for (const s of crew.slots)
      if (s.terminalId)
        await this.end(s.terminalId).catch((err) =>
          logger.warn("crew stop failed", { crew: id, role: s.role, err }),
        );
    return this.view(id);
  }

  // A hibernated or lost member has no process to stop, and a message or a Resume would bring
  // it back: it is removed as it is. Its conversation stays in the agent's own files. One
  // that came back meanwhile refuses the removal and is stopped.
  private async end(terminal: string) {
    const state = (await this.d.terminals.get(terminal))?.state;
    const away = state === "hibernated" || state === "lost";
    if (away && (await this.d.terminals.remove(terminal))) return;
    await this.d.terminals.stop(terminal);
  }

  // The room's texts, which keep the images they show for as long as the crew is kept.
  postTexts(): string[] {
    return this.d.store.postTexts();
  }
  // Every terminal a crew's slot holds, for the crews' pool of running terminals.
  terminalIds(): Set<string> {
    return new Set(
      this.d.store
        .list()
        .flatMap((c) => c.slots.flatMap((s) => (s.terminalId ? [s.terminalId] : []))),
    );
  }
  // The crew of the calling agent: the newest one it is a member of.
  crewOf(from: string) {
    return this.d.store.list().find((c) => c.slots.some((s) => s.terminalId === from));
  }
  self(from: string) {
    const crew = this.crewOf(from);
    if (!crew) throw new CoordinationError("no_crew", "this agent is in no crew", 404);
    return { crew: crew.id, role: this.roleOf(crew, from), lead: lead(crew).role };
  }

  // The crews still at work, for the Deck list and the alerts: a stopped crew, or one whose
  // terminals all ended, waits on nobody.
  async summaries(): Promise<CrewSummary[]> {
    const statusOf = await this.statuses();
    return this.d.store
      .list()
      .filter((c) => {
        const st = statusOf(c);
        return st !== "stopped" && st !== "ended";
      })
      .map((c) => ({
        id: c.id,
        name: c.name,
        ...waits(c, this.d.store.posts(c.id)),
        terminals: c.slots.flatMap((s) => (s.terminalId ? [s.terminalId] : [])),
      }));
  }

  // Each crew's status from one read of the terminals.
  private async statuses() {
    const terminals = new Map((await this.d.terminals.list()).map((t) => [t.id, t]));
    const statusOf = (c: CrewRecord) =>
      status(
        c,
        c.slots.map((s) => ({
          terminalState: s.terminalId ? (terminals.get(s.terminalId)?.state ?? null) : null,
          state: s.state,
        })),
      );
    return Object.assign(statusOf, { terminals });
  }

  // A Claude session started in a member's terminal (agents/state.ts onSession): kept, so the
  // crew's cost counts it after a /clear replaces it.
  recordSession(terminalId: string, sessionId: string) {
    const crew = this.d.store.list().find((c) => c.slots.some((s) => s.terminalId === terminalId));
    if (!crew) return;
    if (crew.slots.find((s) => s.terminalId === terminalId)?.sessions.includes(sessionId)) return;
    this.d.store.update(crew.id, (c) => ({
      ...c,
      slots: c.slots.map((s) =>
        s.terminalId === terminalId ? { ...s, sessions: [...s.sessions, sessionId] } : s,
      ),
    }));
  }

  // `paths`: for an agent (`aos room read`), each pasted image as the file it can open.
  async view(id: string, since?: string, paths = false): Promise<CrewView> {
    const crew = this.d.store.get(id);
    const terminals = new Map((await this.d.terminals.list()).map((t) => [t.id, t]));
    const members = crew.slots.map((s) => {
      const t = s.terminalId ? terminals.get(s.terminalId) : undefined;
      return { ...s, terminalState: t?.state ?? null, asks: Boolean(t?.agent?.asks) };
    });
    const roleOf = new Map(crew.slots.map((s) => [s.terminalId, s.role]));
    let posts = this.d.store.posts(id);
    const pending = waiting(crew, posts);
    if (since) {
      // An unknown id is an error, never the whole room again or nothing at all.
      const at = posts.findIndex((p) => p.id === since);
      if (at < 0) throw new CoordinationError("post_not_found", since, 404);
      posts = posts.slice(at + 1);
    }
    if (paths)
      posts = await Promise.all(
        posts.map(async (p) => ({ ...p, text: await this.d.images.notePaths(p.text) })),
      );
    const { slots: _slots, ...rest } = crew;
    return {
      ...rest,
      status: status(crew, members),
      waiting: pending,
      members,
      posts: posts.map((p) => ({
        ...p,
        deliveries: p.messageIds.map((m, i) => {
          const to = p.recipients[i] ?? "";
          const role = roleOf.get(to) ?? to;
          try {
            const msg = this.d.coordination.getMessage(m);
            return { to, role, status: msg.status, error: msg.error };
          } catch {
            return { to, role, status: "pruned", error: null };
          }
        }),
      })),
    };
  }

  // Drops crews that ended more than the ledger window ago, their posts and their copies.
  private async prune() {
    const statusOf = await this.statuses();
    const { terminals } = statusOf;
    const since = keptSince();
    const old = this.d.store.list().filter((c) => {
      const st = statusOf(c);
      if (st !== "stopped" && st !== "ended") return false;
      const ends = c.slots.map((s) => (s.terminalId && terminals.get(s.terminalId)?.endedAt) || "");
      const last = [c.stoppedAt ?? "", c.createdAt, this.d.store.lastPostAt(c.id) ?? "", ...ends]
        .sort()
        .at(-1);
      return (last ?? "") < since;
    });
    const ids = old.map((c) => c.id);
    this.d.coordination.pruneRoom(ids);
    this.d.store.remove(ids);
  }
}

// Stored: launching or stopped. Derived: whether the members' terminals still run.
export function status(
  crew: Pick<CrewRecord, "stoppedAt">,
  members: { state: SlotRecord["state"]; terminalState: TerminalState | null }[],
): CrewStatus {
  if (crew.stoppedAt) return "stopped";
  if (members.some((m) => m.state === "pending")) return "launching";
  // A hibernated member keeps its place and wakes on a message: the crew still runs.
  const running = members.filter((m) => isOpen(m.terminalState)).length;
  if (running === members.length) return "running";
  return running === 0 ? "ended" : "partial";
}

// How many things wait on the user (shared/crews.ts `waitingItems`).
const waiting = (crew: CrewRecord, posts: RoomPost[]) => waits(crew, posts).waiting;
// The same, with the @user posts among them counted apart.
function waits(crew: CrewRecord, posts: RoomPost[]) {
  const items = waitingItems(posts, rolesOf(crew.slots), crew.contract);
  return { waiting: items.length, mentions: items.filter((p) => !p.proposal).length };
}
