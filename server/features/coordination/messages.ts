import { join } from "node:path";
import type { CoordMessage } from "../../../shared/coordination.ts";
import { envFor, isAgentHarness } from "../../../shared/harness-capabilities.ts";
import { APP_ROOT } from "../../config-host.ts";
import { errorMessage } from "../../error-message.ts";
import { log } from "../../log.ts";
import { run } from "../../run.ts";
import { submit, type Writer } from "../terminals/submit.ts";
import type { CoordinationStore } from "./store.ts";

export type Outcome = { status: CoordMessage["status"]; error: string | null };
// Where a message to `agent@machine` goes: held for the hub to collect (on a worker), or handed
// to that machine now (on the hub). See remote.ts.
export type Remote = {
  held: (to: string) => boolean;
  relay: (m: CoordMessage) => Promise<Outcome>;
};

type Recipient = {
  state: string;
  harness: string;
  agent?: { asks?: string; sessionId?: string | null } | null;
};
const WAKE_RETRY_MS = 30_000;
type Target = Writer & {
  get(id: string): Promise<Recipient | undefined> | Recipient | undefined;
  // Wakes a hibernated recipient.
  resume?(id: string): Promise<unknown>;
};
// Hands a message to a Codex session's own queue (`codex queue`): true once queued, false
// when Codex refused it, so nothing was queued.
export type CodexQueue = (thread: string, text: string) => Promise<boolean>;
// `codex queue` with argv only, in the environment the terminals get; its first run may start
// Codex's app-server daemon. A run that does not end in 30 s throws: its message is uncertain.
// What a session gets: the message and how to answer it. The path is absolute because a
// harness may replace the PATH the terminal was started with (Claude's `env.PATH` setting).
const AOS = join(APP_ROOT, "bin", "aos");
// A room copy also carries what the crew knows of its reader (RoomPrefix): whether the post is
// for that reader, the posts it got without a turn since its last one, and the crew's budget.
export type RoomPrefix = { audience: string; digest: string[]; budget?: string };
export const deliveryText = (
  m: Pick<CoordMessage, "id" | "from" | "to" | "text" | "room">,
  prefix?: RoomPrefix,
) =>
  m.room
    ? [
        `[Agentic OS room "${m.room.name}" · post ${m.room.post} from @${m.room.fromRole}]`,
        ...(prefix?.budget ? [prefix.budget] : []),
        ...(prefix?.digest.length
          ? [
              "Also in the room since your last turn, for your information (do not answer them):",
              ...prefix.digest,
              "",
            ]
          : []),
        ...(prefix ? [prefix.audience] : []),
        m.text,
        "",
        `Post in the room: ${AOS} room post --agent ${m.to} --text-file <file>, with --reply ${m.room.post} when you answer this post. First line: who must answer (@role, @all or @user) and one bold sentence. Read the room: ${AOS} room read --agent ${m.to}.`,
      ].join("\n")
    : `[Agentic OS message ${m.id} from ${m.from}]\n${m.text}\n\nReply only if the message asks for one: ${AOS} message reply ${m.id} --agent ${m.to} --text-file <file>. Use ${AOS} help for coordination and file reservations.`;

const queueLog = log("codex-queue");
export const codexQueue =
  (bin: () => string | undefined, env: () => Promise<Record<string, string>>): CodexQueue =>
  async (thread, text) => {
    const path = bin();
    if (!path) return false;
    const out = await run([path, "queue", "--thread", thread, "--message", text], {
      env: { ...(await env()), ...envFor("codex") },
      timeoutMs: 30_000,
      maxBytes: 64 * 1024,
    });
    if (out.timedOut) throw Error("codex queue did not answer within 30 s");
    if (out.code !== 0) queueLog.warn("codex queue refused a message", { stderr: out.stderr });
    return out.code === 0;
  };

// Why a message stays pending: a paste and Enter into an open dialog would answer it, and
// until the tracker has read an agent (a fresh start of the server) a dialog may be open.
export const HELD =
  "waits until the question or permission prompt open in that session is answered";
export const UNREAD = "waits until the app has read whether that agent has a dialog open";
export const BRIDGED = "waits for that session to take it through its Agentic OS bridge";
// A lost terminal keeps its id and may come back (terminals/pty.ts): its messages wait for it.
export const LOST = "waits until that session is back";
// A hibernated one is woken by the message itself, and takes it once it is up.
export const ASLEEP = "waits until that hibernated session wakes";

// One text/Enter pair at a time per recipient, oldest message first. Delivery never attaches
// or interrupts, and never types into an agent's open dialog (agent.asks): the message waits,
// and `resume` sends it once the terminals change. A session whose bridge (the Claude mod)
// read its inbox or waited with `heartbeat` lately takes its own messages: claim, a new turn,
// then ack or release.
// Both paths claim first, so a message is typed or submitted once at most.
export class Messenger {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly bridges = new Map<string, number>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(
    private readonly store: CoordinationStore,
    private readonly terminals: Target,
    private readonly enterDelay = 150,
    private readonly remote?: Remote,
    private readonly options: {
      codexQueue?: CodexQueue;
      bridgeMs?: number;
      roomPrefix?: (m: CoordMessage) => RoomPrefix | undefined;
    } = {},
  ) {}
  // What the recipient reads: the paste and a bridge's inbox (routes.ts) share it.
  text(m: CoordMessage) {
    return deliveryText(m, m.room ? this.options.roomPrefix?.(m) : undefined);
  }
  // The recipient's bridge read its inbox or made a heartbeat wait: its messages are left to it
  // for a while.
  seen(agent: string) {
    this.bridges.set(agent, Date.now());
  }
  // When each hibernated recipient was last woken.
  private readonly waking = new Map<string, number>();
  private bridged(agent: string) {
    const at = this.bridges.get(agent);
    return at !== undefined && Date.now() - at < (this.options.bridgeMs ?? 60_000);
  }
  // A bridge that goes quiet leaves its messages to the paste once its window closes.
  private later(to: string) {
    if (this.timers.has(to)) return;
    const wait = (this.bridges.get(to) ?? 0) + (this.options.bridgeMs ?? 60_000) - Date.now();
    const timer = setTimeout(() => {
      this.timers.delete(to);
      void this.queue(to, () => this.flush(to)).catch(() => {});
    }, Math.max(wait, 0) + 1);
    timer.unref?.();
    this.timers.set(to, timer);
  }
  deliver(id: string): Promise<void> {
    const to = this.store.getMessage(id).to;
    return this.queue(to, () => (to.includes("@") ? this.sendAway(id, to) : this.flush(to)));
  }
  // Tries again every local recipient with a message waiting, and settles a message a bridge
  // claimed in a session that has since ended: whether its turn started is unknown.
  async resume(): Promise<void> {
    for (const m of this.store.messages())
      if (m.status === "delivering" && !m.to.includes("@") && m.to !== "user") {
        const t = await this.terminals.get(m.to);
        if (t?.state !== "running")
          this.store.updateMessage(m.id, "uncertain", "the session ended before it confirmed");
      }
    const waiting = new Set(
      this.store
        .pendingMessages()
        .filter((m) => !m.to.includes("@"))
        .map((m) => m.to),
    );
    await Promise.all([...waiting].map((to) => this.queue(to, () => this.flush(to))));
  }
  private queue(to: string, run: () => Promise<void>): Promise<void> {
    const prev = this.tails.get(to) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(run);
    this.tails.set(to, next);
    return next.finally(() => {
      if (this.tails.get(to) === next) this.tails.delete(to);
    });
  }
  // A held message stops the ones after it, so they arrive in the order they were sent, and
  // each of them shows the same reason.
  private async flush(to: string) {
    let why: string | undefined;
    for (const m of this.store.pendingMessages()) {
      if (m.to !== to) continue;
      why ??= await this.send(m);
      if (why && m.error !== why) this.store.updateMessage(m.id, "pending", why);
    }
  }
  // Returns why the message has to wait, or nothing once it is settled.
  private async send(m: CoordMessage): Promise<string | undefined> {
    const t = m.to === "user" ? undefined : await this.terminals.get(m.to);
    if (t?.state === "lost" && isAgentHarness(t.harness)) return LOST;
    if (t?.state === "hibernated") {
      // Woken once: the message is sent again when the terminals change, as for any wait. A wake
      // that fails (no room, its folder gone) is tried again only after WAKE_RETRY_MS.
      const tried = this.waking.get(m.to);
      if (tried === undefined || Date.now() - tried >= WAKE_RETRY_MS) {
        this.waking.set(m.to, Date.now());
        void Promise.resolve(this.terminals.resume?.(m.to))
          .then((woken) => woken && this.waking.delete(m.to))
          .catch(() => {});
      }
      return ASLEEP;
    }
    const agent = t?.state === "running" && isAgentHarness(t.harness);
    // null is an agent the tracker has not read yet; after its first read it is an object.
    const why = !agent
      ? null
      : t.agent === null
        ? UNREAD
        : t.agent?.asks
          ? HELD
          : this.bridged(m.to)
            ? BRIDGED
            : null;
    if (why === BRIDGED) this.later(m.to);
    if (why) return why;
    if (!this.store.claimMessage(m.id)) return;
    let attempted = false;
    try {
      if (m.to === "user") {
        this.store.updateMessage(m.id, "delivered");
        return;
      }
      if (!agent) {
        this.store.updateMessage(m.id, "failed", "recipient is not a running managed agent");
        return;
      }
      const text = this.text(m);
      const thread = t.agent?.sessionId;
      if (t.harness === "codex" && thread && this.options.codexQueue) {
        attempted = true;
        if (await this.options.codexQueue(thread, text)) {
          this.store.updateMessage(m.id, "delivered");
          return;
        }
        // Codex refused it and queued nothing: the paste still reaches the session.
        attempted = false;
      }
      attempted = true;
      await submit(this.terminals, m.to, text, this.enterDelay);
      this.store.updateMessage(m.id, "delivered");
    } catch (err) {
      this.store.updateMessage(m.id, attempted ? "uncertain" : "failed", errorMessage(err));
    }
  }
  private async sendAway(id: string, to: string) {
    if (this.remote?.held(to)) return;
    if (!this.store.claimMessage(id)) return;
    if (!this.remote) {
      this.store.updateMessage(id, "failed", `no machine reaches ${to}`);
      return;
    }
    const { status, error } = await this.remote.relay(this.store.getMessage(id));
    this.store.updateMessage(
      id,
      status === "pending" || status === "delivering" ? "uncertain" : status,
      error,
    );
  }
}
