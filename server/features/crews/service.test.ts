import { expect, test } from "bun:test";
import { Hono } from "hono";
import { type CrewInput, MAX_AGENTS, type ProposalInput, roomTile } from "../../../shared/crews.ts";
import type { LaunchSpec, LaunchStatus } from "../../../shared/host-contract.ts";
import { MAX_BLOCKS } from "../../../shared/workspace.ts";
import { SERVER_ERRORS } from "../../app-errors.ts";
import { openDb } from "../../db.ts";
import { errorHandler } from "../../errors.ts";
import { deliveryText } from "../coordination/messages.ts";
import { CoordinationStore } from "../coordination/store.ts";
import type { TerminalInfo } from "../terminals/contract.ts";
import { WorkspaceStore } from "../workspace/store.ts";
import { leadPrompt, memberPrompt } from "./prompts.ts";
import { crewRoutes } from "./routes.ts";
import { BLOCK, type CrewDeps, Crews } from "./service.ts";
import { CrewStore } from "./store.ts";

type Fake = Pick<TerminalInfo, "id" | "harness" | "state" | "endedAt" | "parent"> & {
  agent: null;
};

// A host that starts terminals t1, t2… and fails a launch when `refuse` says so: with a
// stored status, "unseen" (no status), or "unreachable" (its status cannot be read).
type Refusal = LaunchStatus["state"] | "unseen" | "unreachable" | null;
function host() {
  const terminals = new Map<string, Fake>();
  const statuses = new Map<string, LaunchStatus>();
  const created: LaunchSpec[] = [];
  const parents = new Map<string, string>();
  const names = new Map<string, string | null>();
  const restarted: string[] = [];
  const resumed: string[] = [];
  let refuse: (spec: LaunchSpec) => Refusal = () => null;
  let unreachable = false;
  const start = (spec: LaunchSpec) => {
    const t: Fake = {
      id: `t${terminals.size + 1}`,
      harness: spec.harness,
      state: "running",
      endedAt: null,
      parent: spec.parent ?? null,
      agent: null,
    };
    terminals.set(t.id, t);
    return t as unknown as TerminalInfo;
  };
  return {
    terminals,
    statuses,
    created,
    parents,
    names,
    restarted,
    resumed,
    refuse: (f: typeof refuse) => {
      refuse = f;
      unreachable = false;
    },
    start,
    api: {
      async create(spec: LaunchSpec) {
        created.push(spec);
        const state = refuse(spec);
        if (state === "unreachable") unreachable = true;
        if (state === "unseen" || state === "unreachable") throw new Error("host gone");
        if (state && spec.requestId) {
          statuses.set(spec.requestId, {
            fingerprint: "",
            state,
            terminal: null,
            error: `refused (${state})`,
          });
          throw new Error("launch failed");
        }
        return start(spec);
      },
      launchStatus: (id: string) => {
        if (unreachable) throw new Error("host gone");
        return statuses.get(id) ?? null;
      },
      setParent: (id: string, parent: string) => void parents.set(id, parent),
      rename: (id: string, name: string | null) => {
        names.set(id, name);
        return true;
      },
      // The host's rule: only a running terminal is stopped.
      stop: (id: string) => {
        const t = terminals.get(id);
        if (t?.state !== "running") return false;
        t.state = "exited";
        return true;
      },
      get: (id: string) => terminals.get(id) as unknown as TerminalInfo | undefined,
      list: () => [...terminals.values()] as unknown as TerminalInfo[],
      // The host's rules: only an ended terminal is removed; a restart keeps the id.
      remove: (id: string) => {
        if (terminals.get(id)?.state === "running") return false;
        return terminals.delete(id);
      },
      restart: async (id: string) => {
        const t = terminals.get(id);
        if (t?.state !== "running") return { refused: "not_running" as const };
        restarted.push(id);
        return { terminal: t as unknown as TerminalInfo };
      },
      resume: async (id: string) => {
        const t = terminals.get(id);
        if (t?.state !== "lost" && t?.state !== "hibernated") return undefined;
        resumed.push(id);
        t.state = "running";
        return t as unknown as TerminalInfo;
      },
    },
  };
}

function setup({
  decks = true,
  memory,
  sleepRisk,
  spend,
}: {
  decks?: boolean;
  memory?: CrewDeps["memory"];
  sleepRisk?: CrewDeps["sleepRisk"];
  spend?: CrewDeps["spend"];
} = {}) {
  const db = openDb(":memory:");
  const workspace = new WorkspaceStore(db);
  if (decks)
    workspace.apply({
      requestId: crypto.randomUUID(),
      expectedRevision: 0,
      action: { kind: "import", decks: [{ id: "deck-1", name: "Deck 1", ids: [] }] },
    });
  const coordination = new CoordinationStore(db);
  const delivered: string[] = [];
  const h = host();
  const crews = new Crews({
    memory,
    sleepRisk,
    store: new CrewStore(db),
    coordination,
    messenger: { deliver: async (id) => void delivered.push(id) },
    terminals: h.api,
    workspace,
    images: { notePaths: fakePaths },
    aos: "/app/bin/aos",
    spend,
  });
  return { db, workspace, coordination, delivered, h, crews };
}

// The image store's rewrite, as its tests check it: a pasted image's URL becomes its file.
const fakePaths = async (text: string) => text.replaceAll("/api/images/note:", "/data/pastes/");

const input = (slots: CrewInput["slots"], over: Partial<CrewInput> = {}): CrewInput => ({
  requestId: crypto.randomUUID(),
  name: "Docs crew",
  purpose: "Rewrite the setup guide",
  location: "scratch",
  slots,
  ...over,
});
// Launches run in the background: these wait for them, then read the room.
const launch = async (crews: Crews, i: CrewInput) => {
  const { id } = await crews.launch(i);
  await crews.settled(id);
  return crews.view(id);
};
const retry = async (crews: Crews, id: string) => {
  await crews.retry(id);
  await crews.settled(id);
  return crews.view(id);
};
const three: CrewInput["slots"] = [
  { role: "lead", harness: "claude" },
  { role: "writer", harness: "claude", mission: "Write the guide" },
  { role: "reviewer", harness: "codex" },
];

test("a launch makes the Deck with its room, then the lead, then members under the lead", async () => {
  const { crews, workspace, h } = setup();
  const view = await launch(crews, input(three));
  const deck = workspace.read().decks.find((d) => d.id === view.id);
  expect(deck?.block).toBe(BLOCK);
  expect(deck?.ids).toEqual([roomTile(view.id)]);
  expect(h.created.map((s) => s.parent)).toEqual([undefined, "t1", "t1"]);
  expect([...h.parents]).toEqual([
    ["t2", "t1"],
    ["t3", "t1"],
  ]);
  expect([...h.names.values()]).toEqual(["lead", "writer", "reviewer"]);
  expect(view.status).toBe("running");
  expect(view.members.map((m) => m.state)).toEqual(["launched", "launched", "launched"]);
  expect(h.created[1]?.prompt).toContain("@lead leads it");
  // The same request again is the same crew: nothing starts twice.
  const again = await crews.launch({ ...input(three), requestId: view.id });
  expect(again.id).toBe(view.id);
  expect(h.created).toHaveLength(3);
});

const memoryPosts = (view: { posts: { text: string }[] }) =>
  view.posts.filter((p) => p.text.startsWith("The Mac is short of memory"));

test("with the Mac short of memory a launch waits for it to ease, and the room says so once", async () => {
  // Pressed for the first three reads, then fine.
  let reads = 0;
  const { crews, h } = setup({
    memory: { level: () => (++reads <= 3 ? "warn" : "ok"), pollMs: 1 },
  });
  const view = await launch(crews, input(three));
  expect(h.created).toHaveLength(3);
  expect(reads).toBeGreaterThan(3);
  expect(memoryPosts(view)).toHaveLength(1);
  expect(memoryPosts(view)[0]).toMatchObject({ kind: "system", recipients: [] });
});

test("a launch with the Mac about to sleep says so in the room once, and a relaunch does not", async () => {
  const risk = "The Mac is on battery: it sleeps when idle.";
  const { crews } = setup({ sleepRisk: async () => risk });
  const view = await launch(crews, input(three));
  expect(view.posts.filter((p) => p.text === risk)).toMatchObject([
    { kind: "system", recipients: [] },
  ]);
  const again = await launch(crews, { ...input(three), requestId: view.id });
  expect(again.posts.filter((p) => p.text === risk)).toHaveLength(1);
  // No risk, or a reading that fails, says nothing and never stops the launch.
  const thrown = (): Promise<string | null> => {
    throw new Error("pmset, before any promise");
  };
  for (const sleepRisk of [async () => null, () => Promise.reject(new Error("pmset")), thrown]) {
    const quiet = setup({ sleepRisk });
    const launched = await launch(quiet.crews, input(three));
    expect(quiet.h.created).toHaveLength(3);
    expect(launched.posts.filter((p) => p.kind === "system" && /sleep/.test(p.text))).toEqual([]);
  }
});

test("the memory guard's word reaches the room of the member it stopped, and no other", async () => {
  const { crews, h } = setup();
  const view = await launch(crews, input(three));
  expect(h.created).toHaveLength(3);
  await crews.saysGuard("t2", "Paused: bun test");
  await crews.saysGuard("no-such-terminal", "Paused: tsc");
  const said = (await crews.view(view.id)).posts.filter((p) => p.text.startsWith("Paused"));
  expect(said).toMatchObject([{ kind: "system", text: "Paused: bun test", recipients: [] }]);
});

test("memory that never eases delays the whole crew once, never cancels it", async () => {
  const { crews, h } = setup({ memory: { level: () => "critical", waitMs: 5, pollMs: 1 } });
  const view = await launch(crews, input(three));
  expect(h.created).toHaveLength(3);
  expect(memoryPosts(view)).toHaveLength(1);
});

test("a crew stopped while it waits for memory starts no one", async () => {
  const { crews, h } = setup({ memory: { level: () => "critical", waitMs: 200, pollMs: 1 } });
  const { id } = await crews.launch(input(three));
  await Bun.sleep(10);
  await crews.stop(id);
  await crews.settled(id);
  expect(h.created).toHaveLength(0);
});

test("a member removed while the crew waits for memory does not leave another unstarted", async () => {
  // Fine for the lead, then pressed until the test eases it.
  const mac = { started: () => 0, eased: false };
  const { crews, h } = setup({
    memory: {
      level: () => (mac.eased || mac.started() === 0 ? "ok" : "critical"),
      waitMs: 5_000,
      pollMs: 1,
    },
  });
  mac.started = () => h.created.length;
  const { id } = await crews.launch(input(three));
  await Bun.sleep(15);
  expect(h.created).toHaveLength(1);
  await crews.removeMember(id, "writer");
  mac.eased = true;
  await crews.settled(id);
  const view = await crews.view(id);
  expect(view.members.map((m) => [m.role, m.state])).toEqual([
    ["lead", "launched"],
    ["reviewer", "launched"],
  ]);
});

test("a workspace no browser synced has no Decks: the launch stops before any agent", async () => {
  const { crews, h } = setup({ decks: false });
  await expect(crews.launch(input(three))).rejects.toThrow(/workspace_empty/);
  expect(h.created).toHaveLength(0);
});

test("a lead that does not start stops the members, and retry starts the crew", async () => {
  const { crews, h } = setup();
  h.refuse(() => "rejected");
  const view = await launch(crews, input(three));
  expect(view.members.map((m) => m.state)).toEqual(["failed", "pending", "pending"]);
  expect(h.created).toHaveLength(1);
  h.refuse(() => null);
  const retried = await retry(crews, view.id);
  expect(retried.members.map((m) => m.state)).toEqual(["launched", "launched", "launched"]);
  // A refused request is never reused: the lead got a new request id.
  expect(h.created[1]?.requestId).not.toBe(h.created[0]?.requestId);
});

test("retry adopts what the host finished, relaunches what it refused, leaves the uncertain", async () => {
  const { crews, h } = setup();
  h.refuse((s) => (s.prompt?.includes("You are @writer") ? "uncertain" : null));
  const view = await launch(crews, input(three));
  expect(view.members.map((m) => m.state)).toEqual(["launched", "uncertain", "launched"]);
  const writer = view.members[1];
  if (!writer) throw new Error("no writer");
  // Still uncertain at the host: nothing starts again.
  await retry(crews, view.id);
  expect(h.created).toHaveLength(3);
  // The host finished it meanwhile: adopted, not started again.
  const late = h.start({ harness: "claude", location: "scratch" });
  h.statuses.set(writer.launchRequestId, {
    fingerprint: "",
    state: "finished",
    terminal: late,
    error: null,
  });
  const adopted = await retry(crews, view.id);
  expect(adopted.members[1]?.terminalId).toBe(late.id);
  expect(h.parents.get(late.id)).toBe("t1");
  expect(h.created).toHaveLength(3);
});

test("an agent's post wakes the roles it names, never its author, once", async () => {
  const { crews, coordination, delivered } = setup();
  const { id } = await launch(crews, input(three));
  // The user's post naming a member reaches that member alone.
  const fromUser = await crews.post(id, "user", { requestId: "p1", text: "@writer start" });
  expect(fromUser.recipients).toEqual(["t2"]);
  const fromWriter = await crews.post(id, "t2", { requestId: "p2", text: "done, @all check" });
  expect(fromWriter.recipients).toEqual(["t1", "t3"]);
  const m = coordination.getMessage(fromWriter.messageIds[1] as string);
  expect(m).toMatchObject({ from: "t2", to: "t3", room: { crew: id, fromRole: "writer" } });
  const text = deliveryText(m, crews.roomPrefix(m));
  expect(text).toStartWith(`[Agentic OS room "Docs crew" · post ${fromWriter.id} from @writer]`);
  expect(text).toContain("To you: answer it.\ndone, @all check");
  expect(text).toContain(`room post --agent t3 --text-file <file>, with --reply ${fromWriter.id}`);
  // An email-like "a@lead" is not a mention, and an agent must name someone.
  const plain = await crews.post(id, "t3", { requestId: "p3", text: "@writer mail a@lead" });
  expect(plain).toMatchObject({ recipients: ["t2"], fyi: ["t1"], later: ["lead"] });
  await expect(crews.post(id, "t3", { requestId: "p4", text: "mail" })).rejects.toThrow(
    /no_addressee.*@lead, @writer, @all, @user/,
  );
  // A retry with the same request id sends nothing new.
  const before = coordination.messages().length;
  const again = await crews.post(id, "t2", { requestId: "p2", text: "done, @all check" });
  expect(again.messageIds).toEqual(fromWriter.messageIds);
  expect(coordination.messages()).toHaveLength(before);
  expect(delivered).toHaveLength(before + 2);
});

test("only the crew's agents post; only its lead proposes", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  h.start({ harness: "claude", location: "scratch" });
  await expect(crews.post(id, "t4", { requestId: "x", text: "hi" })).rejects.toThrow(/not_member/);
  const proposal = { kind: "task", to: "writer", text: "Add a FAQ", why: "users ask" } as const;
  await expect(crews.propose(id, "t2", { requestId: "q", proposal })).rejects.toThrow(/lead_only/);
});

test("an approved member starts under the lead on the user's harness; a full Deck refuses", async () => {
  const { crews, h, workspace } = setup();
  const { id } = await launch(crews, input([{ role: "lead", harness: "claude" }]));
  const card = await crews.propose(id, "t1", {
    requestId: "m1",
    proposal: {
      kind: "member",
      role: "tester",
      mission: "Run the guide",
      why: "nobody checks",
      model: "sonnet",
    },
  });
  expect(card.prompt).toContain("You are @tester");
  const decided = await crews.decide(id, card.id, { state: "approved", harness: "codex" });
  expect(decided.decision).toMatchObject({ state: "approved", error: null });
  expect(h.created[1]).toMatchObject({ harness: "codex", parent: "t1" });
  // The lead's Claude model never reaches another harness.
  expect(h.created[1]?.model).toBeUndefined();
  // A second click starts nothing.
  await crews.decide(id, card.id, { state: "approved" });
  expect(h.created).toHaveLength(2);
  // The lead hears of it.
  const view = await crews.view(id);
  expect(view.posts.at(-1)).toMatchObject({ kind: "system", recipients: ["t1"] });
  // Members take no tile: the Deck holds only the room.
  expect(workspace.read().decks.find((d) => d.id === id)?.ids).toEqual([roomTile(id)]);
  // The lead stopped: the next approval is refused in the room.
  (h.terminals.get("t1") as Fake).state = "exited";
  const next = await crews.propose(id, "t1", {
    requestId: "m2",
    proposal: { kind: "member", role: "editor", mission: "Edit", why: "style" },
  });
  const refused = await crews.decide(id, next.id, { state: "approved" });
  expect(refused.decision?.error).toMatch(/lead is not running/);
  expect(h.created).toHaveLength(2);
  // The lead back, the same card approved again starts the member, and the lead hears again.
  (h.terminals.get("t1") as Fake).state = "running";
  const again = await crews.decide(id, next.id, { state: "approved" });
  expect(again.decision).toMatchObject({ state: "approved", error: null });
  expect(h.created).toHaveLength(3);
  const told = (await crews.view(id)).posts.filter((p) => p.kind === "system");
  expect(told.map((p) => p.text).slice(-2)).toEqual([
    expect.stringContaining("did not start"),
    "The user approved the new member @editor.",
  ]);
});

test("an approved task goes to its member from the lead", async () => {
  const { crews } = setup();
  const { id } = await launch(crews, input(three));
  const card = await crews.propose(id, "t1", {
    requestId: "t",
    proposal: { kind: "task", to: "reviewer", text: "Check the links", why: "two are dead" },
  });
  await crews.decide(id, card.id, { state: "approved" });
  const task = (await crews.view(id)).posts.find((p) => p.text === "@reviewer Check the links");
  expect(task).toMatchObject({ from: "t1", fromRole: "lead", recipients: ["t3"] });
});

// The queue pilot (2026-12-13) is measured from these exact markers in room posts: a change to
// them needs the measurement changed with it.
test("lead and members share the numbered queue and its claim and accept markers", () => {
  const crew = { name: "c", purpose: "p", location: "repo:x" };
  const lead = leadPrompt("/aos", crew, { role: "lead", harness: "claude" }, []);
  const member = memberPrompt("/aos", crew, { role: "web", harness: "claude" }, "lead");
  // The markers shared/crew-queue.ts reads, in the words both prompts give them.
  for (const prompt of [lead, member]) {
    expect(prompt).toContain("`Q<n> @<role> <task>`, ending in `after Q<m>`");
    expect(prompt).toContain("`**Q<n> dropped.**` from @lead removes one");
    expect(prompt).toContain("`**Q<m> accepted.**` post of @lead");
    expect(prompt).toContain("`@lead **Taking Q<n>.**` before you edit, with a line `Files:`");
    expect(prompt).toContain("a line `Check:` (the test or command that proves it done)");
    expect(prompt).toContain("post `@lead **Q<n> done.**` with what changed");
    expect(prompt).toContain("that closes an item nobody waits on");
    expect(prompt).toContain("`**Q<n> reopened.**` gives it back to you");
  }
  expect(lead).toContain("Check done items in batches, first those others wait on");
  expect(lead).toContain("Only your accept frees the items after them.");
  expect(lead).toContain(
    "Start with two or three members; add one only for a part that runs in parallel",
  );
  expect(lead).toContain("Name each item's files when you know them.");
  expect(member).toContain("Take the ready items of your role from the queue @lead posts");
  expect(member).toContain("post `**Q<n> done.**` as the room says");
  expect(member).toContain("quiet for 20 minutes: the app reminds you, then tells @lead");
  expect(lead).not.toContain("the app reminds you");
  // Each rule of the room is its own bullet.
  expect(member).toContain("gives it back to you.\n- Never start agents yourself");
});

const QUEUE = "@all **The queue.**\nQ1 @writer Draft the guide.\nQ2 @reviewer Review it after Q1";

test("a post that makes a queue item ready wakes its role and tells it which", async () => {
  const { crews, coordination } = setup();
  const { id } = await launch(crews, input(three));
  // The queue names @all; Q1 is ready at once, Q2 waits on Q1.
  await crews.post(id, "t1", { requestId: "q", text: QUEUE });
  await crews.post(id, "t2", { requestId: "c", text: "@lead **Taking Q1.**\nFiles: a\nCheck: b" });
  // The writer's own done frees nothing yet: only the lead is named.
  const done = await crews.post(id, "t2", { requestId: "d", text: "@lead **Q1 done.**" });
  expect(done.recipients).toEqual(["t1"]);
  // The lead's accept names the writer, and wakes the reviewer too, whose Q2 is now ready.
  const ok = await crews.post(id, "t1", { requestId: "a", text: "@writer **Q1 accepted.**" });
  expect(ok.recipients).toEqual(["t2", "t3"]);
  expect(ok.fyi).toEqual([]);
  const copy = (to: string) =>
    coordination.getMessage(ok.messageIds[ok.recipients.indexOf(to)] as string);
  expect(crews.roomPrefix(copy("t3"))?.audience).toBe(
    "Ready for you: Q2. With no item in progress, take the first as the room says (`**Taking Q2.**`).",
  );
  expect(crews.roomPrefix(copy("t2"))?.audience).toBe("To you: answer it.");
  // Another post of the lead's wakes nobody for an item that was ready already.
  const again = await crews.post(id, "t1", { requestId: "n", text: "@writer **Thanks.**" });
  expect(again.recipients).toEqual(["t2"]);
});

test("a claim gone quiet reminds its member once, then tells the lead once", async () => {
  const { crews, h, coordination } = setup();
  const { id } = await launch(crews, input(three));
  await crews.post(id, "t1", { requestId: "q", text: QUEUE });
  const claim = await crews.post(id, "t2", { requestId: "c", text: "@lead **Taking Q1.**" });
  const at = Date.parse(claim.createdAt);
  const writer = h.terminals.get("t2") as unknown as Record<string, unknown>;
  const quiet = (since: number) =>
    Object.assign(writer, { activity: "idle", lastOutputAt: new Date(since).toISOString() });
  const later = (min: number) => at + min * 60_000;
  // Busy, or idle but not for long enough: nothing.
  Object.assign(writer, { activity: "busy", lastOutputAt: claim.createdAt });
  expect(await crews.nudgeStale(later(30))).toBe(0);
  // Quiet since before the claim: the claim starts the count.
  quiet(at - 60 * 60_000);
  expect(await crews.nudgeStale(later(19))).toBe(0);
  // A terminal that cannot tell its activity (agy) is never nudged.
  Object.assign(writer, { activity: null });
  expect(await crews.nudgeStale(later(20))).toBe(0);
  quiet(at - 60 * 60_000);
  // A closed member's terminal reads idle too: the room already says it left.
  Object.assign(writer, { state: "exited" });
  expect(await crews.nudgeStale(later(20))).toBe(0);
  // A hibernated one is: the reminder wakes it.
  Object.assign(writer, { state: "hibernated" });
  expect(await crews.nudgeStale(later(20))).toBe(1);
  expect(await crews.nudgeStale(later(21))).toBe(0);
  const last = async () => (await crews.view(id)).posts.filter((p) => p.kind === "system").at(-1);
  expect(await last()).toMatchObject({ recipients: ["t2"], addressed: ["writer"] });
  expect((await last())?.text).toStartWith("@writer **Q1 is still yours.** It has no");
  expect(await crews.nudgeStale(later(40))).toBe(1);
  expect(await last()).toMatchObject({ recipients: ["t1"], addressed: ["lead"] });
  expect((await last())?.text).toStartWith("@lead **Q1 has stalled.** @writer took it 40 min ago");
  expect(await crews.nudgeStale(later(90))).toBe(0);
  // Each went out as one message, and the reminders move no queue item.
  expect(coordination.messages().filter((m) => m.from === "user")).toHaveLength(2);
});

test("a done post that lands while the terminals are read stops the reminder; a failing crew stops no other", async () => {
  const { crews, h } = setup();
  const a = (await launch(crews, input(three))).id;
  const b = (await launch(crews, input(three))).id;
  let at = 0;
  for (const [id, lead, writer] of [
    [a, "t1", "t2"],
    [b, "t4", "t5"],
  ] as const) {
    await crews.post(id, lead, { requestId: "q", text: QUEUE });
    const claim = await crews.post(id, writer, { requestId: "c", text: "@lead **Taking Q1.**" });
    at = Math.max(at, Date.parse(claim.createdAt));
    Object.assign(h.terminals.get(writer) as object, {
      activity: "idle",
      lastOutputAt: claim.createdAt,
    });
  }
  const get = h.api.get;
  // Crew a's host fails; crew b's writer posts its done while its terminal is read.
  // The fake answers at once; the real one is awaited, as this one is.
  h.api.get = (async (id: string) => {
    if (id === "t1") throw new Error("host gone");
    if (id === "t5") await crews.post(b, "t5", { requestId: "d", text: "@lead **Q1 done.**" });
    return get(id);
  }) as unknown as typeof get;
  expect(await crews.nudgeStale(at + 30 * 60_000)).toBe(0);
  h.api.get = get;
  // Crew a's host answers again: its reminder goes out.
  expect(await crews.nudgeStale(at + 30 * 60_000)).toBe(1);
});

test("a post says which posts to its author had not reached it yet", async () => {
  const { crews, coordination, h } = setup();
  const { id } = await launch(crews, input(three));
  const ask = await crews.post(id, "t1", { requestId: "a", text: "@writer **Add §3.**" });
  const all = await crews.post(id, "user", { requestId: "b", text: "@all **Stop at six.**" });
  const other = await crews.post(id, "t1", { requestId: "c", text: "@reviewer **Check §2.**" });
  // Woken without being named (the user named nobody): not a post to answer.
  const chat = await crews.post(id, "user", { requestId: "g", text: "how is it going?" });
  expect(chat.recipients).toContain("t2");
  expect(other.recipients).not.toContain("t2");
  // Both copies to the writer still wait: its report crossed them. The route answers it whole.
  const res = await crewRoutes({ crews, terminals: h.api }).request(`/${id}/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-aos-agent-id": "t2" },
    body: JSON.stringify({ requestId: "d", text: "@lead **§3 was done.**" }),
  });
  expect(res.status).toBe(201);
  expect(((await res.json()) as { unread: string[] }).unread).toEqual([ask.id, all.id]);
  // Its retry warns of nothing again: the first answer did.
  const again = { requestId: "d", text: "@lead **§3 was done.**" };
  expect((await crews.post(id, "t2", again)).unread).toEqual([]);
  // Delivered, or the post it replies to, counts as read; the user is never warned.
  const copy = all.messageIds[all.recipients.indexOf("t2")] as string;
  coordination.updateMessage(copy, "delivered", null);
  const reply = await crews.post(id, "t2", {
    requestId: "e",
    text: "@lead **Done.**",
    replyTo: ask.id,
  });
  expect(reply.unread).toEqual([]);
  expect((await crews.post(id, "user", { requestId: "f", text: "@writer ok" })).unread).toEqual([]);
});

test("a member waiting on the user's answer, or with its item done, gets no reminder", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  await crews.post(id, "t1", { requestId: "q", text: QUEUE });
  const claim = await crews.post(id, "t2", { requestId: "c", text: "@lead **Taking Q1.**" });
  const at = Date.parse(claim.createdAt);
  Object.assign(h.terminals.get("t2") as object, {
    activity: "idle",
    lastOutputAt: claim.createdAt,
  });
  const later = (min: number) => at + min * 60_000;
  // Its own question to the user holds it, and so does the lead's open question card.
  const ask = await crews.post(id, "t2", { requestId: "u", text: "@user **Which tone?**" });
  expect(await crews.nudgeStale(later(60))).toBe(0);
  await crews.post(id, "user", { requestId: "r", text: "@writer formal", replyTo: ask.id });
  const question = { kind: "ask" as const, question: "Go?", options: ["yes", "no"] };
  const card = await crews.propose(id, "t1", { requestId: "k", proposal: question });
  expect(await crews.nudgeStale(later(60))).toBe(0);
  // Once answered, the quiet claim gets its reminder; once done, nothing more.
  await crews.decide(id, card.id, { state: "approved", answer: "yes" });
  expect(await crews.nudgeStale(later(60))).toBe(1);
  await crews.post(id, "t2", { requestId: "d", text: "@lead **Q1 done.**" });
  expect(await crews.nudgeStale(later(180))).toBe(0);
});

test("the lead's prompt with every field at its maximum fits a launch", () => {
  // Three bytes a character, and an install path longer than most.
  const long = (n: number) => "€".repeat(Math.floor(n / 3));
  const member = { role: "m".repeat(24), harness: "claude" as const, mission: long(4096) };
  const prompt = leadPrompt(
    `/Users/${"s".repeat(85)}/bin/aos`,
    {
      name: "n".repeat(40),
      purpose: long(1024),
      location: "l".repeat(200),
      budget: { usd: 99_999.99, minutes: 30 * 24 * 60 },
    },
    member,
    Array.from({ length: MAX_AGENTS - 1 }, () => member),
    Array.from({ length: 20 }, () => "€".repeat(120)),
  );
  expect(prompt).toContain("and 12 more");
  expect(new TextEncoder().encode(prompt).length).toBeLessThan(16 * 1024);
});

test("an agent cannot decide or stop for the user; only one of no crew launches", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  const app = new Hono()
    .route("/api/crews", crewRoutes({ crews, terminals: h.api }))
    .onError(errorHandler(SERVER_ERRORS));
  const as = (path: string, body: unknown, agent?: string) =>
    app.request(`/api/crews${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(agent && { "x-aos-agent-id": agent }) },
      body: JSON.stringify(body),
    });
  const card = await crews.propose(id, "t1", {
    requestId: "c",
    proposal: { kind: "task", to: "writer", text: "x", why: "y" },
  });
  const refused = await as(`/${id}/proposals/${card.id}`, { state: "approved" }, "t1");
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({ error: "user_approval_required" });
  expect((await as(`/${id}/stop`, {}, "t1")).status).toBe(403);
  const own = await as("", input(three), "t1");
  expect(own.status).toBe(403);
  expect(await own.json()).toMatchObject({ detail: expect.stringContaining("aos crew propose") });
  // An agent of no crew launches one, as the user would (`aos crew launch`).
  const outside = h.start({ harness: "claude", location: "scratch" });
  const other = input([{ role: "lead", harness: "claude" }]);
  // One a crew's agent started is still the crew's.
  const child = h.start({ harness: "claude", location: "scratch", parent: "t1" });
  expect((await as("", input([{ role: "lead", harness: "claude" }]), child.id)).status).toBe(403);
  const launched = await as("", other, outside.id);
  expect(launched.status).toBe(201);
  expect(await launched.json()).toMatchObject({ id: other.requestId });
  // An agent of the crew posts through the route.
  expect((await as(`/${id}/posts`, { requestId: "r", text: "@lead hello" }, "t2")).status).toBe(
    201,
  );
  const self = await app.request("/api/crews/self", { headers: { "x-aos-agent-id": "t2" } });
  expect(await self.json()).toEqual({ crew: id, role: "writer", lead: "lead" });
});

test("the room's posts keep their images for as long as the crew is kept", async () => {
  const { db, crews } = setup();
  const { id } = await launch(crews, input(three));
  const text = "@writer see ![image](/api/images/note:5f0c2a9e-7d41-4b8e-9a3c-1e6f8b2d4c70.png)";
  await crews.post(id, "user", { requestId: "img", text });
  expect(crews.postTexts()).toContain(text);
  new CrewStore(db).remove([id]);
  expect(crews.postTexts()).not.toContain(text);
});

test("a room's copies outlive the 7-day message prune; pruneRoom drops them", async () => {
  const { crews, coordination, db } = setup();
  const { id } = await launch(crews, input(three));
  await crews.post(id, "user", { requestId: "old", text: "@lead @writer hi" });
  db.run(
    "UPDATE coordination_records SET body=json_set(body,'$.status','delivered','$.createdAt','2000-01-01T00:00:00.000Z')",
  );
  coordination.message("user", { requestId: "fresh", to: "t1", text: "1:1" });
  expect(coordination.messages().filter((m) => m.room)).toHaveLength(2);
  coordination.pruneRoom([id]);
  expect(coordination.messages().filter((m) => m.room)).toHaveLength(0);
});

test("Stop removes a hibernated or lost member as it is, without waking it", async () => {
  const { crews, h } = setup();
  const { id } = await crews.launch(input(three));
  await crews.settled(id);
  const asleep = [...h.terminals.values()].at(-1) as Fake;
  asleep.state = "hibernated";
  const lost = [...h.terminals.values()].at(-2) as Fake;
  lost.state = "lost";
  await crews.stop(id);
  expect(h.terminals.get(lost.id)).toBeUndefined();
  // Gone, never woken: a later message finds no terminal to wake.
  expect(h.terminals.get(asleep.id)).toBeUndefined();
  expect(h.resumed).toEqual([]);
  expect([...h.terminals.values()].filter((t) => t.state === "running")).toEqual([]);
  expect((await crews.view(id)).status).toBe("stopped");
});

test("Stop stops a member that woke between the look and the removal", async () => {
  const { crews, h } = setup();
  const { id } = await crews.launch(input(three));
  await crews.settled(id);
  const woke = [...h.terminals.values()].at(-1) as Fake;
  const get = h.api.get;
  // Seen asleep, running by the time it is removed: the host refuses the removal.
  h.api.get = (terminal: string) =>
    terminal === woke.id ? ({ ...woke, state: "hibernated" } as never) : get(terminal);
  await crews.stop(id);
  h.api.get = get;
  expect(h.terminals.get(woke.id)?.state).toBe("exited");
  expect(h.resumed).toEqual([]);
});

test("the launch answers before the agents start; Stop meanwhile leaves no agent running", async () => {
  const { crews, h } = setup();
  const view = await crews.launch(input(three));
  expect(view.status).toBe("launching");
  await crews.stop(view.id);
  await crews.settled(view.id);
  expect([...h.terminals.values()].filter((t) => t.state === "running")).toEqual([]);
  expect((await crews.view(view.id)).status).toBe("stopped");
});

test("a launch the host never saw is failed; one it cannot be asked about may have started", async () => {
  const { crews, h } = setup();
  h.refuse((s) => (s.prompt?.includes("You are @writer") ? "unseen" : null));
  const unseen = await launch(crews, input(three));
  expect(unseen.members.map((m) => m.state)).toEqual(["launched", "failed", "launched"]);
  h.refuse((s) => (s.prompt?.includes("You are @writer") ? "unreachable" : null));
  const unknown = await launch(crews, input(three));
  expect(unknown.members[1]?.state).toBe("uncertain");
  // Retry cannot ask either, so it starts nothing; the user restarts it after checking.
  await retry(crews, unknown.id);
  expect(h.created).toHaveLength(6);
  h.refuse(() => null);
  await crews.restart(unknown.id, "writer");
  await crews.settled(unknown.id);
  expect((await crews.view(unknown.id)).members[1]?.state).toBe("launched");
  await expect(crews.restart(unknown.id, "writer")).rejects.toThrow(/not_uncertain/);
});

test("the lead proposes no task for itself; an unknown since is an error", async () => {
  const { crews } = setup();
  const { id } = await launch(crews, input(three));
  const proposal = { kind: "task", to: "lead", text: "x", why: "y" } as const;
  await expect(crews.propose(id, "t1", { requestId: "s", proposal })).rejects.toThrow(/lead_task/);
  await expect(crews.view(id, "nope")).rejects.toThrow(/post_not_found/);
});

test("with every block taken, the crew's Deck goes without one", async () => {
  const { crews, workspace } = setup();
  for (let i = 0; i < MAX_BLOCKS; i++)
    workspace.apply({
      requestId: crypto.randomUUID(),
      action: {
        kind: "intent",
        intent: { kind: "block-create", block: `b${i}`, name: `B${i}`, color: "blue" },
      },
    });
  const view = await launch(crews, input(three));
  const deck = workspace.read().decks.find((d) => d.id === view.id);
  expect(deck?.ids[0]).toBe(roomTile(view.id));
  expect(deck?.block).toBeUndefined();
});

test("the routes answer 404 for an unknown crew and 409 on a stopped one", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  await crews.stop(id);
  const app = new Hono()
    .route("/api/crews", crewRoutes({ crews, terminals: h.api }))
    .onError(errorHandler(SERVER_ERRORS));
  const missing = await app.request("/api/crews/nope");
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({ error: "crew_not_found" });
  const stopped = await app.request(`/api/crews/${id}/posts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId: "late", text: "hi" }),
  });
  expect(stopped.status).toBe(409);
  expect(await stopped.json()).toMatchObject({ error: "crew_stopped" });
});

test("a launch the last server left half done carries on at start, without starting twice", async () => {
  const { crews, h, db, coordination, workspace } = setup();
  h.refuse((s) => (s.prompt?.includes("You are @writer") ? "unseen" : null));
  const view = await launch(crews, input(three));
  // As if the server stopped before the writer and the reviewer were tried.
  const store = new CrewStore(db);
  store.update(view.id, (c) => ({
    ...c,
    slots: c.slots.map((s, i) => (i === 0 ? s : { ...s, state: "pending", terminalId: null })),
  }));
  h.refuse(() => null);
  const next = new Crews({
    store,
    coordination,
    messenger: { deliver: async () => {} },
    terminals: h.api,
    workspace,
    images: { notePaths: fakePaths },
    aos: "/app/bin/aos",
  });
  const writer = store.get(view.id).slots[1];
  next.resume();
  await next.settled(view.id);
  const after = await next.view(view.id);
  expect(after.members.map((m) => m.state)).toEqual(["launched", "launched", "launched"]);
  // The pending slot went under its stored request id, which the host never runs twice.
  expect(h.created.at(-2)?.requestId).toBe(writer?.launchRequestId);
  expect(h.created.filter((s) => s.prompt?.includes("You are @lead"))).toHaveLength(1);
});

test("an approval made again for a member whose slot exists changes nothing", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input([{ role: "lead", harness: "claude" }]));
  h.refuse((s) => (s.prompt?.includes("You are @tester") ? "rejected" : null));
  const card = await crews.propose(id, "t1", {
    requestId: "m",
    proposal: { kind: "member", role: "tester", mission: "Run it", why: "untested" },
  });
  const first = await crews.decide(id, card.id, { state: "approved" });
  expect(first.decision?.error).toBeTruthy();
  h.refuse(() => null);
  const again = await crews.decide(id, card.id, { state: "approved" });
  expect(again.decision).toEqual(first.decision);
  expect(h.created).toHaveLength(2);
});

test("an exited lead gets no member and no task", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  const card = await crews.propose(id, "t1", {
    requestId: "t",
    proposal: { kind: "task", to: "writer", text: "x", why: "y" },
  });
  const member = await crews.propose(id, "t1", {
    requestId: "m",
    proposal: { kind: "member", role: "tester", mission: "Run it", why: "untested" },
  });
  h.api.stop("t1");
  const decided = await crews.decide(id, card.id, { state: "approved" });
  expect(decided.decision?.error).toBe("the lead is not running");
  const refused = await crews.decide(id, member.id, { state: "approved" });
  expect(refused.decision?.error).toBe("the lead is not running");
  expect(h.created).toHaveLength(3);
});

test("a host that cannot say whether the lead runs leaves the card to approve again", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  const card = await crews.propose(id, "t1", {
    requestId: "t",
    proposal: { kind: "task", to: "writer", text: "x", why: "y" },
  });
  const get = h.api.get;
  h.api.get = () => {
    throw new Error("host gone");
  };
  const first = await crews.decide(id, card.id, { state: "approved" });
  expect(first.decision?.error).toBe("the lead is not running");
  h.api.get = get;
  const again = await crews.decide(id, card.id, { state: "approved" });
  expect(again.decision).toMatchObject({ state: "approved", error: null });
});

test("a crew stored before sessions reads, and each member keeps every session it ran", async () => {
  const { crews, db } = setup();
  const { id } = await launch(crews, input(three));
  const row = db.query<{ body: string }, [string]>("SELECT body FROM crews WHERE id=?").get(id);
  const old = JSON.parse(row?.body ?? "{}");
  for (const s of old.slots) delete s.sessions;
  db.run("UPDATE crews SET body=? WHERE id=?", [JSON.stringify(old), id]);
  expect((await crews.view(id)).members.map((m) => m.sessions)).toEqual([[], [], []]);
  for (const s of ["s-1", "s-1", "s-2"]) crews.recordSession("t2", s);
  crews.recordSession("t9", "not-a-member");
  expect((await crews.view(id)).members.map((m) => m.sessions)).toEqual([[], ["s-1", "s-2"], []]);
});

test("a question is answered or ignored, never rejected, and the lead hears either", async () => {
  const { crews } = setup();
  const { id } = await launch(crews, input(three));
  const ask = {
    kind: "ask" as const,
    question: "Which database?",
    options: ["sqlite", "postgres"],
  };
  const card = await crews.propose(id, "t1", { requestId: "q", proposal: ask });
  expect((await crews.view(id)).waiting).toBe(1);
  await expect(crews.decide(id, card.id, { state: "rejected" })).rejects.toMatchObject({
    status: 400,
  });
  await expect(crews.decide(id, card.id, { state: "approved" })).rejects.toMatchObject({
    status: 400,
  });
  const done = await crews.decide(id, card.id, { state: "approved", answer: "postgres" });
  expect(done.decision).toMatchObject({ state: "approved", answer: "postgres", error: null });
  const view = await crews.view(id);
  expect(view.waiting).toBe(0);
  expect(view.posts.at(-1)).toMatchObject({
    kind: "system",
    recipients: ["t1"],
    text: "The user answered «Which database?»: postgres.",
  });
  const again = await crews.propose(id, "t1", { requestId: "q2", proposal: ask });
  await crews.decide(id, again.id, { state: "ignored" });
  expect((await crews.view(id)).posts.at(-1)?.text).toContain("decide yourself or leave the work");
});

test("an answer the lead cannot hear stays on the card to give again", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  const ask = { kind: "ask" as const, question: "Go?", options: ["yes", "no"] };
  const card = await crews.propose(id, "t1", { requestId: "q", proposal: ask });
  (h.terminals.get("t1") as Fake).state = "exited";
  const first = await crews.decide(id, card.id, { state: "approved", answer: "yes" });
  expect(first.decision).toMatchObject({ answer: "yes", error: "the lead is not running" });
  (h.terminals.get("t1") as Fake).state = "running";
  const second = await crews.decide(id, card.id, { state: "approved", answer: "no" });
  expect(second.decision).toMatchObject({ answer: "no", error: null });
});

test("proposing a waiting member again replaces its card; an approval that did not start stays", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input([{ role: "lead", harness: "claude" }]));
  const member = (mission: string) => ({ kind: "member", role: "ia", mission, why: "w" }) as const;
  const a = await crews.propose(id, "t1", { requestId: "a", proposal: member("one") });
  const b = await crews.propose(id, "t1", { requestId: "b", proposal: member("two") });
  const posts = () => crews.view(id).then((v) => new Map(v.posts.map((p) => [p.id, p])));
  expect((await posts()).get(a.id)).toMatchObject({
    replacedBy: b.id,
    decision: { state: "ignored" },
  });
  expect((await crews.view(id)).waiting).toBe(1);
  await expect(crews.decide(id, a.id, { state: "approved" })).rejects.toMatchObject({
    status: 409,
  });
  // b approved while the lead is down: it did not start, and a new proposal leaves it be.
  (h.terminals.get("t1") as Fake).state = "exited";
  await crews.decide(id, b.id, { state: "approved" });
  const c = await crews.propose(id, "t1", { requestId: "c", proposal: member("three") });
  expect((await posts()).get(b.id)?.replacedBy).toBeUndefined();
  expect((await posts()).get(c.id)?.replacedBy).toBeUndefined();
});

test("the user's post reaches everyone when it names nobody, else only whom it names", async () => {
  const { crews } = setup();
  const { id } = await launch(crews, input(three));
  const post = (requestId: string, text: string) => crews.post(id, "user", { requestId, text });
  expect((await post("a", "how is it going?")).recipients).toEqual(["t1", "t2", "t3"]);
  expect((await post("b", "@reviewer and @writer, swap")).recipients).toEqual(["t2", "t3"]);
  expect((await post("c", "@all stop for a moment")).recipients).toEqual(["t1", "t2", "t3"]);
  // A role nobody holds yet wakes nobody, and the user is not reached by its own post.
  const ghost = await post("d", "@ghost start, cc @user");
  expect(ghost).toMatchObject({ recipients: [], reached: [], unmatched: ["ghost"] });
});

test("a post returns the roles it names that no member has", async () => {
  const { crews } = setup();
  const { id } = await launch(crews, input(three));
  const p = await crews.post(id, "t2", { requestId: "p", text: "@ghost @user @all @writer look" });
  expect(p.unmatched).toEqual(["ghost"]);
  expect(p.reached).toEqual(["lead", "reviewer", "user"]);
  expect((await crews.post(id, "t2", { requestId: "q", text: "@lead hi" })).unmatched).toEqual([]);
});

test("a post longer than a message reaches each agent cut, with where to read it whole", async () => {
  const { crews, coordination } = setup();
  const { id } = await launch(crews, input(three));
  const text = `@writer **The log.**\n${"é".repeat(25 * 1024)}`;
  const p = await crews.post(id, "user", { requestId: "long", text });
  expect((await crews.view(id)).posts.find((q) => q.id === p.id)?.text).toBe(text);
  const copy = coordination.messages().find((m) => m.room?.post === p.id);
  expect(new TextEncoder().encode(copy?.text).length).toBeLessThanOrEqual(12 * 1024);
  expect(copy?.text).toStartWith("@writer **The log.**");
  expect(copy?.text).toEndWith("room read`.");
});

test("what waits on the user: cards, and @user posts until the user answers them", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  const waits = async () => (await crews.summaries()).find((c) => c.id === id)?.waiting;
  await crews.post(id, "t2", { requestId: "u1", text: "@user which file?" });
  expect(await waits()).toBe(1);
  await Bun.sleep(2);
  await crews.post(id, "user", { requestId: "r1", text: "@writer the README" });
  expect(await waits()).toBe(0);
  await Bun.sleep(2);
  const u2 = await crews.post(id, "t2", { requestId: "u2", text: "@user and now?" });
  const card = await crews.propose(id, "t1", {
    requestId: "c",
    proposal: { kind: "task", to: "writer", text: "x", why: "y" },
  });
  expect(await waits()).toBe(2);
  // The alert tells the card from the question.
  expect((await crews.summaries()).find((c) => c.id === id)).toMatchObject({ mentions: 1 });
  // The room read from a later post still counts what waits before it.
  expect((await crews.view(id, card.id)).waiting).toBe(2);
  await Bun.sleep(2);
  await crews.decide(id, card.id, { state: "ignored" });
  // A decision answers the card, not the question.
  expect(await waits()).toBe(1);
  await crews.post(id, "user", { requestId: "r2", text: "nothing yet", replyTo: u2.id });
  expect(await waits()).toBe(0);
  // A crew whose terminals all ended waits on nobody, even with a card open.
  await Bun.sleep(2);
  await crews.post(id, "t2", { requestId: "u3", text: "@user still there?" });
  for (const t of ["t1", "t2", "t3"]) (h.terminals.get(t) as Fake).state = "exited";
  expect(await crews.summaries()).toEqual([]);
  for (const t of ["t1", "t2", "t3"]) (h.terminals.get(t) as Fake).state = "running";
  expect(await waits()).toBe(1);
  await crews.stop(id);
  expect(await crews.summaries()).toEqual([]);
});

test("the lead is told which other agents run in its checkout", async () => {
  const { crews, h } = setup();
  const other = { id: "x1", harness: "claude", state: "running", endedAt: null, agent: null };
  h.terminals.set("x1", { ...other, location: "scratch", name: "fix login" } as Fake);
  h.terminals.set("x2", { ...other, id: "x2", location: "elsewhere", name: "far" } as Fake);
  const view = await launch(crews, input(three));
  const lead = view.members[0]?.prompt ?? "";
  expect(lead).toContain("Other sessions edit this checkout and do not reserve files: fix login.");
  expect(lead).not.toContain("far");
  expect(view.members[1]?.prompt).not.toContain("Other sessions");
});

test("once the user names roles, only they answer the user until one has", async () => {
  const { crews } = setup();
  const { id } = await launch(crews, input(three));
  const asked = await crews.post(id, "user", { requestId: "u", text: "@writer which file?" });
  const as = (from: string, requestId: string, text: string, replyTo?: string) =>
    crews.post(id, from, { requestId, text, ...(replyTo && { replyTo }) });
  await expect(as("t3", "a", "@user the README")).rejects.toThrow(
    /not_addressed.*asked @writer only; write to @lead/,
  );
  await expect(as("t3", "b", "@lead the README", asked.id)).rejects.toThrow(/not_addressed/);
  await expect(as("t1", "c", "@user wait")).rejects.toThrow(/crew propose --ask/);
  // Between agents the rule does not apply; an unknown reply target is refused.
  expect((await as("t3", "d", "@writer try the README")).recipients).toEqual(["t2"]);
  // The named role posting to a peer is no answer to the user.
  await as("t2", "d2", "@reviewer which one is current?");
  await expect(as("t3", "d3", "@user the README")).rejects.toThrow(/not_addressed/);
  await expect(as("t3", "e", "@writer x", "nope")).rejects.toThrow(/no post nope/);
  await as("t2", "f", "@user the README");
  // The named role answered: the others may add to it now.
  // (The lead wakes too: it holds four posts it read nothing of, D10.)
  expect((await as("t3", "g", "@user and the guide")).reached).toEqual(["lead", "user"]);
});

test("a woken agent reads the posts it got without a turn, from its last wake on", async () => {
  const { crews, coordination } = setup();
  const { id } = await launch(crews, input(three));
  const pre = await crews.post(id, "t3", { requestId: "pre", text: "@writer **Start.**" });
  await crews.post(id, "user", { requestId: "u0", text: "@lead plan it" });
  const a = await crews.post(id, "t2", { requestId: "a", text: "@reviewer **Check §2.**" });
  const b = await crews.post(id, "t3", {
    requestId: "b",
    text: `@writer **Fine.**\n${"x".repeat(9)}`,
  });
  expect([a.fyi, b.fyi]).toEqual([["t1"], ["t1"]]);
  const ask = await crews.post(id, "user", { requestId: "u1", text: "@lead status?" });
  const prefix = () => crews.roomPrefix(coordination.getMessage(ask.messageIds[0] as string));
  expect(prefix()).toEqual({
    audience: "To you: answer it.",
    digest: [
      `- ${a.id} @writer: @reviewer **Check §2.**`,
      `- ${b.id} @reviewer: @writer **Fine.**`,
    ],
  });
  // A wake whose copy failed did not reach the lead: its window starts earlier.
  const first = coordination.messages().find((m) => m.room?.post !== ask.id && m.to === "t1");
  coordination.updateMessage(first?.id as string, "failed", "gone");
  expect(prefix()?.digest).toEqual([
    `- ${pre.id} @reviewer: @writer **Start.**`,
    ...(prefix()?.digest.slice(1) ?? []),
  ]);
  expect(prefix()?.digest).toHaveLength(3);
  const next = await crews.post(id, "user", { requestId: "u2", text: "@lead and?" });
  expect(crews.roomPrefix(coordination.getMessage(next.messageIds[0] as string))?.digest).toEqual(
    [],
  );
  // To someone else: read it, do not answer.
  const all = await crews.post(id, "user", { requestId: "u3", text: "how is it going?" });
  const toWriter = coordination.getMessage(all.messageIds[1] as string);
  expect(crews.roomPrefix(toWriter)?.audience).toStartWith("To everyone: answer only if");
});

test("an approval runs what the user edited, and the card keeps it", async () => {
  const { crews, coordination } = setup();
  const { id } = await launch(crews, input(three));
  const task = await crews.propose(id, "t1", {
    requestId: "t",
    proposal: { kind: "task", to: "writer", text: "Rewrite all", why: "old" },
  });
  await expect(
    crews.decide(id, task.id, { state: "approved", mission: "no" }),
  ).rejects.toMatchObject({ status: 400 });
  const done = await crews.decide(id, task.id, { state: "approved", text: "Rewrite §2 only" });
  expect(done.decision).toMatchObject({ text: "Rewrite §2 only", error: null });
  const handed = (await crews.view(id)).posts.find((p) => p.text === "@writer Rewrite §2 only");
  expect(handed).toMatchObject({ fromRole: "lead", recipients: ["t2"] });
  expect(coordination.messages().some((m) => m.text.endsWith("edited to: Rewrite §2 only."))).toBe(
    true,
  );
  const member = await crews.propose(id, "t1", {
    requestId: "m",
    proposal: { kind: "member", role: "tester", mission: "Test all", why: "w" },
  });
  await crews.decide(id, member.id, { state: "approved", mission: "Test the install only" });
  await crews.settled(id);
  const tester = (await crews.view(id)).members.find((m) => m.role === "tester");
  expect(tester?.mission).toBe("Test the install only");
  expect(tester?.prompt).toContain("Test the install only");
});

test("an edit survives an approval made again; a blank edit runs the lead's words", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  const lead = h.terminals.get("t1") as Fake;
  const card = await crews.propose(id, "t1", {
    requestId: "m",
    proposal: { kind: "member", role: "tester", mission: "Test all", why: "w" },
  });
  lead.state = "exited";
  const failed = await crews.decide(id, card.id, {
    state: "approved",
    mission: " Test the install ",
  });
  expect(failed.decision).toMatchObject({
    mission: "Test the install",
    error: "the lead is not running",
  });
  lead.state = "running";
  await crews.decide(id, card.id, { state: "approved" });
  await crews.settled(id);
  expect((await crews.view(id)).members.find((m) => m.role === "tester")?.mission).toBe(
    "Test the install",
  );
  const task = await crews.propose(id, "t1", {
    requestId: "t",
    proposal: { kind: "task", to: "writer", text: "Rewrite all", why: "old" },
  });
  const blank = await crews.decide(id, task.id, { state: "approved", text: "   " });
  expect(blank.decision?.text).toBeUndefined();
  expect((await crews.view(id)).posts.some((p) => p.text === "@writer Rewrite all")).toBe(true);
});

test("an edit undone before approving again runs the lead's words", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  const lead = h.terminals.get("t1") as Fake;
  const card = await crews.propose(id, "t1", {
    requestId: "m",
    proposal: { kind: "member", role: "tester", mission: "Test all", why: "w" },
  });
  lead.state = "exited";
  await crews.decide(id, card.id, { state: "approved", mission: "Test the install" });
  lead.state = "running";
  const again = await crews.decide(id, card.id, { state: "approved", mission: "Test all" });
  expect(again.decision?.mission).toBeUndefined();
  await crews.settled(id);
  expect((await crews.view(id)).members.find((m) => m.role === "tester")?.mission).toBe("Test all");
});

test("a lost lead still gets its answers; a member that starts on retry clears its card", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  (h.terminals.get("t1") as Fake).state = "lost";
  const ask = { kind: "ask" as const, question: "Go?", options: ["yes", "no"], recommend: 0 };
  const q = await crews.propose(id, "t1", { requestId: "q", proposal: ask });
  expect((await crews.decide(id, q.id, { state: "approved", answer: "yes" })).decision?.error).toBe(
    null,
  );
  // A member needs a live lead: the card keeps why, until a retry starts it.
  const card = await crews.propose(id, "t1", {
    requestId: "m",
    proposal: { kind: "member", role: "tester", mission: "Test", why: "w" },
  });
  const refused = await crews.decide(id, card.id, { state: "approved" });
  expect(refused.decision?.error).toBe("the lead is not running");
  (h.terminals.get("t1") as Fake).state = "running";
  await crews.decide(id, card.id, { state: "approved" });
  await crews.settled(id);
  const fixed = (await crews.view(id)).posts.find((p) => p.id === card.id);
  expect(fixed?.decision).toMatchObject({ state: "approved", error: null });
});

test("at start, an approved member that never got its slot can be approved again", async () => {
  const { crews, db } = setup();
  const { id } = await launch(crews, input(three));
  const card = await crews.propose(id, "t1", {
    requestId: "m",
    proposal: { kind: "member", role: "tester", mission: "Test", why: "w" },
  });
  // The last server stopped between writing the decision and adding the slot.
  new CrewStore(db).updatePost(id, card.id, (c) => ({
    ...c,
    decision: { state: "approved", at: new Date().toISOString(), error: null },
  }));
  crews.resume();
  const stored = (await crews.view(id)).posts.find((p) => p.id === card.id);
  expect(stored?.decision?.error).toBe("the server stopped before it started");
  expect((await crews.view(id)).waiting).toBe(1);
});

test("a post to @user that wakes the lead with its pile is not the lead's to answer", async () => {
  const { crews, coordination } = setup();
  const { id } = await launch(crews, input(three));
  for (const n of [1, 2, 3, 4])
    await crews.post(id, "t2", { requestId: `w${n}`, text: `@reviewer ${n}` });
  const done = await crews.post(id, "t3", { requestId: "d", text: "@user **Done.**" });
  expect(done.recipients).toEqual(["t1"]);
  const prefix = crews.roomPrefix(coordination.getMessage(done.messageIds[0] as string));
  expect(prefix?.audience).toBe("To @user: for your information; do not answer it.");
  expect(prefix?.digest).toHaveLength(4);
});

test("a digest shows the newest eight posts, each first line cut at 160 characters", async () => {
  const { crews, coordination } = setup();
  const { id } = await launch(crews, input(three));
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8])
    await crews.post(id, "t2", { requestId: `n${n}`, text: `@lead ${n}` });
  const long = `@lead ${"y".repeat(200)}`;
  await crews.post(id, "t2", { requestId: "long", text: `${long}\nmore` });
  const ask = await crews.post(id, "user", { requestId: "q", text: "@reviewer anything?" });
  const digest = crews.roomPrefix(coordination.getMessage(ask.messageIds[0] as string))?.digest;
  expect(digest).toHaveLength(9);
  expect(digest?.[0]).toBe("- +1 earlier: /app/bin/aos room read --agent t3");
  expect(digest?.[1]).toEndWith("@writer: @lead 2");
  expect(digest?.at(-1)).toEndWith(`@writer: ${long.slice(0, 159)}…`);
});

test("a digest line names a pasted image, never its URL", async () => {
  const { crews, coordination } = setup();
  const { id } = await launch(crews, input(three));
  await crews.post(id, "t2", {
    requestId: "img",
    text: "@lead ![Pasted image](/api/images/note:a.png) the header",
  });
  const ask = await crews.post(id, "user", { requestId: "q", text: "@reviewer anything?" });
  const digest = crews.roomPrefix(coordination.getMessage(ask.messageIds[0] as string))?.digest;
  expect(digest?.at(-1)).toEndWith("@writer: @lead [image] the header");
});

test("a task approved while the lead is lost goes out from the lead", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  const card = await crews.propose(id, "t1", {
    requestId: "t",
    proposal: { kind: "task", to: "writer", text: "Fix", why: "w" },
  });
  (h.terminals.get("t1") as Fake).state = "lost";
  expect((await crews.decide(id, card.id, { state: "approved" })).decision?.error).toBe(null);
  const handed = (await crews.view(id)).posts.find((p) => p.text === "@writer Fix");
  expect(handed).toMatchObject({ from: "t1", recipients: ["t2"] });
});

test("a crew from before contract 2 needs no addressee and wakes its lead", async () => {
  const { crews, db } = setup();
  const { id } = await launch(crews, input(three));
  new CrewStore(db).update(id, ({ contract: _, ...c }) => c);
  const p = await crews.post(id, "t2", { requestId: "p", text: "done" });
  expect(p).toMatchObject({ recipients: ["t1"], fyi: [] });
  // Its agents named @user in passing: only a first mention asks the user.
  await crews.post(id, "t1", { requestId: "q", text: "@writer @user approved it" });
  expect((await crews.summaries()).find((c) => c.id === id)).toMatchObject({ waiting: 0 });
  await crews.post(id, "t2", { requestId: "r", text: "@user which file?" });
  expect((await crews.summaries()).find((c) => c.id === id)).toMatchObject({ waiting: 1 });
});

test("a retry gets the stored post back even when the room's rules would now refuse it", async () => {
  const { crews } = setup();
  const { id } = await launch(crews, input(three));
  const first = await crews.post(id, "t3", { requestId: "h", text: "@user hello" });
  await crews.post(id, "user", { requestId: "u", text: "@writer go" });
  await expect(crews.post(id, "t3", { requestId: "h2", text: "@user hello" })).rejects.toThrow(
    /not_addressed/,
  );
  expect((await crews.post(id, "t3", { requestId: "h", text: "@user hello" })).id).toBe(first.id);
});

test("a pasted image reaches the agents as its file; the post keeps its URL", async () => {
  const { crews, coordination } = setup();
  const { id } = await launch(crews, input(three));
  const url = "/api/images/note:0b9c6a51-2f9e-4d0b-9a57-3c1e2b8d4f10.png";
  const post = await crews.post(id, "user", {
    requestId: "img",
    text: `@writer this screen\n![Pasted image](${url})`,
  });
  expect(post.text).toContain(url);
  const copy = coordination.getMessage(post.messageIds[0] as string);
  expect(copy.text).toContain("/data/pastes/0b9c6a51-2f9e-4d0b-9a57-3c1e2b8d4f10.png");
  expect(copy.text).not.toContain(url);
  // The web reads the URL; `aos room read` asks for the file.
  expect((await crews.view(id)).posts.at(-1)?.text).toContain(url);
  expect((await crews.view(id, undefined, true)).posts.at(-1)?.text).toContain("/data/pastes/");
});

test("a post to @user waits until marked done; a copy to @user after another role does not", async () => {
  const { crews } = setup();
  const { id } = await launch(crews, input(three));
  const waits = async () => (await crews.view(id)).waiting;
  await crews.post(id, "t2", { requestId: "cc", text: "@lead @user the guide is drafted" });
  expect(await waits()).toBe(0);
  const q1 = await crews.post(id, "t2", { requestId: "q1", text: "@user which file?" });
  const q2 = await crews.post(id, "t3", { requestId: "q2", text: "@user which branch?" });
  const mine = await crews.post(id, "user", { requestId: "m", text: "@lead go on" });
  expect(await waits()).toBe(2);
  expect(crews.done(id, [q1.id, mine.id, "nope"])).toEqual({ done: 1 });
  expect(await waits()).toBe(1);
  // "Clear all" sends what waits again: a post already done counts once.
  expect(crews.done(id, [q1.id, q2.id])).toEqual({ done: 1 });
  expect(await waits()).toBe(0);
});

test("the user closes, starts again and removes a member; the lead stays and hears of it", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  const slot = async (role: string) => (await crews.view(id)).members.find((m) => m.role === role);
  await crews.stopMember(id, "writer");
  expect(h.terminals.get("t2")?.state).toBe("exited");
  // Ended: a new terminal with its mission, told to read the room first; the old one goes.
  await crews.relaunch(id, "writer");
  await crews.settled(id);
  await Bun.sleep(5);
  expect((await slot("writer"))?.terminalId).toBe("t4");
  expect(h.created.at(-1)?.prompt).toContain("Write the guide");
  expect(h.created.at(-1)?.prompt).toContain("/app/bin/aos room read");
  expect(h.created.at(-1)?.parent).toBe("t1");
  expect(h.terminals.has("t2")).toBe(false);
  // Started again twice, the note is there once.
  await crews.stopMember(id, "writer");
  await crews.relaunch(id, "writer");
  await crews.settled(id);
  expect(h.created.at(-1)?.prompt?.split("Read the room first").length).toBe(2);
  // Running: it restarts in its own terminal; lost: it comes back the same way.
  await crews.relaunch(id, "reviewer");
  expect(h.restarted).toEqual(["t3"]);
  (h.terminals.get("t3") as Fake).state = "lost";
  await crews.relaunch(id, "reviewer");
  expect(h.terminals.get("t3")?.state).toBe("running");
  // Hibernated: it wakes in its own terminal, and the crew still counts as running meanwhile.
  (h.terminals.get("t3") as Fake).state = "hibernated";
  expect((await crews.view(id)).status).toBe("running");
  await crews.relaunch(id, "reviewer", { tell: false });
  expect(h.terminals.get("t3")?.state).toBe("running");
  expect((await slot("reviewer"))?.terminalId).toBe("t3");
  // Removed: out of the crew, its terminal stopped and gone, its role free for a new card.
  await crews.removeMember(id, "reviewer");
  await Bun.sleep(5);
  expect(await slot("reviewer")).toBeUndefined();
  expect(h.terminals.has("t3")).toBe(false);
  await crews.propose(id, "t1", {
    requestId: "again",
    proposal: { kind: "member", role: "reviewer", mission: "Review", why: "needed" },
  });
  await expect(crews.removeMember(id, "lead")).rejects.toMatchObject({ code: "lead_stays" });
  await expect(crews.stopMember(id, "ghost")).rejects.toMatchObject({ code: "unknown_role" });
  const told = (await crews.view(id)).posts.filter((p) => p.kind === "system");
  expect(told.map((p) => p.text)).toEqual([
    "The user closed @writer.",
    "The user started @writer again.",
    "The user closed @writer.",
    "The user started @writer again.",
    "The user started @reviewer again.",
    "The user started @reviewer again.",
    "The user removed @reviewer from the crew.",
  ]);
  expect(told.every((p) => p.recipients.join() === "t1")).toBe(true);
});

test("the lead proposes removing or replacing a member, never itself; the user's OK runs it", async () => {
  const { crews, h } = setup();
  const { id } = await launch(crews, input(three));
  const propose = (requestId: string, proposal: ProposalInput["proposal"]) =>
    crews.propose(id, "t1", { requestId, proposal });
  await expect(propose("x", { kind: "remove", role: "lead", why: "w" })).rejects.toMatchObject({
    code: "lead_stays",
  });
  await expect(propose("y", { kind: "replace", role: "ghost", why: "w" })).rejects.toMatchObject({
    code: "unknown_role",
  });
  const swap = await propose("r", {
    kind: "replace",
    role: "writer",
    mission: "Write the guide in English",
    why: "stuck",
  });
  expect(swap.text).toContain("start @writer again");
  expect((await crews.view(id)).waiting).toBe(1);
  await crews.decide(id, swap.id, { state: "approved" });
  await crews.settled(id);
  await Bun.sleep(5);
  const writer = (await crews.view(id)).members.find((m) => m.role === "writer");
  expect(writer).toMatchObject({ terminalId: "t4", mission: "Write the guide in English" });
  expect(h.created.at(-1)?.prompt).toContain("Write the guide in English");
  expect(h.terminals.has("t2")).toBe(false);
  const out = await propose("o", { kind: "remove", role: "reviewer", why: "done" });
  await crews.decide(id, out.id, { state: "approved" });
  const view = await crews.view(id);
  expect(view.members.map((m) => m.role)).toEqual(["lead", "writer"]);
  expect(view.posts.at(-1)?.text).toBe("The user approved removing @reviewer.");
});

test("a member removed while another starts: each terminal lands in its own slot", async () => {
  const { crews, h } = setup();
  // The reviewer's start holds in its naming until released; the writer's too, in a second run.
  let release = () => {};
  const held = new Set(["reviewer"]);
  const rename = h.api.rename;
  h.api.rename = (id: string, name: string | null) => {
    if (!held.has(name ?? "")) return rename(id, name);
    return new Promise<boolean>((done) => {
      release = () => done(rename(id, name));
    }) as unknown as boolean;
  };
  const { id } = await crews.launch(input(three));
  await Bun.sleep(5);
  // @reviewer (third) is starting when @writer (second) leaves: its terminal is not written
  // into a slot by its old place.
  await crews.removeMember(id, "writer");
  release();
  await crews.settled(id);
  const view = await crews.view(id);
  expect(view.members.map((m) => [m.role, m.terminalId, m.state])).toEqual([
    ["lead", "t1", "launched"],
    ["reviewer", "t3", "launched"],
  ]);
  // A member removed while it starts: its terminal has no crew to join, so it goes.
  held.add("tester");
  const card = await crews.propose(id, "t1", {
    requestId: "m",
    proposal: { kind: "member", role: "tester", mission: "Test it", why: "w" },
  });
  const deciding = crews.decide(id, card.id, { state: "approved" });
  await Bun.sleep(5);
  await crews.removeMember(id, "tester");
  release();
  await deciding;
  await Bun.sleep(5);
  expect((await crews.view(id)).members.map((m) => m.role)).toEqual(["lead", "reviewer"]);
  expect(h.terminals.has("t4")).toBe(false);
});

test("an approved remove of a member the user already removed closes without an error", async () => {
  const { crews } = setup();
  const { id } = await launch(crews, input(three));
  const card = await crews.propose(id, "t1", {
    requestId: "r",
    proposal: { kind: "remove", role: "writer", why: "idle" },
  });
  await crews.removeMember(id, "writer");
  const decided = await crews.decide(id, card.id, { state: "approved" });
  expect(decided.decision).toMatchObject({ state: "approved", error: null });
  expect((await crews.view(id)).waiting).toBe(0);
});

// What each session spent, in dollars; a session missing from it has no price.
const spendOf =
  (costs: Map<string, number>): CrewDeps["spend"] =>
  (ids) => {
    const sessions = new Map(ids.map((id) => [id, costs.get(id) ?? null]));
    const known = [...sessions.values()].filter((c): c is number => c !== null);
    return { total: known.length ? known.reduce((a, b) => a + b, 0) : null, sessions };
  };
const budgetPosts = (view: { posts: { text: string }[] }) =>
  view.posts.filter((p) => /\*\*The crew has (used|spent)/.test(p.text));

test("a crew without a budget is as before: no line in its copies, no budget post", async () => {
  const costs = new Map([["s1", 50]]);
  const { crews, coordination, h } = setup({ spend: spendOf(costs) });
  const { id } = await launch(crews, input(three));
  crews.recordSession("t1", "s1");
  expect(h.created[0]?.prompt).not.toContain("Budget");
  const post = await crews.post(id, "user", { requestId: "p1", text: "@lead go" });
  const m = coordination.getMessage(post.messageIds[0] as string);
  expect(crews.roomPrefix(m)?.budget).toBeUndefined();
  expect(deliveryText(m, crews.roomPrefix(m))).not.toContain("budget");
  expect(await crews.checkBudgets(Date.now() + 999 * 60_000)).toBe(0);
});

test("a budget is a challenge: the prompts state it, each copy says what is left, the lead hears each step once", async () => {
  const costs = new Map<string, number>();
  const { crews, coordination, h } = setup({ spend: spendOf(costs) });
  const view = await launch(crews, input(three, { budget: { usd: 20, minutes: 120 } }));
  const id = view.id;
  expect(view.budget).toEqual({ usd: 20, minutes: 120 });
  expect(h.created[0]?.prompt).toContain(
    "Budget, a challenge for the whole crew: $20.00 and 120 min.",
  );
  expect(h.created[0]?.prompt).toContain("You are told at 80 % and 100 %.");
  expect(h.created[1]?.prompt).toContain("It never justifies skipping a check or a review.");
  crews.recordSession("t1", "s1");
  crews.recordSession("t2", "s2");
  costs.set("s1", 10).set("s2", 2.4);
  const start = Date.parse(view.createdAt);
  // Below every step: nothing to say.
  expect(await crews.checkBudgets(start + 30 * 60_000)).toBe(0);
  // Each copy starts with the crew's budget and its reader's own spend.
  const post = await crews.post(id, "user", { requestId: "p1", text: "@writer go" });
  const m = coordination.getMessage(post.messageIds[0] as string);
  const text = deliveryText(m, crews.roomPrefix(m));
  expect(text.split("\n")[1]).toStartWith(
    "Crew budget, a challenge for all of you: $12.40 of $20.00 (62 %), ",
  );
  expect(text.split("\n")[1]).toEndWith(" Yours so far: $2.40.");
  // 80 % of the dollars: one line to the lead, which wakes it; the same step never again.
  costs.set("s1", 14);
  expect(await crews.checkBudgets(start + 31 * 60_000)).toBe(1);
  expect(await crews.checkBudgets(start + 32 * 60_000)).toBe(0);
  let posts = budgetPosts(await crews.view(id));
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ kind: "system", recipients: ["t1"], addressed: ["lead"] });
  expect(posts[0]?.text).toStartWith(
    "@lead **The crew has used 80 % of its dollar budget.** $16.40 of $20.00 (82 %)",
  );
  // Over the dollars and the time: each says so once, and the crew goes on.
  costs.set("s1", 30);
  expect(await crews.checkBudgets(start + 125 * 60_000)).toBe(2);
  expect(await crews.checkBudgets(start + 130 * 60_000)).toBe(0);
  posts = budgetPosts(await crews.view(id));
  expect(posts.map((p) => p.text.split("**")[1])).toEqual([
    "The crew has used 80 % of its dollar budget.",
    "The crew has spent its dollar budget.",
    "The crew has spent its time budget.",
  ]);
  expect(posts[1]?.text).toContain("The app does not stop the crew");
  expect((await crews.view(id)).status).toBe("running");
  // A stopped crew is not checked.
  await crews.stop(id);
  costs.set("s1", 1000);
  expect(await crews.checkBudgets(start + 999 * 60_000)).toBe(0);
});

test("a budget whose models have no price counts its minutes and says the dollars are unknown", async () => {
  const { crews, coordination } = setup({ spend: spendOf(new Map()) });
  const view = await launch(crews, input(three, { budget: { usd: 5, minutes: 10 } }));
  crews.recordSession("t1", "s1");
  const start = Date.parse(view.createdAt);
  expect(await crews.checkBudgets(start + 8 * 60_000)).toBe(1);
  const [post] = budgetPosts(await crews.view(view.id));
  expect(post?.text).toStartWith(
    "@lead **The crew has used 80 % of its time budget.** $5.00 (spend unknown: no price for its models), 8 of 10 min (80 %).",
  );
  const sent = await crews.post(view.id, "user", { requestId: "p1", text: "@writer go" });
  const m = coordination.getMessage(sent.messageIds[0] as string);
  expect(crews.roomPrefix(m)?.budget).not.toContain("Yours so far");
});

test("a terminal's crew is the newest one it is a member of, and an unknown id has none", async () => {
  const { crews, db } = setup();
  const first = await launch(crews, input(three));
  const lead = first.members[0]?.terminalId as string;
  const store = new CrewStore(db);
  expect(store.byTerminal(lead)?.id).toBe(first.id);
  // A later crew that took the same terminal (as a resumed lead does) is the one it is in.
  const later = { ...store.get(first.id), id: "later-crew" };
  store.create({ again: true }, later);
  expect(store.byTerminal(lead)?.id).toBe("later-crew");
  expect(store.byTerminal("nobody")).toBeUndefined();
  expect(store.find("nope")).toBeUndefined();
});
