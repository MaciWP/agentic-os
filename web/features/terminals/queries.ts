import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import type { TerminalInfo, TerminalKind } from "../../../server/features/terminals/contract.ts";
import type { Harness } from "../../../server/features/terminals/harness.ts";
import type { EnvAction } from "../../../shared/envs.ts";
import { AGENT_HARNESSES, type Effort, LOCAL_MODEL } from "../../../shared/harness-capabilities.ts";
import type { TerminalKey } from "../../../shared/terminals.ts";
import { ApiError, api, hubApi, mutate, unwrap } from "../../api.ts";
import { t as tr } from "../../i18n.ts";
import { currentMachine } from "../../machine.ts";
import { pollEvery } from "../../poll.ts";
import { storageFamily } from "../../storage.ts";
import { createStore } from "../../store.ts";
import { errorText } from "../../ui.tsx";
import { deckSearch, readDecks } from "./decks.ts";
import { useDeck } from "./place.ts";

export type { EnvAction, Harness, TerminalInfo };

// What a terminal is sent (`POST /api/terminals/:id/send`, SendBody in server/.../bodies.ts):
// text, named keys, Enter or an interrupt; with `expectedStartedAt`, only to the run that
// started then.
export type SendInput = {
  text?: string;
  keys?: TerminalKey[];
  enter?: boolean;
  interrupt?: boolean;
  expectedStartedAt?: string;
};
export const sendTo = (id: string, body: SendInput) =>
  mutate(`/api/terminals/${encodeURIComponent(id)}/send`, "POST", body);

export const HARNESSES: Harness[] = ["shell", ...AGENT_HARNESSES];

export const HARNESS_LABEL: Record<TerminalKind, string> = {
  shell: "Shell",
  claude: "Claude",
  codex: "Codex",
  grok: "Grok",
  agy: "Antigravity",
  freehand: "FreeHand",
  env: tr("Environment"),
};

// What an env command is called wherever it shows: its button on an env, and its terminal.
export const ENV_ACTION_LABEL: Record<EnvAction | "create", string> = {
  create: tr("Create environment"),
  start: tr("Start"),
  stop: tr("Stop"),
  update: tr("Update"),
  remove: tr("Delete environment"),
  logs: tr("Logs"),
  doctor: tr("Diagnosis"),
};

// What runs in it: an env command's terminal goes by its command; the others by their harness.
// A Claude terminal whose model runs on the PC's engine (server/features/ai).
export const LOCAL_LABEL = tr("Local Claude");
// The same, launched outside the sandbox from the tree's menu: said wherever it is named.
export const LOCAL_FREE_LABEL = tr("Local Claude, no sandbox");

export const kindLabel = (t: TerminalInfo) =>
  t.harness === "env" && t.action
    ? ENV_ACTION_LABEL[t.action]
    : t.model === LOCAL_MODEL
      ? t.unsandboxed
        ? LOCAL_FREE_LABEL
        : LOCAL_LABEL
      : HARNESS_LABEL[t.harness];

// Whether the harness's mark alone says what runs (the tile header's pill): the agents
// and a shell, not a local Claude (Claude's mark too) nor an env command (one folder for seven).
export const markSays = (t: TerminalInfo) =>
  t.harness !== "env" && kindLabel(t) === HARNESS_LABEL[t.harness];

// The user's name for it when there is one, which tells two shells of one repo apart.
export const terminalLabel = (t: TerminalInfo) => t.name ?? kindLabel(t);

// The last two folders of a path: enough to tell two checkouts apart.
export const shortPath = (path: string) =>
  path.split("/").filter(Boolean).slice(-2).join("/") || path;

const terminalsOptions = {
  queryKey: ["terminals"],
  queryFn: async () => unwrap(await api.api.terminals.$get()),
  // Read again when the server says the list changed (web/events.ts), never polled.
  staleTime: Number.POSITIVE_INFINITY,
};

export function useTerminals() {
  return useQuery(terminalsOptions);
}

// The hub's own terminals whatever machine the tab works on, for the fleet's Mac card. A tab on
// a worker hears that worker's events, not the hub's, so this one is polled.
export const hubTerminalsOptions =
  currentMachine === ""
    ? terminalsOptions
    : {
        queryKey: ["terminals", "hub"],
        queryFn: async () => unwrap(await hubApi.api.terminals.$get()),
        refetchInterval: pollEvery(15_000),
      };

// What the agent starts on: the server builds the prompt from these ids, never from text.
export type LaunchFor = {
  ticket?: string;
  review?: { repo: string; number: number };
  savedPrompt?: string;
  // A model id and an effort the CLI gets as flags; none keeps the CLI's own default.
  model?: string;
  effort?: Effort;
  // Claude only: a new session in Code Mode.
  codeMode?: boolean;
  // The local model only: started outside the sandbox.
  unsandboxed?: true;
};

// A launch not yet confirmed, per tab, under the button's own key: a retry reuses its id.
export const pendingLaunches = storageFamily("aos.launch:", {
  schema: z.string(),
  fallback: "",
  area: "session",
});
// The same ids in memory, for when the browser cannot keep them.
const launchIds = createStore<Readonly<Record<string, string>>>({});
// Tells LaunchRecovery to read the pending launches again (no window in unit tests).
const announce = () => globalThis.window?.dispatchEvent(new Event("aos:launch-pending"));
export function forgetLaunch(key: string) {
  launchIds.update(({ [key]: _, ...rest }) => rest);
  pendingLaunches.remove(key);
  announce();
}
export async function createTerminal(
  harness: Harness,
  location: string,
  launchFor: LaunchFor = {},
) {
  const key = JSON.stringify({ harness, location, ...launchFor });
  const requestId = launchIds.get()[key] || pendingLaunches.get(key) || crypto.randomUUID();
  launchIds.update((ids) => ({ ...ids, [key]: requestId }));
  pendingLaunches.set(key, requestId);
  try {
    const result = await mutate<{ terminal: TerminalInfo }>("/api/terminals", "POST", {
      harness,
      location,
      ...launchFor,
      requestId,
    });
    forgetLaunch(key);
    return result;
  } catch (error) {
    // A refusal started nothing, so the next click is a new request. Anything else may have
    // launched: the id stays for the same retry.
    if (error instanceof ApiError && error.code === "launch_rejected") forgetLaunch(key);
    else announce();
    throw error;
  }
}

export const createEnv = (name: string, repos: string[], branch: string) =>
  mutate<{ terminal: TerminalInfo }>("/api/envs", "POST", { name, repos, branch });

// One of the env provider's commands, in a visible terminal. `name` for the ones that act on
// one env; `confirm` is the env's name, typed for remove.
export const runEnv = (action: EnvAction, name?: string, confirm?: string) =>
  mutate<{ terminal: TerminalInfo }>("/api/envs/run", "POST", {
    action,
    ...(name && { name }),
    ...(confirm !== undefined && { confirm }),
  });

// Not polled: listing shells out to the env provider's CLI.
export function useEnvs() {
  return useQuery({
    queryKey: ["envs"],
    queryFn: async () => unwrap(await api.api.envs.$get()),
    staleTime: 30_000,
  });
}

export const attachToken = (id: string) =>
  mutate<{ token: string }>(`/api/terminals/${encodeURIComponent(id)}/attach`, "POST");

// "code-mode" is a restart into a new Claude session with Code Mode on.
export type TerminalAction = "stop" | "hibernate" | "restart" | "code-mode" | "remove";
export function terminalAction(id: string, action: TerminalAction) {
  const at = `/api/terminals/${encodeURIComponent(id)}`;
  if (action === "remove") return mutate(at, "DELETE");
  if (action === "code-mode") return mutate(`${at}/restart`, "POST", { codeMode: true });
  return mutate(`${at}/${action}`, "POST");
}

const Removed = z.object({ removed: z.boolean() });
// Closes a terminal for good: stops it when it runs, then frees it once its process is gone. The
// server will not free a running terminal (`removed: false`), so the removal is asked again until
// the stop lands, for `wait` ms at most. One already gone counts as closed. `sleep` is a
// parameter so a test does not wait.
export async function closeTerminal(
  id: string,
  running: boolean,
  {
    wait = 10_000,
    every = 250,
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  } = {},
): Promise<void> {
  const at = `/api/terminals/${encodeURIComponent(id)}`;
  try {
    if (running) await mutate(`${at}/stop`, "POST");
    for (let waited = 0; ; waited += every) {
      if (Removed.parse(await mutate(at, "DELETE")).removed) return;
      if (waited >= wait) throw new Error(tr("it did not stop"));
      await sleep(every);
    }
  } catch (err) {
    if (err instanceof ApiError && err.code === "not_found") return;
    throw err;
  }
}

export function useCloseTerminal() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, running }: { id: string; running: boolean }) => closeTerminal(id, running),
    onSettled: () => client.invalidateQueries({ queryKey: ["terminals"] }),
  });
}

export function useTerminalAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: TerminalAction }) =>
      terminalAction(id, action),
    onSettled: () => client.invalidateQueries({ queryKey: ["terminals"] }),
  });
}

// Reopens a terminal the PTY host lost, with its own id, so this window attaches again.
export function useResumeTerminal() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      mutate<{ terminal: TerminalInfo }>(`/api/terminals/${encodeURIComponent(id)}/resume`, "POST"),
    onSettled: () => client.invalidateQueries({ queryKey: ["terminals"] }),
  });
}

// Sets the terminal's name; an empty one clears it.
export function useRenameTerminal() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      mutate<{ name: string | null }>(`/api/terminals/${encodeURIComponent(id)}/name`, "POST", {
        name,
      }),
    onSettled: () => client.invalidateQueries({ queryKey: ["terminals"] }),
  });
}

// Opens the terminal's folder in the editor the profile names; the server picks the path.
export function useOpenFolder() {
  return useMutation({
    mutationFn: (id: string) =>
      mutate<{ opened: true }>(`/api/terminals/${encodeURIComponent(id)}/open-folder`, "POST"),
  });
}

// A path the terminal's output points at, opened on the Mac; the server resolves it against the
// terminal's folder and only reveals what could run.
export const openTerminalPath = (id: string, target: string) =>
  mutate<{ revealed: boolean }>(`/api/terminals/${encodeURIComponent(id)}/open-path`, "POST", {
    target,
  });

const POPUP = "popup,width=1040,height=700";

// Reuses the window already showing this terminal, if there is one.
export const openTerminalWindow = (id: string) =>
  window.open(`/terminal/${encodeURIComponent(id)}`, `aos-terminal-${id}`, POPUP);

// The node of the projects tree a terminal shows under: an env command runs in the envs root
// and belongs to the env it acts on.
export const nodeKey = (t: TerminalInfo) =>
  t.harness === "env" && t.env ? `env:${t.env}` : t.location;

// Starts a terminal and shows it as a tile in the Deck, from any page, or hands it to
// `onStarted` instead. One launch at a time per form.
export function useLaunch(onStarted?: (terminal: TerminalInfo) => void) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const deck = useDeck();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // True once the terminal started.
  async function launch(start: () => Promise<{ terminal: TerminalInfo }>): Promise<boolean> {
    if (pending) return false;
    setPending(true);
    setError(null);
    const origin = deck?.id ?? readDecks().activeId;
    try {
      const { terminal } = await start();
      if (onStarted) onStarted(terminal);
      else if (deck) deck.open(terminal);
      else
        void navigate({ to: "/terminals", search: deckSearch({ deck: origin, t: terminal.id }) });
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setPending(false);
      await client.invalidateQueries({ queryKey: ["terminals"] });
    }
  }
  return { launch, pending, error };
}
