import type { ASK_KEY_NAMES } from "../../../shared/terminals.ts";
import { mutate } from "../../api.ts";
import { bringBlocked, bringErrorText } from "./bring.ts";
import type { TerminalInfo } from "./queries.ts";

// What a send to several terminals did: who took it, and why each of the others did not.
export type Skipped = { id: string; reason: string };
export type GroupResult = { sent: string[]; skipped: Skipped[] };

// The terminals that take a prompt now, and why each other one does not. The server checks
// again on every send: this only says beforehand who will be skipped.
export function promptTargets(ts: readonly TerminalInfo[]): {
  ready: TerminalInfo[];
  skipped: Skipped[];
} {
  const ready: TerminalInfo[] = [];
  const skipped: Skipped[] = [];
  for (const t of ts) {
    const reason = bringBlocked(t, true);
    if (reason) skipped.push({ id: t.id, reason });
    else ready.push(t);
  }
  return { ready, skipped };
}

// One send per terminal, all at once; one refusal does not stop the others.
async function each(
  jobs: { id: string; run: () => Promise<unknown> }[],
  skipped: Skipped[],
): Promise<GroupResult> {
  const results = await Promise.allSettled(jobs.map((j) => j.run()));
  const sent: string[] = [];
  const failed = [...skipped];
  results.forEach((r, i) => {
    const id = jobs[i]?.id ?? "";
    if (r.status === "fulfilled") sent.push(id);
    else failed.push({ id, reason: bringErrorText(r.reason) });
  });
  return { sent, skipped: failed };
}

// A prompt to each terminal that takes one, sent with Enter through /bring: the server refuses
// a shell, a busy agent and one asking, so free text never runs as a command or answers a
// question by accident.
export function sendPrompt(ts: readonly TerminalInfo[], text: string): Promise<GroupResult> {
  const { ready, skipped } = promptTargets(ts);
  return each(
    ready.map((t) => ({
      id: t.id,
      run: () => mutate(`/api/terminals/${encodeURIComponent(t.id)}/bring`, "POST", { text }),
    })),
    skipped,
  );
}

// The server reads each terminal again before its keys go (server/features/terminals/group.ts);
// a request that fails as a whole skips every one with its reason.
async function onServer(
  path: string,
  body: { ids: string[]; [k: string]: unknown },
): Promise<GroupResult> {
  try {
    return await mutate<GroupResult>(`/api/terminals/${path}`, "POST", body);
  } catch (e) {
    const reason = bringErrorText(e);
    return { sent: [], skipped: body.ids.map((id) => ({ id, reason })) };
  }
}
// Each terminal's own interrupt, to the ones still at work.
export const interruptGroup = (ids: string[]) => onServer("interrupt", { ids });
// The ask card's keys to every Claude whose open ask is still `askKey`; never free text.
export const answerGroup = (ids: string[], askKey: string, keys: AskKey[]) =>
  onServer("answer", { ids, askKey, keys });
type AskKey = (typeof ASK_KEY_NAMES)[number];

// What a stop ends: the program in each running terminal. An ended one is skipped.
export function stopGroup(ts: readonly TerminalInfo[]): Promise<GroupResult> {
  const running = ts.filter((t) => t.state === "running");
  return each(
    running.map((t) => ({
      id: t.id,
      run: () => mutate(`/api/terminals/${encodeURIComponent(t.id)}/stop`, "POST"),
    })),
    ts.filter((t) => t.state !== "running").map((t) => ({ id: t.id, reason: "it is not running" })),
  );
}

// "Sent to 2. Skipped 1: Lead (the agent is working)."
export function groupReport(
  r: GroupResult,
  nameOf: (id: string) => string,
  done = "Sent to",
): string {
  const went = r.sent.length ? `${done} ${r.sent.length}.` : "Nothing was sent.";
  if (!r.skipped.length) return went;
  const why = r.skipped.map((s) => `${nameOf(s.id)} (${s.reason})`).join(", ");
  return `${went} Skipped ${r.skipped.length}: ${why}.`;
}
