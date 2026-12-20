import type { TerminalKind } from "../../../server/features/terminals/contract.ts";
import { type CrewSummary, roomTile } from "../../../shared/crews.ts";
import { isOpen } from "../../../shared/host-contract.ts";
import { failedCode } from "../../../shared/terminals.ts";
import { plural, t as tr } from "../../i18n.ts";
import { createStore, useStore } from "../../store.ts";
import type { JobSummary } from "../projects/env-jobs.ts";
import { jobTile } from "../terminals/grid-state.ts";
import { subagentAsks } from "../terminals/panel.tsx";
import {
  ENV_ACTION_LABEL,
  shortPath,
  type TerminalInfo,
  terminalLabel,
} from "../terminals/queries.ts";

// What needs the user to go on: an agent that asks or finished its turn, a terminal that ended,
// an env command that finished, a crew whose cards or @user posts wait. Each shows as a card, chimes, and reaches the system's
// notifications when the app is not in front. One per terminal or job: a newer one replaces it.

export type AlertKind = "asks" | "turn" | "ended" | "job_ok" | "job_failed" | "crew";
export type Alert = {
  key: string;
  kind: AlertKind;
  tone: "warn" | "bad" | "ok";
  title: string;
  detail: string;
  // The tile "Go" opens, or null when there is none to open.
  tile: string | null;
  // The terminal it is about, whose own signals (the blinking ring) go with it.
  terminal: string | null;
  // Whose colour its dot takes.
  harness: TerminalKind | "room";
  // Shown again after the page reloaded: it already chimed and notified once.
  quiet?: true;
};

const failed = (error: string | null | undefined) =>
  error ? tr("failed: {error}", { error }) : tr("failed");

// A crew's agent has no tile: its alert opens the crew's room (`crew`), which shows it.
export function terminalAlert(t: TerminalInfo, crew: string | null = null): Alert {
  const base = {
    key: `terminal:${t.id}`,
    title: `${terminalLabel(t)} · ${shortPath(t.cwd)}`,
    tile: crew ? roomTile(crew) : t.id,
    terminal: t.id,
    harness: t.harness,
  };
  if (!isOpen(t.state)) {
    const bad = t.state !== "exited" || failedCode(t.exitCode);
    return {
      ...base,
      kind: "ended",
      tone: bad ? "bad" : "warn",
      detail:
        t.state === "lost"
          ? tr("was lost")
          : t.state === "failed"
            ? failed(t.error)
            : failedCode(t.exitCode)
              ? tr("finished with code {code}", { code: String(t.exitCode) })
              : tr("finished"),
    };
  }
  // Through the hook, while the agent works on: one of its subagents waits for leave.
  if (subagentAsks(t))
    return { ...base, kind: "asks", tone: "warn", detail: tr("has a subagent asking permission") };
  // Its own, also before its state says so.
  if (t.agent?.asks === "permission" || (!t.agent?.asks && t.agent?.permits?.length))
    return { ...base, kind: "asks", tone: "warn", detail: tr("asks permission to continue") };
  if (t.agent?.asks)
    return { ...base, kind: "asks", tone: "warn", detail: tr("is asking you something") };
  return { ...base, kind: "turn", tone: "warn", detail: tr("finished its turn") };
}

export function jobAlert(j: JobSummary): Alert {
  const what = `${ENV_ACTION_LABEL[j.action]}${j.env ? ` ${j.env}` : ""}`;
  const ok = j.state === "ok";
  return {
    key: `job:${j.id}`,
    kind: ok ? "job_ok" : "job_failed",
    tone: ok ? "ok" : "bad",
    title: what,
    detail: ok ? tr("done") : failed(j.error),
    tile: j.env ? jobTile(j.env) : null,
    terminal: null,
    harness: "env",
  };
}

// "2 decisions · 1 mention wait for you": cards and @user posts named apart.
export function crewWaitText(c: Pick<CrewSummary, "waiting" | "mentions">) {
  const mentions = c.mentions ?? 0;
  const decisions = c.waiting - mentions;
  const parts = [
    decisions > 0 && plural(decisions, { one: "{n} decision", other: "{n} decisions" }),
    mentions > 0 && plural(mentions, { one: "{n} mention", other: "{n} mentions" }),
  ].filter(Boolean);
  const what = parts.join(" · ");
  return c.waiting === 1
    ? tr("{what} waits for you", { what })
    : tr("{what} wait for you", { what });
}

export function crewAlert(c: CrewSummary): Alert {
  return {
    key: `crew:${c.id}`,
    kind: "crew",
    tone: "warn",
    title: c.name,
    detail: crewWaitText(c),
    tile: roomTile(c.id),
    terminal: null,
    harness: "room",
  };
}

// How the crews changed since the last read: `loud` waits on more than before (the first read
// is quiet: a reload already chimed), `quiet` changed its count otherwise, `gone` waits on
// nothing now or left the list.
export function crewChanges(before: ReadonlyMap<string, number> | null, now: CrewSummary[]) {
  const live = new Set(now.map((c) => c.id));
  const waits = now.filter((c) => c.waiting > 0 && c.waiting !== before?.get(c.id));
  const grew = (c: CrewSummary) => before !== null && c.waiting > (before.get(c.id) ?? 0);
  return {
    loud: waits.filter(grew),
    quiet: waits.filter((c) => !grew(c)),
    gone: [
      ...now.filter((c) => c.waiting === 0).map((c) => c.id),
      ...[...(before?.keys() ?? [])].filter((id) => !live.has(id)),
    ].map((id) => `crew:${id}`),
  };
}

// The jobs that just finished. The first read is silent; a job seen for the first time already
// finished started and ended between two reads, so it counts.
export function newlyFinished(
  before: ReadonlyMap<string, JobSummary["state"]> | null,
  now: JobSummary[],
): JobSummary[] {
  if (!before) return [];
  return now.filter((j) => j.state !== "running" && before.get(j.id) !== j.state);
}

// Read and watched directly by the tests; views use `useAlerts`.
export const alerts = createStore<readonly Alert[]>([]);

// Newest first; one replaces an older one with its key.
export function raise(add: Alert[]) {
  if (add.length === 0) return;
  const keys = new Set(add.map((a) => a.key));
  alerts.update((now) => [...add, ...now.filter((a) => !keys.has(a.key))]);
}

export const restore = (add: Alert[]) => raise(add.map((a) => ({ ...a, quiet: true })));

// Updates alerts where they stand, quietly: a crew whose count dropped keeps its place in Next
// instead of jumping ahead of older asks. One not in the list joins at the end.
export function replace(change: Alert[]) {
  if (change.length === 0) return;
  const by = new Map(change.map((a): [string, Alert] => [a.key, { ...a, quiet: true }]));
  alerts.update((now) => {
    const known = new Set(now.map((a) => a.key));
    return [
      ...now.map((a) => by.get(a.key) ?? a),
      ...[...by.values()].filter((a) => !known.has(a.key)),
    ];
  });
}

export function dismiss(key: string) {
  alerts.update((now) => (now.some((a) => a.key === key) ? now.filter((a) => a.key !== key) : now));
}

// The terminal's own alert goes once the user looks at it, or it no longer waits.
export function dismissTerminals(keep: (id: string) => boolean) {
  alerts.update((now) => {
    const next = now.filter((a) => a.terminal === null || keep(a.terminal));
    return next.length === now.length ? now : next;
  });
}

export const useAlerts = () => useStore(alerts);
