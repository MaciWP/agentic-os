import type { MachineStatus } from "../../../server/machines.ts";
import type { Connection } from "../../../shared/contracts.ts";
import type { TelemetryHealthOn } from "../../../shared/telemetry-health.ts";
import { t as tx } from "../../i18n.ts";

export type Tone = "warn" | "bad" | undefined;

// How late the event loop runs before the page says so. ponytail: two fixed guesses, since
// `health()` judges neither; set them from a week of readings when one of them is wrong.
export const LOOP_WARN_MS = 100;
export const LOOP_BAD_MS = 500;

export const loopTone = (p99: number): Tone =>
  p99 >= LOOP_BAD_MS ? "bad" : p99 >= LOOP_WARN_MS ? "warn" : undefined;

// A slower call is told in amber only past a 200 % rise; a smaller one reads in the secondary
// ink, so the colour points at the few that matter.
export const LOUD_CHANGE = 2;
export const loudChange = (base: number, now: number): boolean =>
  base > 0 && now / base - 1 > LOUD_CHANGE;

// The CLI's own verdict: a file that will settle over its budget cuts the oldest evidence first.
export const spaceTone = ({ steady, budget }: TelemetryHealthOn["space"]): Tone =>
  steady !== null && steady > budget ? "warn" : undefined;

export type SeriesTotals = {
  requests: number;
  errors: number;
  // The worst step's p95; null when no step had a request.
  peak: number | null;
  // Steps the server was not running.
  down: number;
};

export function totalsOf(series: TelemetryHealthOn["series"]): SeriesTotals {
  const t: SeriesTotals = { requests: 0, errors: 0, peak: null, down: 0 };
  for (const p of series) {
    if (p.requests === null) t.down++;
    t.requests += p.requests ?? 0;
    t.errors += p.errors ?? 0;
    if (p.p95 !== null) t.peak = Math.max(t.peak ?? 0, p.p95);
  }
  return t;
}

export type ProviderState = "ok" | "warn" | "bad" | "idle";
export type ProviderRow = {
  id: string;
  name: string;
  state: ProviderState;
  // What the state is in words: colour is never the only signal.
  word: string;
  detail: string;
  // The name and the detail come from the server (an account, a machine, an error), not from
  // the interface: shown as they are, never translated.
  data: boolean;
};

const CONNECTION_NAME: Record<Connection["provider"], string> = {
  atlassian: "Jira",
  github: "GitHub",
  google: "Google",
};

const CONNECTION_STATE: Record<Connection["status"], [ProviderState, string]> = {
  connected: ["ok", tx("Connected")],
  error: ["bad", tx("Error")],
  missing_credentials: ["warn", tx("Missing credentials")],
  not_connected: ["idle", tx("Not connected")],
};

// Each provider the app talks to, from the queries the rest of the app already runs. An
// unread source is left out, never shown as healthy.
export function providerRows(input: {
  connections?: Connection[];
  machines?: MachineStatus[];
  hostStale?: boolean;
}): ProviderRow[] {
  const rows: ProviderRow[] = [];
  for (const c of input.connections ?? []) {
    const [state, word] = CONNECTION_STATE[c.status];
    rows.push({
      id: c.provider,
      name: CONNECTION_NAME[c.provider],
      state,
      word,
      detail: c.detail ?? c.account ?? "",
      data: true,
    });
  }
  for (const m of input.machines ?? [])
    rows.push({
      id: `machine:${m.id}`,
      name: m.label,
      state: m.online ? "ok" : "bad",
      word: m.online ? tx("Online") : tx("Offline"),
      detail: m.online ? (m.ms === null ? "" : `${m.ms} ms`) : (m.error ?? ""),
      data: true,
    });
  if (input.hostStale !== undefined)
    rows.push({
      id: "pty-host",
      name: tx("Terminal host"),
      state: input.hostStale ? "warn" : "ok",
      word: input.hostStale ? tx("Old code") : tx("Current"),
      detail: input.hostStale ? tx("Restart everything to load the new code") : "",
      data: false,
    });
  return rows;
}

// What the strip counts as down: a provider that errors and a machine that does not answer.
export const downCount = (rows: ProviderRow[]) => rows.filter((r) => r.state === "bad").length;
