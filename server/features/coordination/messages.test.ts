import { expect, test } from "bun:test";
import { openDb } from "../../db.ts";
import { ASLEEP, BRIDGED, deliveryText, HELD, LOST, Messenger, UNREAD } from "./messages.ts";
import { CoordinationStore } from "./store.ts";

test("concurrent messages serialize text/enter and duplicate requests never type twice", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const writes: string[] = [];
  const messenger = new Messenger(
    store,
    {
      get: async () => ({ state: "running", harness: "claude" }),
      write: async (_id, data) => {
        writes.push(data);
        await Bun.sleep(1);
        return true;
      },
    },
    1,
  );
  const a = store.message("a", { requestId: "1", to: "b", text: "First" });
  const b = store.message("a", { requestId: "2", to: "b", text: "Second" });
  await Promise.all([messenger.deliver(a.id), messenger.deliver(b.id), messenger.deliver(a.id)]);
  expect(writes).toHaveLength(4);
  expect(writes[0]).toContain("First");
  expect(writes[1]).toBe("\r");
  expect(writes[2]).toContain("Second");
  expect(writes[3]).toBe("\r");
  expect(store.getMessage(a.id).status).toBe("delivered");
});
test("a write followed by transport failure is uncertain and is not repeated", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  let calls = 0;
  const messenger = new Messenger(
    store,
    {
      get: async () => ({ state: "running", harness: "codex" }),
      write: async () => {
        if (++calls === 2) throw new Error("connection lost");
        return true;
      },
    },
    0,
  );
  const m = store.message("a", { requestId: "1", to: "b", text: "Hello" });
  await messenger.deliver(m.id);
  await messenger.deliver(m.id);
  expect(store.getMessage(m.id).status).toBe("uncertain");
  expect(calls).toBe(2);
});

// A recipient whose agent state the test sets, recording what is typed into it.
function recipient(
  agent: { state: string | null; asks?: string; sessionId?: string } | null,
  harness = "claude",
) {
  const t = { state: "running", harness, agent };
  const writes: string[] = [];
  return {
    t,
    writes,
    target: {
      get: async () => ({ ...t }),
      write: async (_id: string, data: string) => {
        writes.push(data);
        return true;
      },
    },
  };
}

test("a message to an agent with a dialog open waits, then goes once the dialog closes", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "needs_you", asks: "question" });
  const messenger = new Messenger(store, r.target, 0);
  const m = store.message("a", { requestId: "1", to: "b", text: "Hello" });
  await messenger.deliver(m.id);
  expect(r.writes).toEqual([]);
  expect(store.getMessage(m.id)).toMatchObject({ status: "pending", error: HELD });
  await messenger.resume();
  expect(r.writes).toEqual([]);
  r.t.agent = { state: "working" };
  await messenger.resume();
  expect(r.writes).toHaveLength(2);
  expect(r.writes[0]).toContain("Hello");
  expect(store.getMessage(m.id)).toMatchObject({ status: "delivered", error: null });
});

test("held messages go in the order they were sent, ahead of a newer one", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "needs_you", asks: "permission" });
  const messenger = new Messenger(store, r.target, 0);
  for (const [requestId, text] of [
    ["1", "First"],
    ["2", "Second"],
  ] as const)
    await messenger.deliver(store.message("a", { requestId, to: "b", text }).id);
  expect(r.writes).toEqual([]);
  // The one queued behind the held message shows the same reason to its sender.
  expect(store.pendingMessages().map((m) => m.error)).toEqual([HELD, HELD]);
  r.t.agent = { state: "needs_you" };
  // The dialog closed and a third message comes in before the terminals change is seen.
  await messenger.deliver(store.message("a", { requestId: "3", to: "b", text: "Third" }).id);
  const typed = r.writes.filter((w) => w !== "\r");
  expect(typed.map((w) => w.match(/\n(\w+)\n/)?.[1])).toEqual(["First", "Second", "Third"]);
  expect(store.pendingMessages()).toEqual([]);
});

test("messages waiting for a terminal that ends fail with the reason", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "needs_you", asks: "question" });
  const messenger = new Messenger(store, r.target, 0);
  const a = store.message("a", { requestId: "1", to: "b", text: "First" });
  const b = store.message("a", { requestId: "2", to: "b", text: "Second" });
  await Promise.all([messenger.deliver(a.id), messenger.deliver(b.id)]);
  r.t.state = "exited";
  await messenger.resume();
  expect(r.writes).toEqual([]);
  for (const id of [a.id, b.id])
    expect(store.getMessage(id)).toMatchObject({
      status: "failed",
      error: "recipient is not a running managed agent",
    });
});

test("an agent at its prompt, or one whose harness records no state, gets the message at once", async () => {
  for (const agent of [{ state: "needs_you" }, { state: "working" }, { state: null }]) {
    const store = new CoordinationStore(openDb(":memory:"));
    const r = recipient(agent);
    const messenger = new Messenger(store, r.target, 0);
    const m = store.message("a", { requestId: "1", to: "b", text: "Hello" });
    await messenger.deliver(m.id);
    expect(r.writes).toHaveLength(2);
    expect(store.getMessage(m.id).status).toBe("delivered");
  }
});

test("an agent not read yet, as on a fresh server start, waits for its first read", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient(null);
  const messenger = new Messenger(store, r.target, 0);
  const m = store.message("a", { requestId: "1", to: "b", text: "Hello" });
  await messenger.resume();
  await messenger.deliver(m.id);
  expect(r.writes).toEqual([]);
  expect(store.getMessage(m.id)).toMatchObject({ status: "pending", error: UNREAD });
  r.t.agent = { state: "needs_you", asks: "question" };
  await messenger.resume();
  expect(store.getMessage(m.id)).toMatchObject({ status: "pending", error: HELD });
  r.t.agent = { state: "needs_you" };
  await messenger.resume();
  expect(store.getMessage(m.id).status).toBe("delivered");
});

test("a session whose bridge reads its inbox gets no paste, and a claim and a paste never both happen", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "idle" });
  const messenger = new Messenger(store, r.target, 0);
  messenger.seen("b");
  const m = store.message("a", { requestId: "1", to: "b", text: "Hello" });
  await messenger.deliver(m.id);
  expect(store.getMessage(m.id)).toMatchObject({ status: "pending", error: BRIDGED });
  // The bridge claims it; a later pass of the messenger finds nothing left to type.
  expect(store.claimMessage(m.id)).toBe(true);
  await messenger.resume();
  await messenger.deliver(m.id);
  expect(r.writes).toEqual([]);
  expect(store.settleClaim(m.id, "b", "delivered").status).toBe("delivered");
  // The other way round: a message the messenger typed can no longer be claimed.
  const other = new Messenger(store, r.target, 0);
  const n = store.message("a", { requestId: "2", to: "b", text: "Pasted" });
  await other.deliver(n.id);
  expect(r.writes[0]).toContain("Pasted");
  expect(store.claimMessage(n.id)).toBe(false);
  // A race the messenger cannot see (no bridge known, as after a restart): the bridge claims
  // while the messenger reads the terminal, and nothing is typed.
  const race = store.message("a", { requestId: "3", to: "b", text: "Raced" });
  const racer = new Messenger(
    store,
    {
      ...r.target,
      get: async () => {
        store.claimMessage(race.id);
        return { ...r.t };
      },
    },
    0,
  );
  await racer.deliver(race.id);
  expect(r.writes.join("")).not.toContain("Raced");
  expect(store.getMessage(race.id).status).toBe("delivering");
});

test("a bridge that goes quiet leaves its messages to the paste", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "idle" });
  const messenger = new Messenger(store, r.target, 0, undefined, { bridgeMs: 20 });
  messenger.seen("b");
  const m = store.message("a", { requestId: "1", to: "b", text: "Hello" });
  await messenger.deliver(m.id);
  expect(r.writes).toEqual([]);
  await Bun.sleep(60);
  expect(r.writes[0]).toContain("Hello");
  expect(store.getMessage(m.id).status).toBe("delivered");
});

test("a released message waits again with its reason; a claim whose session ended is uncertain", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "idle" });
  const messenger = new Messenger(store, r.target, 0);
  messenger.seen("b");
  const m = store.message("a", { requestId: "1", to: "b", text: "Hello" });
  expect(() => store.settleClaim(m.id, "b", "delivered")).toThrow("not claimed");
  store.claimMessage(m.id);
  expect(() => store.settleClaim(m.id, "c", "delivered")).toThrow("only the recipient");
  store.settleClaim(m.id, "b", "pending", "the prompt was removed from the queue before it ran");
  expect(store.getMessage(m.id)).toMatchObject({
    status: "pending",
    error: "the prompt was removed from the queue before it ran",
  });
  store.claimMessage(m.id);
  r.t.state = "exited";
  await messenger.resume();
  expect(store.getMessage(m.id)).toMatchObject({
    status: "uncertain",
    error: "the session ended before it confirmed",
  });
  expect(r.writes).toEqual([]);
});

test("Codex gets messages through its own queue once no question is open, and the paste when Codex refuses", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "needs_you", asks: "question", sessionId: "thread-1" }, "codex");
  const queued: [string, string][] = [];
  let accept = true;
  const messenger = new Messenger(store, r.target, 0, undefined, {
    codexQueue: async (thread, text) => {
      queued.push([thread, text]);
      return accept;
    },
  });
  const m = store.message("a", { requestId: "1", to: "b", text: "Hello" });
  await messenger.deliver(m.id);
  expect(queued).toEqual([]);
  expect(store.getMessage(m.id)).toMatchObject({ status: "pending", error: HELD });
  r.t.agent = { state: "idle", sessionId: "thread-1" };
  await messenger.resume();
  expect(queued[0]?.[0]).toBe("thread-1");
  expect(queued[0]?.[1]).toContain("Hello");
  expect(r.writes).toEqual([]);
  expect(store.getMessage(m.id).status).toBe("delivered");
  accept = false;
  const n = store.message("a", { requestId: "2", to: "b", text: "Refused" });
  await messenger.deliver(n.id);
  expect(r.writes[0]).toContain("Refused");
  expect(store.getMessage(n.id).status).toBe("delivered");
});

test("the delivered text asks for a reply only when the message wants one", () => {
  const text = deliveryText({ id: "m1", from: "a", to: "b", text: "He terminado US16." });
  expect(text).toContain("Reply only if the message asks for one: ");
  expect(text).toContain("message reply m1 --agent b --text-file <file>.");
});

test("a message to a lost agent waits for it to come back", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "working" });
  r.t.state = "lost";
  const messenger = new Messenger(store, r.target, 0);
  const m = store.message("a", { requestId: "1", to: "b", text: "Hello" });
  await messenger.deliver(m.id);
  expect(store.getMessage(m.id)).toMatchObject({ status: "pending", error: LOST });
  r.t.state = "running";
  await messenger.resume();
  expect(store.getMessage(m.id)).toMatchObject({ status: "delivered", error: null });
});

test("a message to a hibernated agent wakes it once and is delivered when it is up", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "needs_you" });
  r.t.state = "hibernated";
  const woken: string[] = [];
  const target = {
    ...r.target,
    resume: async (id: string) => {
      woken.push(id);
    },
  };
  const messenger = new Messenger(store, target, 0);
  const m = store.message("a", { requestId: "1", to: "b", text: "Hello" });
  await messenger.deliver(m.id);
  expect(store.getMessage(m.id)).toMatchObject({ status: "pending", error: ASLEEP });
  expect(woken).toEqual(["b"]);
  expect(r.writes).toEqual([]);
  r.t.state = "running";
  await messenger.resume();
  expect(store.getMessage(m.id)).toMatchObject({ status: "delivered", error: null });
});

test("a hibernated agent that is still waking is woken once, however often its message is tried", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "needs_you" });
  r.t.state = "hibernated";
  let woken = 0;
  const target = {
    ...r.target,
    resume: () => {
      woken++;
      return new Promise<unknown>(() => {});
    },
  };
  const messenger = new Messenger(store, target, 0);
  const m = store.message("a", { requestId: "1", to: "b", text: "Hello" });
  await messenger.deliver(m.id);
  for (let i = 0; i < 5; i++) await messenger.resume();
  await Bun.sleep(20);
  expect(woken).toBe(1);
  expect(store.getMessage(m.id)).toMatchObject({ status: "pending", error: ASLEEP });
  expect(r.writes).toEqual([]);
});

test("a room copy says who must answer and lists what came without a turn", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "working" });
  const room = { crew: "c1", post: "p9", name: "Docs", fromRole: "web" };
  const messenger = new Messenger(store, r.target, 0, undefined, {
    roomPrefix: () => ({ audience: "To you: answer it.", digest: ["- p1 @api: @web **Done.**"] }),
  });
  const m = store.roomMessage("t2", { requestId: "1", to: "b", text: "@api **Go.**" }, room);
  await messenger.deliver(m.id);
  expect(r.writes[0]).toContain(
    "for your information (do not answer them):\n- p1 @api: @web **Done.**\n\nTo you: answer it.\n@api **Go.**",
  );
  expect(r.writes[0]).toContain(messenger.text(store.getMessage(m.id)));
});

test("Codex's queue gets the room prefix too", async () => {
  const store = new CoordinationStore(openDb(":memory:"));
  const r = recipient({ state: "idle", sessionId: "thread-1" }, "codex");
  const queued: string[] = [];
  const messenger = new Messenger(store, r.target, 0, undefined, {
    codexQueue: async (_thread, text) => Boolean(queued.push(text)),
    roomPrefix: () => ({ audience: "To you: answer it.", digest: [] }),
  });
  const room = { crew: "c1", post: "p9", name: "Docs", fromRole: "web" };
  const m = store.roomMessage("t2", { requestId: "1", to: "b", text: "@api go" }, room);
  await messenger.deliver(m.id);
  expect(queued[0]).toContain("To you: answer it.\n@api go");
});
