import { describe, expect, test } from "bun:test";
import { AskOpenBody } from "../../../shared/agent-asks.ts";
import type { Services } from "../../deps.ts";
import { askRoutes } from "./ask-routes.ts";
import { AgentAsks, atRest, decisionFor, onDialog, permitOf } from "./asks.ts";

const QUESTIONS = {
  questions: [
    {
      question: "Which fruit?",
      header: "Fruit",
      multiSelect: true,
      options: [{ label: "Apple" }, { label: "Plum" }],
    },
    { question: "Size?", options: [{ label: "S" }, { label: "L" }] },
  ],
};
const body = (over: Record<string, unknown> = {}) =>
  AskOpenBody.parse({ sessionId: "s1", tool: "AskUserQuestion", input: QUESTIONS, ...over });
const live = () => new AbortController().signal;
const idOf = (asks: AgentAsks) => {
  const ask = asks.of("t1");
  if (!ask) throw new Error("no ask on t1");
  return ask.id;
};

describe("AgentAsks", () => {
  test("an ask shows on its terminal and the page's answer ends it with Claude's decision", async () => {
    const asks = new AgentAsks();
    let changes = 0;
    asks.subscribe(() => changes++);
    const pending = asks.open("t1", body(), live());
    const ask = asks.of("t1");
    expect(ask).toMatchObject({
      kind: "question",
      questions: [{ header: "Fruit" }, { header: "" }],
    });
    if (ask?.kind !== "question") throw new Error("no question");
    const answers = { "Which fruit?": "Apple, Plum", "Size?": "L" };
    expect(asks.answer(ask.id, { answers })).toBe("ok");
    expect(await pending).toEqual({
      behavior: "allow",
      updatedInput: { ...QUESTIONS, answers },
    });
    expect(asks.of("t1")).toBeUndefined();
    expect(changes).toBe(2);
    // Answered already: the page is told.
    expect(asks.answer(ask.id, { answers })).toBe("gone");
  });

  test("an answer that leaves a question out, or is a plan's, is refused and the wait stays", () => {
    const asks = new AgentAsks();
    void asks.open("t1", body(), live());
    const id = idOf(asks);
    expect(asks.answer(id, { answers: { "Which fruit?": "Apple" } })).toBe("invalid");
    expect(asks.answer(id, { answers: { "Which fruit?": "Apple", Other: "x" } })).toBe("invalid");
    expect(asks.answer(id, { approve: "bypass" })).toBe("invalid");
    expect(asks.of("t1")).toBeDefined();
  });

  test("the hook going, the tool running, or a newer ask of the same agent ends a wait without a decision", async () => {
    const asks = new AgentAsks();
    const hook = new AbortController();
    const gone = asks.open("t1", body(), hook.signal);
    hook.abort();
    expect(await gone).toBeNull();

    const ran = asks.open("t1", body(), live());
    // Another agent's done leaves it.
    asks.done("t1", { sessionId: "s1", agentId: "sub", tool: "AskUserQuestion" });
    expect(asks.of("t1")).toBeDefined();
    asks.done("t1", { sessionId: "s1", agentId: "", tool: "AskUserQuestion" });
    expect(await ran).toBeNull();

    const old = asks.open("t1", body(), live());
    const sub = asks.open("t1", body({ agentId: "sub" }), live());
    const newer = asks.open("t1", body(), live());
    expect(await old).toBeNull();
    // A subagent's ask is its own.
    expect(asks.of("t1")).toBeDefined();
    asks.done("t1", { sessionId: "s1", agentId: "sub", tool: "AskUserQuestion" });
    expect(await sub).toBeNull();
    asks.done("t1", { sessionId: "s1", agentId: "", tool: "AskUserQuestion" });
    expect(await newer).toBeNull();
  });

  test("Claude leaving a dialog it was seen on ends the wait; not before it shows", async () => {
    let state: boolean | undefined = false;
    const asks = new AgentAsks(() => state);
    const pending = asks.open("t1", body(), live());
    // Not seen waiting yet: the dialog may still be on its way.
    asks.sync();
    expect(asks.of("t1")).toBeDefined();
    state = true;
    asks.sync();
    state = undefined;
    asks.sync();
    expect(asks.of("t1")).toBeDefined();
    state = false;
    asks.sync();
    expect(await pending).toBeNull();
  });

  test("a hook sending again after a restart gets nothing when its agent no longer waits", async () => {
    expect(await new AgentAsks(() => false).open("t1", body({ retry: true }), live())).toBeNull();
    const waiting = new AgentAsks(() => true);
    void waiting.open("t1", body({ retry: true }), live());
    expect(waiting.of("t1")).toBeDefined();
  });

  test("an input the tool does not take opens nothing", async () => {
    const asks = new AgentAsks();
    expect(await asks.open("t1", body({ input: { questions: [] } }), live())).toBeNull();
    expect(asks.of("t1")).toBeUndefined();
  });
});

describe("decisionFor", () => {
  const plan = { kind: "plan" as const, id: "p", key: "k", plan: "# Plan" };
  const input = { plan: "# Plan", planFilePath: "/x.md" };
  test("a plan approved keeps Claude's input and sets one of the dialog's own modes", () => {
    expect(decisionFor({ ask: plan, input }, { approve: "bypass" })).toEqual({
      behavior: "allow",
      updatedInput: input,
      updatedPermissions: [{ type: "setMode", mode: "bypassPermissions", destination: "session" }],
    });
    expect(decisionFor({ ask: plan, input }, { approve: "manual" })).toMatchObject({
      updatedPermissions: [{ mode: "default" }],
    });
  });
  test("a plan sent back carries what to change", () => {
    expect(decisionFor({ ask: plan, input }, { approve: false, message: "Add tests" })).toEqual({
      behavior: "deny",
      message: "Add tests",
    });
    expect(decisionFor({ ask: plan, input }, { answers: { a: "b" } })).toBeNull();
  });
});

test("onDialog: a decision in prose is no dialog; an unknown state stays unknown", () => {
  expect(onDialog(undefined)).toBeUndefined();
  expect(onDialog({ sessionId: "s", state: "needs_you", asks: "question" })).toBe(true);
  expect(
    onDialog({ sessionId: "s", state: "needs_you", asks: "question", ask: { kind: "decision" } }),
  ).toBe(false);
  expect(onDialog({ sessionId: "s", state: "working" })).toBe(false);
});

// A permission to run a tool: any tool but the two that ask a question or a plan.
const RM = { command: "rm -rf dist", description: "Clean the build" };
const permit = (over: Record<string, unknown> = {}) =>
  AskOpenBody.parse({ sessionId: "s1", tool: "Bash", input: RM, ...over });

describe("permissions", () => {
  test("a permission shows apart from the ask, whole, and is given with no input back", async () => {
    const asks = new AgentAsks();
    const pending = asks.open("t1", permit(), live());
    expect(asks.of("t1")).toBeUndefined();
    const [p] = asks.permitsOf("t1");
    expect(p).toMatchObject({
      tool: "Bash",
      lead: "Clean the build",
      code: "rm -rf dist",
      clipped: false,
      sub: null,
    });
    if (!p) throw new Error("no permit");
    // A question's or a plan's answer does not fit it.
    expect(asks.answer(p.id, { answers: { a: "b" } })).toBe("invalid");
    expect(asks.answer(p.id, { approve: "bypass" })).toBe("invalid");
    expect(asks.answer(p.id, { permit: true })).toBe("ok");
    // Exactly this: an input sent back leaves Claude's dialog open.
    expect(await pending).toEqual({ behavior: "allow" });
    expect(asks.permitsOf("t1")).toEqual([]);
  });

  test("refused, it stops the agent that asked; a question takes no permission answer", async () => {
    const asks = new AgentAsks();
    const pending = asks.open("t1", permit(), live());
    expect(asks.answer(asks.permitsOf("t1")[0]?.id ?? "", { permit: false })).toBe("ok");
    expect(await pending).toMatchObject({ behavior: "deny", interrupt: true });
    void asks.open("t1", body(), live());
    expect(asks.answer(idOf(asks), { permit: true })).toBe("invalid");
  });

  test("a command too long to show cannot be given from the page, only refused", () => {
    const asks = new AgentAsks();
    void asks.open("t1", permit({ input: { command: "x".repeat(8001) } }), live());
    const [p] = asks.permitsOf("t1");
    expect(p).toMatchObject({ clipped: true, lead: "Bash" });
    expect(p?.code).toHaveLength(8000);
    expect(asks.answer(p?.id ?? "", { permit: true })).toBe("invalid");
    expect(asks.answer(p?.id ?? "", { permit: false })).toBe("ok");
  });

  test("a subagent's permission leaves the agent's question, and the terminal's state does not end it", async () => {
    let state: boolean | undefined = true;
    const asks = new AgentAsks(() => state);
    void asks.open("t1", body(), live());
    const sub = permit({ agentId: "a1", agentType: "general-purpose" });
    let ended = false;
    void asks.open("t1", sub, live()).then(() => {
      ended = true;
    });
    expect(asks.of("t1")).toMatchObject({ kind: "question" });
    expect(asks.permitsOf("t1")).toMatchObject([{ sub: "general-purpose" }]);
    // The agent answers its question in the terminal: its wait ends, the subagent's stays.
    asks.sync();
    state = false;
    asks.sync();
    await Bun.sleep(0);
    expect(asks.of("t1")).toBeUndefined();
    expect(asks.permitsOf("t1")).toHaveLength(1);
    expect(ended).toBe(false);
    // Nor does a restart drop it because the terminal's agent waits on nothing.
    const again = new AgentAsks(() => false);
    void again.open("t1", { ...sub, retry: true, askId: "run-1" }, live());
    // The page is told which hook run asks, so it knows the ask it showed before.
    expect(again.permitsOf("t1")).toMatchObject([{ askId: "run-1" }]);
    expect(again.permitsOf("t1")).toHaveLength(1);
    expect(again.dialogOf(again.permitsOf("t1")[0]?.id ?? "")).toBeNull();
  });

  test("the agent's own permission answered in the terminal ends with its dialog", async () => {
    let state = true;
    const asks = new AgentAsks(() => state);
    const pending = asks.open("t1", permit(), live());
    expect(asks.dialogOf(asks.permitsOf("t1")[0]?.id ?? "")).toBe("t1");
    state = false;
    asks.sync();
    expect(await pending).toBeNull();
  });

  test("left: true once the agent rests, false when it does not in time or nobody waits", async () => {
    let rest: boolean | undefined = false;
    const asks = new AgentAsks(
      () => undefined,
      () => rest,
    );
    const rested = asks.left("t1", 5_000);
    asks.sync();
    rest = true;
    asks.sync();
    expect(await rested).toBe(true);
    // The dialog still up, or a state not known: nothing may be typed.
    rest = false;
    expect(await asks.left("t1", 5)).toBe(false);
    rest = undefined;
    expect(await asks.left("t1", 5)).toBe(false);
    const gone = new AbortController();
    const cut = asks.left("t1", 5_000, gone.signal);
    gone.abort();
    expect(await cut).toBe(false);
  });

  test("permitOf: a command with what it is for; any other tool, its input as it came", () => {
    expect(
      permitOf("p", "Monitor", { command: "tail -f a.log", timeout_ms: 5 }, null),
    ).toMatchObject({ lead: "Monitor", code: "tail -f a.log" });
    const edit = { file_path: "/w/a.ts", old_string: "a", new_string: "b" };
    expect(permitOf("p", "Edit", edit, "reviewer")).toEqual({
      id: "p",
      tool: "Edit",
      lead: "/w/a.ts",
      code: JSON.stringify(edit, null, 2),
      clipped: false,
      sub: "reviewer",
      askId: "",
    });
    // A Bash input without a command still shows all it carries.
    expect(permitOf("p", "Bash", { cmd: 1 }, null).code).toBe('{\n  "cmd": 1\n}');
  });
});

test("atRest: the turn ended with no dialog up; an unknown state stays unknown", () => {
  expect(atRest(undefined)).toBeUndefined();
  expect(atRest({ sessionId: "s", state: "needs_you" })).toBe(true);
  expect(atRest({ sessionId: "s", state: "needs_you", asks: "permission" })).toBe(false);
  expect(atRest({ sessionId: "s", state: "working" })).toBe(false);
});

test("the answer to a refused permission waits until Claude left the dialog it was seen on", async () => {
  let rest = false;
  const asks = new AgentAsks(
    () => true,
    () => rest,
  );
  const app = askRoutes({ asks } as Pick<Services, "terminals" | "asks" | "crews">);
  const refuse = async (id: string) =>
    app.request(`/${id}/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permit: false }),
    });
  const hook = asks.open("t1", permit(), live());
  let answered = false;
  const res = refuse(asks.permitsOf("t1")[0]?.id ?? "").then((r) => {
    answered = true;
    return r.json();
  });
  // The hook has its decision, and the dialog is still on the screen: no word to the page yet.
  expect(await hook).toMatchObject({ behavior: "deny" });
  await Bun.sleep(20);
  expect(answered).toBe(false);
  rest = true;
  asks.sync();
  expect(await res).toEqual({ ok: true, left: true });
  // A subagent's has no dialog on the terminal's screen: nothing to wait for, nothing to type.
  void asks.open("t1", permit({ agentId: "a1" }), live());
  const sub = await refuse(asks.permitsOf("t1")[0]?.id ?? "");
  expect(await sub.json()).toEqual({ ok: true });
});

test("a crew's agent gets its question refused with the way to ask in the room; others wait", async () => {
  const asks = new AgentAsks(
    () => true,
    () => false,
  );
  const terminals = {
    get: async (id: string) => ({ id, state: "running", harness: "claude" }),
  };
  const inCrew = new Set(["member", "lead"]);
  const crews = {
    crewOf: (id: string) => (inCrew.has(id) ? { id: "c1" } : undefined),
    self: (id: string) => ({ crew: "c1", role: id === "lead" ? "boss" : "writer", lead: "boss" }),
  };
  const app = askRoutes({ asks, terminals, crews } as unknown as Pick<
    Services,
    "terminals" | "asks" | "crews"
  >);
  const ask = (agent: string, tool = "AskUserQuestion", input: unknown = QUESTIONS) =>
    app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json", "x-aos-agent-id": agent },
      body: JSON.stringify({ sessionId: "s1", agentId: "", tool, input }),
    });
  // The lead asks with a card; a member, which cannot propose, asks its lead in the room.
  const lead = await (await ask("lead")).json();
  expect(lead.decision).toMatchObject({ behavior: "deny" });
  expect(lead.decision.message).toContain("/bin/aos crew propose --ask");
  const refused = await (await ask("member")).json();
  expect(refused.decision).toMatchObject({ behavior: "deny" });
  expect(refused.decision.message).toContain('/bin/aos room post --text "@boss ');
  expect(refused.decision.message).not.toContain("propose");
  expect(asks.of("member")).toBeUndefined();
  expect(asks.of("lead")).toBeUndefined();
  // Another tool of the same member, and anyone's question outside a crew, reach the page.
  void ask("member", "Bash", { command: "ls" });
  void ask("solo");
  await Bun.sleep(20);
  expect(asks.permitsOf("member")).toHaveLength(1);
  expect(asks.of("solo")).toBeDefined();
});
