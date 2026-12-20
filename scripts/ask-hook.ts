import { ASK_TOOLS, AskOpenResult, HookPayload } from "../shared/agent-asks.ts";

// `aos ask-hook`: the hook agentic-os adds to each Claude agent it launches
// (server/features/terminals/harness.ts). On PermissionRequest it hands what Claude asks to the
// server and waits for the page's answer: a question (AskUserQuestion), a plan (ExitPlanMode),
// or the permission to run any other tool. On PostToolUse (or its failure) of those two tools
// it tells the server the tool ran. It decides nothing itself: no answer, a failure, anything
// unexpected, and it exits 0 without output, so Claude keeps its own dialog, which shows
// meanwhile and answers just as well.

// A server restart drops the held request: sent again every RETRY_MS while the server does not
// answer, for at most UNREACHABLE_MS in a row (a restart takes seconds; a stopped app, longer).
export const RETRY_MS = 2_000;
export const UNREACHABLE_MS = 60_000;
// Claude kills the hook at its own timeout (3600 s, harness.ts); the request lasts as long.
const HOLD_MS = 3_600_000;

type Api = (method: string, path: string, body?: unknown, waitMs?: number) => Promise<unknown>;

export type HookDeps = {
  api: Api;
  // Whether a failed call never reached the server.
  unreachable: (err: unknown) => boolean;
  out: (s: string) => void;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
  id?: () => string;
};

const ASKED = new Set<string>(ASK_TOOLS);

export async function askHook(stdin: string, agent: string | undefined, deps: HookDeps) {
  const {
    api,
    unreachable,
    out,
    sleep = Bun.sleep,
    now = Date.now,
    id = () => crypto.randomUUID(),
  } = deps;
  if (!agent) return;
  let raw: unknown;
  try {
    raw = JSON.parse(stdin);
  } catch {
    return;
  }
  const p = HookPayload.safeParse(raw);
  if (!p.success) return;
  const { hook_event_name: event, session_id: sessionId, tool_name: tool, agent_id } = p.data;
  const who = { sessionId, agentId: agent_id ?? "", tool };
  if (event === "PostToolUse" || event === "PostToolUseFailure") {
    // Only a question or a plan is closed this way; a permission's wait ends with its dialog.
    if (ASKED.has(tool)) await api("POST", "/api/agent-asks/done", who).catch(() => {});
    return;
  }
  if (event !== "PermissionRequest") return;
  const open = {
    ...who,
    ...(p.data.agent_type && { agentType: p.data.agent_type }),
    input: p.data.tool_input,
    // A permission names this run, so the page knows it across the retries below. A question
    // or a plan is known by what it asks, and goes as it always did.
    ...(!ASKED.has(tool) && { askId: id() }),
  };
  let retry = false;
  let down: number | null = null;
  for (;;) {
    const sent = now();
    try {
      const res = AskOpenResult.safeParse(
        await api("POST", "/api/agent-asks", { ...open, retry }, HOLD_MS),
      );
      const decision = res.success ? res.data.decision : null;
      if (decision) out(JSON.stringify({ hookSpecificOutput: { hookEventName: event, decision } }));
      return;
    } catch (err) {
      if (!unreachable(err)) return;
      // A request that was held, then dropped: the server was up until now.
      if (now() - sent >= RETRY_MS) down = null;
      down ??= now();
      if (now() - down >= UNREACHABLE_MS) return;
      retry = true;
      await sleep(RETRY_MS);
    }
  }
}
