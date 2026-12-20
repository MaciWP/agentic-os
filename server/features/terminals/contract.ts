import type { ServerWebSocket } from "bun";
import type { z } from "zod";
import type { AgentAskData, AgentPermit } from "../../../shared/agent-asks.ts";
import type { ConsultationControl } from "../../../shared/coordination.ts";
import type {
  CreateEnvRequest,
  LaunchSpec,
  LaunchStatus,
  PasteMode,
  RestartBody,
  RunEnvRequest,
  ScreenAnsi,
  ScreenText,
  TerminalRecord,
  WaitResult,
} from "../../../shared/host-contract.ts";
import type { Objective } from "../../../shared/objectives.ts";

// The wire half lives in shared/host-contract.ts; re-exported for the many callers here.
export {
  InputBody,
  type LaunchSpec,
  type LaunchStatus,
  MAX_INPUT,
  MAX_NAME,
  MAX_WAIT_MS,
  Message,
  NameBody,
  PasteMode,
  RestartBody,
  type ScreenAnsi,
  type ScreenText,
  TerminalRecord,
  TerminalState,
  WaitBody,
  type WaitResult,
} from "../../../shared/host-contract.ts";
export { KILL_AFTER_MS } from "../../launching.ts";
export { Listeners } from "../../listeners.ts";

// What both terminal engines share: the in-process TerminalManager (the PTY host runs it)
// and the server's HostClient. Nothing here loads xterm.

export const MAX_CLIENT_BUFFER = 4 * 1024 * 1024;

// "needs_you": it asked for a permission or finished its turn; either way it waits for the
// user. null: its harness records no state (Grok) or the record was not found. `asks`: it
// waits mid-turn on a permission or on a question: Claude records both, Codex only a question
// (`request_user_input`).
export type AgentState = "working" | "needs_you";
export type AgentAsk = "permission" | "question";
// `title` and `prompt`: what it works on, the session title and the last prompt its harness
// keeps in the transcript (Claude only). `lastMessage`: the start of the last thing it said
// (Claude, Codex); `question`: the text of the question it waits on (Claude); `tool`: the tool
// it runs right now, while it works (Claude).
export type AgentInfo = {
  sessionId: string | null;
  state: AgentState | null;
  asks?: AgentAsk;
  title?: string;
  prompt?: string;
  lastMessage?: string;
  question?: string;
  tool?: string;
  // What it asks in full: a question or a plan through its hook (agents/asks.ts), or a turn
  // that ended on a decision in prose, answered by writing to it.
  ask?: AgentAskData;
  // The permissions it or its subagents wait on, brought by the hook (agents/asks.ts), oldest
  // first. Apart from `ask`: a subagent's permission never takes the place of a question.
  permits?: AgentPermit[];
};

// How far an agent's published plan is (workboard/store.ts): its tasks done and in all.
export type PlanProgress = { done: number; total: number };

export type TerminalKind = TerminalRecord["harness"];

// What "Restart" answers: the terminal again, or why nothing was stopped.
export type RestartResult =
  | { terminal: TerminalInfo }
  | { refused: "not_running" | "no_session" | "not_claude" | "claimed" };

// `codeMode`: start a new Claude session with Code Mode on instead of resuming this one, since
// Claude Code never turns Code Mode on for a session that started without it.
export type RestartOptions = z.infer<typeof RestartBody>;

export const RESTART_REFUSAL_TEXT = {
  not_running: "this terminal is not running",
  no_session: "this terminal has no session to resume yet",
  not_claude: "only a Claude terminal runs in Code Mode",
  claimed: "another restart reopened this terminal first",
} as const satisfies Record<Extract<RestartResult, { refused: string }>["refused"], string>;

// A terminal as the host reports it, plus what only the server adds: an agent's session and
// state as its harness records them (agents/state.ts); null for a shell, an env command or
// before it is known. `objective`: what it works on (objectives/store.ts); its `ticket` is then
// the effective one, not the launch ticket. `model`: a Claude terminal's launch model
// (terminals/models.ts); `local` is the PC's engine. `plan`: its agent's workboard plan.
// `parent`: the managed agent that launched it (terminals/models.ts), null when the user did.
export type TerminalInfo = TerminalRecord & {
  agent?: AgentInfo | null;
  objective?: Objective | null;
  model?: string | null;
  // Its launch effort, beside the model (terminals/models.ts).
  effort?: string | null;
  // On the local model, launched outside the sandbox (terminals/models.ts); absent otherwise.
  unsandboxed?: boolean;
  parent?: string | null;
  plan?: PlanProgress | null;
};

// What an engine needs from an attached window. The WebSocket routes adapt to it.
export interface Client {
  send(data: string | Uint8Array): void;
  close(code: number, reason: string): void;
  bufferedAmount(): number;
  isOpen(): boolean;
}

export type WaitOptions = { after?: number; quietMs?: number; timeoutMs?: number };

export const READ_LINES = 200;
export const MAX_READ_LINES = 2000;
export const QUIET_MS = 1500;
type Awaitable<T> = T | Promise<T>;

export interface Terminals {
  readonly consultations?: ConsultationControl;
  // The user's login environment, shared with the env provider's CLI.
  readonly env: Promise<Record<string, string>>;
  list(): Awaitable<TerminalInfo[]>;
  // Pids of the processes the app started directly (not their children).
  pids(): Awaitable<Set<number>>;
  get(id: string): Awaitable<TerminalInfo | undefined>;
  create(spec: LaunchSpec): Promise<TerminalInfo>;
  launchStatus?(id: string): Awaitable<LaunchStatus | null>;
  // Records the agent that launched `id`; only the first one sticks (terminals/models.ts).
  setParent?(id: string, parent: string): void;
  // Records the model and effort the terminal's next start takes (terminals/models.ts): a
  // restart or a resume reads them from its row. Null clears one.
  setLaunch?(id: string, launch: { model: string | null; effort: string | null }): void;
  createEnv(req: CreateEnvRequest, size?: { cols?: number; rows?: number }): Promise<TerminalInfo>;
  runEnv(req: RunEnvRequest, size?: { cols?: number; rows?: number }): Promise<TerminalInfo>;
  // `take` displaces a window that holds the terminal; without it, that window keeps it and
  // the new one is told `busy` (4409).
  attach(id: string, client: Client, take?: boolean): Awaitable<boolean>;
  detach(id: string, client: Client): void;
  input(id: string, client: Client, data: string): void;
  resize(id: string, client: Client, cols: number, rows: number): void;
  // Agent access without attaching: the open window keeps its place.
  read(id: string, lines?: number): Awaitable<ScreenText | undefined>;
  // The visible screen in colour, for a look without attaching.
  peek(id: string): Awaitable<ScreenAnsi | undefined>;
  write(id: string, data: string, opts?: { paste?: PasteMode }): Awaitable<boolean>;
  waitFor(id: string, opts: WaitOptions): Promise<WaitResult | undefined>;
  stop(id: string): Awaitable<boolean>;
  // Stops a running agent to free its memory and keeps it in the list as hibernated; false when
  // it is not running, has no session to come back to, or took input in the last `quietMs`.
  // `resume` wakes it.
  hibernate(id: string, quietMs?: number): Awaitable<boolean>;
  // Reopens a lost or hibernated agent terminal with its own id; undefined when there is none.
  resume(id: string): Promise<TerminalInfo | undefined>;
  // Stops a running agent and reopens it with its session and its id; undefined when there
  // is no such terminal, `refused` (nothing stopped) when it cannot come back.
  restart(id: string, opts?: RestartOptions): Promise<RestartResult | undefined>;
  remove(id: string): Awaitable<boolean>;
  // Sets or clears the name; false when there is no such terminal.
  rename(id: string, name: string | null): Awaitable<boolean>;
  // Called whenever the list may have changed; returns the unsubscribe.
  subscribe(listener: () => void): () => void;
}

// A window with more live output buffered than this is dropped; reattaching gives it a
// fresh snapshot. The snapshot sits in the buffer too, so it does not count.
export function dropIfSlow(client: Client, snapshotBytes: number): boolean {
  if (client.bufferedAmount() <= MAX_CLIENT_BUFFER + snapshotBytes) return false;
  client.send(JSON.stringify({ type: "slow" }));
  client.close(4003, "slow client");
  return true;
}

export function socketClient(raw: ServerWebSocket): Client {
  return {
    send: (data) => raw.send(data),
    close: (code, reason) => raw.close(code, reason),
    isOpen: () => raw.readyState === 1,
    bufferedAmount: () => raw.getBufferedAmount(),
  };
}

export function parseMessage<T>(schema: z.ZodType<T>, raw: unknown): T | undefined {
  if (typeof raw !== "string") return undefined;
  try {
    const result = schema.safeParse(JSON.parse(raw));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}
