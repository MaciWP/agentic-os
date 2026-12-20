import { randomUUID } from "node:crypto";
import type { z } from "zod";
import {
  type AgentAskData,
  type AgentPermit,
  ASK_TOOLS,
  type AskAnswer,
  type AskDecision,
  type AskDoneBody,
  type AskOpenBody,
  PERMIT_MAX,
  type PermitAnswer,
  PlanInput,
  QuestionsInput,
} from "../../../shared/agent-asks.ts";
import { log } from "../../log.ts";
import {
  type AgentInfo,
  Listeners,
  type TerminalInfo,
  type Terminals,
} from "../terminals/contract.ts";
import { decorated } from "../terminals/decorated.ts";
import type { Span } from "../usage/spans.ts";

// What Claude agents ask the user through their PermissionRequest hook, held while the page
// answers: a question or a plan (the two tools of ASK_TOOLS), or the permission to run any
// other tool. Each wait is one `aos ask-hook` request the server keeps open: an answer ends it
// with Claude's decision; anything else ends it without one, and Claude keeps its own dialog.
// Held in memory only: a restart drops the requests, and the hooks send them again (`retry`).
//
// A wait ends when: the page answers; the hook goes (Esc in the terminal stops it, as does the
// agent ending); the tool ran (`aos ask-hook` on PostToolUse, `done`: questions and plans only);
// a newer ask of the same agent replaces it (an agent has one dialog at a time); or Claude,
// having shown its dialog as waiting, stops waiting (`sync`: the answer came from the terminal).
//
// A terminal's state is its own agent's: a subagent's permission shows no dialog on the screen
// and leaves the state working. So `sync` and the cut of a retry reach only the waits of the
// terminal's own agent (`agentId` empty); a subagent's ends with an answer, its hook, or its
// next ask.
// ponytail: a subagent's permission answered in the terminal's agent view keeps its card until
// it is pressed or its hook ends (an hour at most); pressing it then does nothing, a late allow
// runs nothing twice. PostToolUse for every tool would end it, at one process per tool call;
// do that if such a card is seen in real use.
//
// A permission wait is also recorded as a `wait_permit` span (agent_spans, ADR 0008) through
// `record`: opened, then closed with how it ended. Its id is the hook run's `askId`, the same on
// every retry, so a restart keeps the first open time; without one, session, agent, tool and the
// open time. Questions and plans are measured from the transcripts instead.

type Asked = Exclude<AgentAskData, { kind: "decision" }>;
type Wait = {
  id: string;
  terminal: string;
  sessionId: string;
  agentId: string;
  tool: string;
  input: Record<string, unknown>;
  // What the page shows, one of the two: a question or a plan, or a permission.
  ask?: Asked;
  permit?: AgentPermit;
  at: number;
  // The wait_permit span's id; absent for a question or a plan.
  span?: string;
  // Claude was seen waiting on its dialog since this wait opened.
  seen: boolean;
  settle: (decision: AskDecision) => void;
};

const logger = log("asks");
const keyOf = (value: unknown) => Bun.hash(JSON.stringify(value)).toString(36);
// How a wait ended: the page's allow or deny, Claude leaving its dialog (answered in the
// terminal), its hook going (Esc, the agent stopped, the hook's hour), a newer ask, or the tool
// having run.
type Ended = "answered" | "declined" | "terminal" | "gone" | "replaced" | "done";
const ASKED = new Set<string>(ASK_TOOLS);
const LEAD_MAX = 500;

// The permission as the page shows it: a command with what it is for, or the tool's input as
// it came. Never more than PERMIT_MAX of it: the rest stays here, and the card says it is cut.
// ponytail: Edit and Write show as JSON; give them a diff once one asks in real use (the
// user's own rules allow both today).
export function permitOf(
  id: string,
  tool: string,
  input: Record<string, unknown>,
  sub: string | null,
  askId = "",
): AgentPermit {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const command = tool === "Bash" || tool === "Monitor" ? text(input.command) : "";
  const whole = command || JSON.stringify(input, null, 2);
  const lead = text(command ? input.description : input.file_path) || tool;
  return {
    id,
    tool,
    lead: lead.slice(0, LEAD_MAX),
    code: whole.slice(0, PERMIT_MAX),
    clipped: whole.length > PERMIT_MAX,
    sub,
    askId,
  };
}

// The ask as the page shows it, or null when the input is not what the tool takes.
function askOf(id: string, tool: string, input: Record<string, unknown>): Asked | null {
  if (tool === "AskUserQuestion") {
    const q = QuestionsInput.safeParse(input);
    return q.success
      ? { kind: "question", id, key: keyOf(q.data.questions), questions: q.data.questions }
      : null;
  }
  const p = PlanInput.safeParse(input);
  return p.success ? { kind: "plan", id, key: keyOf(p.data.plan), plan: p.data.plan } : null;
}

// Claude's decision for an answer, or null when it does not fit the ask: every question
// answered, none other; a plan answer only for a plan; a permission given only when the page
// showed all of it, and with no input back (Claude runs what it asked for; an input sent back
// leaves its dialog open). Refused, it stops the agent that asked, as "No" in the dialog does.
export function decisionFor(
  w: Pick<Wait, "ask" | "permit" | "input">,
  a: AskAnswer | PermitAnswer,
): AskDecision {
  if ("permit" in a) {
    if (!w.permit) return null;
    if (a.permit) return w.permit.clipped ? null : { behavior: "allow" };
    return { behavior: "deny", message: "Denied by the user in Agentic OS.", interrupt: true };
  }
  if (!w.ask) return null;
  if (w.ask.kind === "question") {
    if (!("answers" in a)) return null;
    const asked = w.ask.questions.map((q) => q.question);
    const given = Object.keys(a.answers);
    if (given.length !== asked.length || !asked.every((q) => a.answers[q])) return null;
    return { behavior: "allow", updatedInput: { ...w.input, answers: a.answers } };
  }
  if (!("approve" in a)) return null;
  if (a.approve === false) return { behavior: "deny", message: a.message };
  return {
    behavior: "allow",
    // ExitPlanMode ignores an allow without its own input back.
    updatedInput: w.input,
    updatedPermissions: [
      {
        type: "setMode",
        mode: a.approve === "bypass" ? "bypassPermissions" : "default",
        destination: "session",
      },
    ],
  };
}

// Whether Claude says it waits on a dialog (its session file, state.ts): undefined when its
// state is not known. A turn that ended on a decision waits on the user, not on a dialog.
export const onDialog = (info: AgentInfo | null | undefined) =>
  info ? Boolean(info.asks) && info.ask?.kind !== "decision" : undefined;

// Whether Claude waits for the user's next message, no dialog up (its turn ended).
export const atRest = (info: AgentInfo | null | undefined) =>
  info ? info.state === "needs_you" && !info.asks : undefined;

export class AgentAsks {
  private readonly waits = new Map<string, Wait>();
  private readonly listeners = new Listeners();
  // Who waits for a terminal's agent to come to rest (`left`), checked on each `sync`.
  private readonly leaving = new Set<() => void>();

  // `asking`: whether terminal `id`'s agent waits on a dialog now (onDialog); `resting`: whether
  // it waits for the next message (atRest).
  constructor(
    private readonly asking: (id: string) => boolean | undefined = () => undefined,
    private readonly resting: (id: string) => boolean | undefined = () => undefined,
    private readonly record: (span: Span) => void = () => {},
  ) {}

  subscribe(listener: () => void): () => void {
    return this.listeners.add(listener);
  }

  // Holds terminal `terminal`'s ask until it ends: the decision, or null for none. A retry
  // from a hook whose agent no longer waits on its dialog gets null at once.
  open(
    terminal: string,
    body: z.infer<typeof AskOpenBody>,
    signal: AbortSignal,
  ): Promise<AskDecision> {
    const id = randomUUID();
    // The terminal's state says nothing of a subagent's dialog.
    const own = body.agentId === "";
    const asking = own ? this.asking(terminal) : undefined;
    const shown = ASKED.has(body.tool)
      ? { ask: askOf(id, body.tool, body.input) ?? undefined }
      : {
          permit: permitOf(
            id,
            body.tool,
            body.input,
            own ? null : body.agentType || "subagent",
            body.askId,
          ),
        };
    if ((!shown.ask && !shown.permit) || signal.aborted || (body.retry && asking === false))
      return Promise.resolve(null);
    for (const w of this.waits.values())
      if (w.terminal === terminal && w.sessionId === body.sessionId && w.agentId === body.agentId)
        this.end(w.id, null, "replaced");
    const at = Date.now();
    const span = shown.permit
      ? body.askId
        ? `ask:${body.askId}`
        : `${body.sessionId}:${body.agentId}:${body.tool}:${at}`
      : undefined;
    return new Promise((settle) => {
      const wait: Wait = {
        id,
        terminal,
        sessionId: body.sessionId,
        agentId: body.agentId,
        tool: body.tool,
        input: body.input,
        ...shown,
        at,
        ...(span && { span }),
        // A retry's dialog was up before the restart: Claude leaving it ends the wait.
        seen: own && (asking === true || body.retry),
        settle,
      };
      this.waits.set(id, wait);
      this.recordSpan(wait, null);
      signal.addEventListener("abort", () => this.end(id, null, "gone"), { once: true });
      this.listeners.notify();
    });
  }

  // The page's answer: "gone" once the wait ended (answered in the terminal), "invalid" when
  // it does not fit the ask.
  answer(id: string, a: AskAnswer | PermitAnswer): "ok" | "gone" | "invalid" {
    const w = this.waits.get(id);
    if (!w) return "gone";
    const decision = decisionFor(w, a);
    if (!decision) return "invalid";
    this.end(id, decision, decision.behavior === "allow" ? "answered" : "declined");
    return "ok";
  }

  // The tool ran or failed: its waits in that session end.
  done(terminal: string, body: z.infer<typeof AskDoneBody>): void {
    for (const w of this.waits.values())
      if (
        w.terminal === terminal &&
        w.sessionId === body.sessionId &&
        w.agentId === body.agentId &&
        w.tool === body.tool
      )
        this.end(w.id, null, "done");
  }

  // Claude's state changed: a wait whose agent was seen on its dialog and left it ends. Only
  // the terminal's own agent: its state does not tell of a subagent's dialog.
  sync(): void {
    for (const w of this.waits.values()) {
      if (w.agentId) continue;
      const now = this.asking(w.terminal);
      if (now) w.seen = true;
      else if (now === false && w.seen) this.end(w.id, null, "terminal");
    }
    for (const check of [...this.leaving]) check();
  }

  // The newest question or plan of a terminal.
  of(terminal: string): Asked | undefined {
    let last: Wait | undefined;
    for (const w of this.waits.values())
      if (w.ask && w.terminal === terminal && (!last || w.at >= last.at)) last = w;
    return last?.ask;
  }

  // The permissions a terminal waits on, oldest first: its own agent's and its subagents'.
  permitsOf(terminal: string): AgentPermit[] {
    const out: AgentPermit[] = [];
    for (const w of this.waits.values())
      if (w.permit && w.terminal === terminal) out.push(w.permit);
    return out;
  }

  // The terminal whose screen shows wait `id`'s permission dialog: its own agent's, once seen
  // there. null for any other wait.
  dialogOf(id: string): string | null {
    const w = this.waits.get(id);
    return w?.permit && !w.agentId && w.seen ? w.terminal : null;
  }

  // Whether terminal `terminal`'s agent came to rest within `ms`: its dialog is gone and it
  // takes a message. A refused permission leaves the dialog up for a moment after the answer,
  // and text typed then would end with its Enter on the dialog's "Yes". false when it did not,
  // or nobody waits for it any more.
  left(terminal: string, ms: number, signal?: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const finish = (rested: boolean) => {
        clearTimeout(timer);
        this.leaving.delete(check);
        resolve(rested);
      };
      const check = () => {
        if (this.resting(terminal)) finish(true);
      };
      const timer = setTimeout(() => finish(false), ms);
      signal?.addEventListener("abort", () => finish(false), { once: true });
      this.leaving.add(check);
      check();
    });
  }

  private end(id: string, decision: AskDecision, how: Ended): void {
    const w = this.waits.get(id);
    if (!w) return;
    this.waits.delete(id);
    this.recordSpan(w, how);
    w.settle(decision);
    this.listeners.notify();
  }

  // A store that fails must not hold up the agent's answer: the measure loses one wait.
  private recordSpan(w: Wait, how: Ended | null): void {
    if (!w.span) return;
    try {
      this.record({
        harness: "claude",
        id: w.span,
        sessionId: w.sessionId,
        cwd: "",
        branch: "",
        agentId: w.agentId,
        terminalId: w.terminal,
        kind: "wait_permit",
        startedAt: new Date(w.at).toISOString(),
        endedAt: how ? new Date().toISOString() : null,
        outcome: how ?? "open",
        starter: "",
        n1: null,
        n2: null,
      });
    } catch (err) {
      logger.warn("wait_permit not stored", { terminal: w.terminal, err });
    }
  }
}

// The terminals with what their agent asks through the hook, which wins over a decision read
// from the transcript.
export const withAsks = (inner: Terminals, asks: AgentAsks): Terminals =>
  decorated(
    inner,
    (t: TerminalInfo) => {
      const ask = asks.of(t.id);
      const permits = asks.permitsOf(t.id);
      if (!ask && !permits.length) return t;
      const agent = t.agent ?? { sessionId: null, state: null };
      return { ...t, agent: { ...agent, ...(ask && { ask }), ...(permits.length && { permits }) } };
    },
    (listener) => asks.subscribe(listener),
  );
