import type { Database } from "bun:sqlite";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { httpsPort } from "../shared/access.ts";
import { AgentHarness } from "../shared/coordination.ts";
import { CONVERSATION, MAX_CREW_RUNNING, MAX_RUNNING } from "../shared/terminals.ts";
import { cached } from "./cache.ts";
import { APP_ROOT, type Config, DATA_DIR, loadConfig } from "./config.ts";
import { errorMessage } from "./error-message.ts";
import { AgentAsks, atRest, onDialog, withAsks } from "./features/agents/asks.ts";
import { terminalConversation } from "./features/agents/conversation.ts";
import { claudeTranscript } from "./features/agents/doing.ts";
import { AgentTracker, withAgents } from "./features/agents/state.ts";
import { AiEngine, aiPaths } from "./features/ai/engine.ts";
import { AttachmentStore, attachmentRoot } from "./features/attachments/store.ts";
import { codexQueue, Messenger } from "./features/coordination/messages.ts";
import { hubMessages, POLL_MS, workerRemote } from "./features/coordination/remote.ts";
import { CoordinationStore } from "./features/coordination/store.ts";
import { Crews } from "./features/crews/service.ts";
import { CrewStore } from "./features/crews/store.ts";
import { EnvJobs } from "./features/envs/jobs.ts";
import { listEnvs } from "./features/envs/provider.ts";
import { EventBus } from "./features/events/bus.ts";
import { GitError, runGit } from "./features/git/run.ts";
import { updateRepos } from "./features/git/sync.ts";
import { type GithubClient, githubClient } from "./features/github/prs.ts";
import type { Captured } from "./features/images/capture.ts";
import { ClipboardWatch, type WatchState } from "./features/images/clipboard-watch.ts";
import { CaptureHotkey } from "./features/images/hotkey.ts";
import { imageStore } from "./features/images/sources.ts";
import type { ImageStore } from "./features/images/store.ts";
import { type JiraClient, jiraClient } from "./features/jira/client.ts";
import { boardLoader, teamLoader, ticketLoader } from "./features/jira/routes.ts";
import { Kickoffs } from "./features/kickoff/run.ts";
import { EPISODES_FILE } from "./features/machine/episodes.ts";
import { MemoryGuard } from "./features/machine/guard.ts";
import { memoryLevel } from "./features/machine/level.ts";
import {
  MachineSampler,
  machineRoots,
  macNotification,
  STALE_MS,
} from "./features/machine/sampler.ts";
import { seedSortPrompts } from "./features/mail/prompt.ts";
import { ProposalStore } from "./features/mail/store.ts";
import { MeetingStore } from "./features/meetings/store.ts";
import { seedMiner } from "./features/memory/miner-prompt.ts";
import { memorySources, type SourceRoots } from "./features/memory/sources.ts";
import { MemoryStore } from "./features/memory/store.ts";
import { ObjectiveStore, withObjectives } from "./features/objectives/store.ts";
import { envCache, reloadEnvs, scanCache, watchEnded } from "./features/projects/routes.ts";
import { type SessionSources, userSessionSources } from "./features/sessions/scan.ts";
import { AWAKE_ENV, KeepAwake, sleepRisk } from "./features/system/keep-awake.ts";
import { appContext, listOrphans, psProcs, systemOrphanEnv } from "./features/system/orphans.ts";
import type { HostInfo } from "./features/system/system.ts";
import { applyBundle, appVersion, packBundle, UPDATES_ENV } from "./features/system/update.ts";
import { capped } from "./features/terminals/capacity.ts";
import type { Terminals } from "./features/terminals/contract.ts";
import { decorated } from "./features/terminals/decorated.ts";
import { Drafts } from "./features/terminals/drafts.ts";
import { loadLoginEnv, loginEnvLoader } from "./features/terminals/env.ts";
import { Hibernator, SHELLS, waking } from "./features/terminals/hibernate.ts";
import { HostClient } from "./features/terminals/host-client.ts";
import { withModels } from "./features/terminals/models.ts";
import { AttachTokens } from "./features/terminals/ws-guard.ts";
import { CALL_LEAD_MS } from "./features/transcripts/calls.ts";
import { livePorts, missingPieces } from "./features/transcripts/live.ts";
import { placeInSystem, Review } from "./features/transcripts/review.ts";
import { Transcripts } from "./features/transcripts/runner.ts";
import { TranscriptStore } from "./features/transcripts/store.ts";
import { grokUsageCli } from "./features/usage/grok.ts";
import { type Ingest, USAGE_EVERY_MS, UsageIngest, upsertSpans } from "./features/usage/ingest.ts";
import { WorkerIngest } from "./features/usage/ingest-worker.ts";
import {
  claudeAsk,
  EffortJudge,
  JUDGE_CHECK_MS,
  type JudgeAsk,
  JudgeStore,
} from "./features/usage/judge.ts";
import { planReaders, samplePlans } from "./features/usage/plan-samples.ts";
import { sessionsUsage } from "./features/usage/report.ts";
import { AgentSummaries, SUMMARY_HOW } from "./features/usage/summary.ts";
import type { UsageLine } from "./features/usage/types.ts";
import { VoiceEngine } from "./features/voice/engine.ts";
import { glossary } from "./features/voice/normalize.ts";
import { WorkboardStore } from "./features/workboard/store.ts";
import { NotesStore } from "./features/workspace/notes.ts";
import { WorkspaceStore } from "./features/workspace/store.ts";
import { footprintKb } from "./footprint.ts";
import { hostPaths, isHostPid, readHostFile } from "./host/files.ts";
import { connectHost, hostBuild, hostPidFrom } from "./host/launch.ts";
import { Lifecycle } from "./lifecycle.ts";
import { log, makePrivate, rotate } from "./log.ts";
import { machineTokens } from "./machine-tokens.ts";
import type { MachineOptions } from "./machines.ts";
import { Restarter, rebuildWeb, startupProblem, stopHost, supervisedBy } from "./restart.ts";
import { run } from "./run.ts";
import { keepRoute, peerReader, ROUTE_CHECK_MS, tailscaleBin, tailscaleExec } from "./tailscale.ts";

// What the server is built from. The four first are required; every other one is built by
// `wire` when it is left out, so a test passes only the fakes it needs.
export type Deps = {
  config: Config;
  db: Database;
  terminals: Terminals;
  tokens: AttachTokens;
  memoryRoots?: SourceRoots;
  memory?: MemoryStore;
  jira?: JiraClient;
  github?: GithubClient;
  // Where external sessions are scanned from; the user's home by default.
  sessions?: SessionSources;
  // Where pasted images are kept; data/pastes by default.
  pastesDir?: string;
  // The image history; by default the pasted images and the screenshots folder.
  images?: ImageStore;
  // Files attached to terminals; by default a cache folder keyed by the data dir.
  attachments?: AttachmentStore;
  // "Capture": the OS's selection on screen; tests answer for it.
  capture?: () => Promise<Captured>;
  // Runs `open` for a path a terminal points at (terminals/open-path.ts); tests record the argv.
  opener?: (argv: string[]) => unknown;
  // "Add repo": the config file it writes; tests give their own.
  configPath?: string;
  // The clipboard watcher's state, shown in the history; off when absent.
  clipboard?: () => WatchState;
  // ⌃⌘4's resident helper; absent in tests, so none starts one.
  hotkey?: CaptureHotkey;
  // Reads the harness transcripts into the usage tables; the server runs it on a timer.
  usage?: Ingest;
  // The effort judge's one call to Sonnet; only the real server has one, so no test spends.
  judgeAsk?: JudgeAsk;
  // «Summarize»'s call to a cheap Claude model; only the real server has one, as with the judge.
  summaryAsk?: JudgeAsk;
  envJobs?: EnvJobs;
  // The PTY host and the sleep guard, for the top bar's system indicator. The server
  // wires them; tests leave them out, so no unit test starts caffeinate.
  hostInfo?: () => Promise<HostInfo | null>;
  keepAwake?: KeepAwake;
  // The Mac's memory pressure, for the top bar; `build` sets it from the machine sampler.
  memoryLevel?: () => "ok" | "warn" | "critical";
  // What the memory guard holds paused, and its way back; absent where the guard does not run.
  memoryGuard?: Pick<MemoryGuard, "paused" | "resume">;
  // The rollout file a Codex terminal writes (the agent tracker knows it); null before it has one.
  rollout?: (terminalId: string) => string | null;
  // What each terminal works on; the real server shares it with the agent tracker.
  objectives?: ObjectiveStore;
  // What Claude agents ask through their hook; the real server's reads the agent tracker.
  asks?: AgentAsks;
  // Dictation; absent when config.json names no speech model.
  voice?: VoiceEngine;
  // Meeting recordings and their transcripts; by default the real helper, models and clock.
  transcripts?: Transcripts;
  // Where dictations are kept for the real-voice test set, when `voice.evalCapture` is on.
  voiceEvalDir?: string;
  // The local model for Claude terminals; only on the machine whose config has ai.engine.
  ai?: AiEngine;
  // "Restart" in the system indicator; only the real server, under its supervisor, has one.
  restart?: Restarter;
  // A worker's "Update" from the hub: where its pairing is kept, and how a bundle lands.
  update?: WorkerUpdate;
  // The hub's side of it: its code and each worker's pairing token.
  machineCode?: Pick<MachineOptions, "code" | "tokens" | "peer" | "onChange">;
  // What `GET /api/system/logs` shows: the server's, the PTY host's and the Windows launcher's.
  logs?: string[];
};

export type WorkerUpdate = {
  dataDir: string;
  apply: (bundle: Uint8Array, version: string) => Promise<string | null>;
};

// How often the server itself checks the lists nothing tells it about, while a dashboard
// is open.
const TICKETS_EVERY_MS = 5 * 60_000;
const LOG_MAX_BYTES = 10 * 1024 * 1024;
const LOG_ROTATE_EVERY_MS = 10 * 60_000;
// How often crews' claimed queue items are checked for a quiet member (Crews.nudgeStale), and
// their budgets (Crews.checkBudgets).
const STALE_CHECK_MS = 60_000;

// The one place the server's services are built and their background work is listed (the PTY
// host has server/host/main.ts). Features receive them and never build their own;
// server/composition.test.ts holds that. A service already in `deps` is kept, so a test passes
// only the fakes it needs.
function build(deps: Deps) {
  const { config, db } = deps;
  const objectives = deps.objectives ?? new ObjectiveStore(db);
  const asks = deps.asks ?? new AgentAsks();
  const memoryRoots = deps.memoryRoots ?? {
    home: homedir(),
    dataDir: DATA_DIR,
    repos: config.repos,
  };
  const workboard = new WorkboardStore(join(memoryRoots.dataDir, "workboard-sessions.json"));
  // Each terminal with its workboard plan; a publish is a terminals change. Composed here
  // because terminals already reads workboard (the actor), so workboard cannot import back.
  const all = decorated(
    // `coordination` is built below, before any terminal wakes.
    waking(withAsks(withObjectives(deps.terminals, objectives), asks), (owner, from, to) =>
      coordination.adopt(owner, from, to),
    ),
    (t) => ({ ...t, plan: workboard.plan(t) }),
    (listener) => workboard.subscribe(listener),
  );
  // Two pools of running terminals: the crews launch from theirs, every other launch from the
  // user's (shared/terminals.ts). Crews is built below, before any launch.
  // A crew terminal counts as the crews' from its start: until its slot records it, it is in
  // `crewStarted`, and leaves it once the slot has it. ponytail: one whose slot went before it
  // started stays in the set (a few bytes, its terminal deleted); prune by the host's list if
  // the set ever grows.
  const crewStarted = new Set<string>();
  const crewIds = () => {
    const ids = crews.terminalIds();
    for (const id of crewStarted) if (ids.has(id)) crewStarted.delete(id);
    return new Set([...ids, ...crewStarted]);
  };
  const terminals = capped(
    all,
    MAX_RUNNING,
    () => {
      const ids = crewIds();
      return (t) => !ids.has(t.id);
    },
    "terminals",
  );
  const crewTerminals = capped(
    all,
    MAX_CREW_RUNNING,
    () => {
      const ids = crewIds();
      return (t) => ids.has(t.id);
    },
    "crew terminals",
    crewStarted,
  );
  const jira = deps.jira ?? jiraClient(db);
  const github = deps.github ?? githubClient(config, { onChange: () => bus.publish("prs") });
  const memory =
    deps.memory ?? new MemoryStore(db, memorySources(memoryRoots), memoryRoots.dataDir);
  const envJobs = deps.envJobs ?? new EnvJobs({ config, terminals });
  const tickets = ticketLoader({ config, jira });
  const bus = new EventBus([
    {
      topic: "prs",
      everyMs: 60_000,
      // The inbox reloads itself behind a read past its TTL and pushes what changed.
      load: () => (config.providers.github ? github.list() : Promise.resolve(null)),
    },
    {
      topic: "tickets",
      everyMs: TICKETS_EVERY_MS,
      load: ({ baseline }) => tickets.get({ fresh: !baseline }),
    },
  ]);
  const coordination = new CoordinationStore(db, () => bus.publish("coordination"));
  // Messages to `agent@machine`: the hub hands them over and collects replies; a worker holds
  // them for the hub (features/coordination/remote.ts).
  const mail =
    config.role === "hub" && config.machines.length > 0
      ? hubMessages({ machines: config.machines, tokens: machineTokens, store: coordination })
      : undefined;
  const messenger = new Messenger(
    coordination,
    terminals,
    undefined,
    config.role === "worker" ? workerRemote : mail && { held: () => false, relay: mail.relay },
    {
      codexQueue: codexQueue(
        () => config.terminals.bins.codex,
        () => terminals.env,
      ),
      // Crews is built below, before any message goes out.
      roomPrefix: (m) => crews.roomPrefix(m),
    },
  );
  const envs = envCache(config, terminals);
  const scans = scanCache(config, terminals);
  // Whatever the app changes in the projects may add or remove a worktree or a repo.
  const projectsChanged = () => {
    scans.invalidate();
    bus.publish("projects");
  };
  const kickoffs = new Kickoffs({
    config,
    jira,
    github,
    memory,
    terminals,
    jobs: envJobs,
    listEnvs: async () => (config.envs ? listEnvs(config.envs, await terminals.env) : []),
    hostInfo: deps.hostInfo,
    dataDir: memoryRoots.dataDir,
    git: async (cwd, args) => {
      if (!config.git.bin) throw new GitError("no git binary configured");
      const env = await terminals.env;
      return (await runGit(config.git.bin, cwd, args, { env, timeoutMs: 30_000 })).out;
    },
  });
  // The services' work outside any request; createApp starts and stops it.
  const background = new Lifecycle();
  background.add(() =>
    envJobs.changes.add((job) => {
      bus.publish("envjobs");
      // A job that ended may have created, started, stopped or removed an env.
      if (job.state !== "running") void reloadEnvs(envs, projectsChanged);
    }),
  );
  background.add(() => kickoffs.changes.add(() => bus.publish("kickoff")));
  // Off by default: a network job on the server's own clock, never a browser poll.
  background.add(() => {
    if (config.git.autoUpdateMinutes <= 0) return;
    const timer = setInterval(() => {
      updateRepos(config, terminals)
        .then((items) => {
          for (const i of items) {
            if (i.result !== "up_to_date") {
              log("git").info(`auto-update ${i.location}: ${i.result} ${i.detail ?? i.commits}`);
            }
          }
          projectsChanged();
        })
        .catch((err) => log("git").error("auto-update failed", { err }));
    }, config.git.autoUpdateMinutes * 60_000);
    timer.unref();
    return () => clearInterval(timer);
  });
  // The Mac's memory and CPU every 30 s, read in a worker; its pressure level makes agents at
  // rest hibernate sooner.
  // Only the owner's server: e2e and the worker name their own data folder, dev is not it.
  const owners =
    process.platform === "darwin" &&
    process.env.NODE_ENV === "production" &&
    !process.env.AGENTIC_OS_DATA;
  const machine = new MachineSampler({
    roots: () => machineRoots(deps.terminals, deps.hostInfo),
    names: config.processes,
    episodesPath: join(memoryRoots.dataDir, EPISODES_FILE),
    notify: owners ? macNotification : undefined,
  });
  const pressure = memoryLevel(STALE_MS);
  // The memory guard pauses our own tooling while memory stays short (machine/guard.ts). Only
  // the owner's server runs it: the e2e server must never stop a process of the real Mac.
  const guardFile = join(memoryRoots.dataDir, "memory-guard.json");
  const orphanEnv = systemOrphanEnv(
    appContext({ terminals: deps.terminals, coordination }, async () => {
      const pid = hostPidFrom(DATA_DIR);
      return pid !== null && (await isHostPid(pid)) ? pid : null;
    }),
  );
  const harnesses = new Set<string>(AgentHarness.options);
  const guard = owners
    ? new MemoryGuard({
        procs: () => psProcs(),
        kb: footprintKb,
        agents: async () =>
          (await deps.terminals.list()).flatMap((t) =>
            t.state === "running" && t.pid !== null && harnesses.has(t.harness)
              ? [
                  {
                    pid: t.pid,
                    terminal: t.id,
                    label: t.name ?? `${t.harness} ${t.id.slice(0, 8)}`,
                  },
                ]
              : [],
          ),
        // A harness left behind is the owner's to close in the system panel, never paused.
        orphans: async () =>
          (await listOrphans(orphanEnv))
            .filter((o) => !harnesses.has(o.family))
            .map((o) => ({ pid: o.pid, label: o.command })),
        shell: (name) => SHELLS.has(name),
        harness: (name) => harnesses.has(name),
        signal: (pid, signal) => process.kill(pid, signal),
        notify: macNotification,
        said: (terminal, text) =>
          void crews
            .saysGuard(terminal, text)
            .catch((err) => log("machine").warn("memory guard: room not told", { err })),
        now: Date.now,
        // No file is no list; one that cannot be read throws, and is never taken for empty.
        load: () => {
          try {
            return JSON.parse(readFileSync(guardFile, "utf8"));
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
            throw err;
          }
        },
        // Whole or not at all: a half-written list would hide what is stopped.
        save: (list) => {
          writeFileSync(`${guardFile}.tmp`, JSON.stringify(list), { mode: 0o600 });
          renameSync(`${guardFile}.tmp`, guardFile);
        },
      })
    : undefined;
  const guarded = (work: Promise<void> | undefined) =>
    work?.catch((err) => log("machine").warn("memory guard failed", { err }));
  background.add(() => {
    const off = machine.onTick((t) => {
      pressure.feed(t);
      void guarded(guard?.feed(t));
    });
    // The line that says the guard runs here, with how many trees the last server left stopped.
    void guarded(
      guard?.recover().then((resumed) => log("machine").info("memory guard on", { resumed })),
    );
    machine.start();
    return () => {
      off();
      // Nothing stays stopped behind a server that is not there to wake it.
      guard?.release();
      machine.stop();
    };
  });
  // Agents at rest are stopped to free their memory, and wake when typed to or messaged.
  const hibernator = new Hibernator({
    level: () => pressure.get(),
    terminals: all,
    db,
    transcript: async (t) => {
      if (t.harness === "codex") return deps.rollout?.(t.id) ?? null;
      const id = t.harness === "claude" ? t.agent?.sessionId : null;
      return id ? claudeTranscript(homedir(), id) : null;
    },
    atRest: (t) =>
      t.state === "running" && t.agent?.state === "needs_you" && onDialog(t.agent) === false,
    afterMs: config.terminals.hibernateAfterMin * 60_000,
  });
  background.add(() => hibernator.start());
  const ended = watchEnded(terminals, envs, projectsChanged);
  background.add(() =>
    terminals.subscribe(() => {
      bus.publish("terminals");
      void ended().catch((err) => log("terminals").error("reconciliation failed", { err }));
    }),
  );
  background.add(() => () => bus.dispose());
  const meetings = new MeetingStore(db);
  // A Deck closed takes its notes: the notes prune on every workspace change.
  const notes = new NotesStore(
    db,
    () => workspace.read().decks.map((d) => d.id),
    () => bus.publish("notes"),
  );
  // The last argument seeds each agent's hue at the first start that keeps them, and keeps open
  // terminals' hues when the hues are pruned (store.ts). Read only: the host owns these rows.
  const workspace = new WorkspaceStore(
    db,
    () => {
      bus.publish("workspace");
      notes.prune();
    },
    // Open = running or lost: a lost agent can be resumed by hand, hibernated or not (lost.ts).
    () =>
      db
        .query<{ id: string; open: number }, []>(
          "SELECT id, state IN ('running','lost') AS open FROM terminal_sessions",
        )
        .all()
        .map((r) => ({ id: r.id, open: r.open === 1 })),
  );
  const transcripts = deps.transcripts ?? transcriptsFor(config, db, deps.voice, meetings);
  const review = new Review({
    recording: (id) => transcripts.get(id),
    meetings,
    memory,
    addTask: (goal) => objectives.addTask(goal),
    launch: (spec) => terminals.create(spec),
    workspace,
    appRoot: APP_ROOT,
    language: config.language,
  });
  const images =
    deps.images ??
    imageStore(deps.pastesDir ?? join(DATA_DIR, "pastes"), config.images.screenshotsDir);
  const attachments = deps.attachments ?? new AttachmentStore(attachmentRoot(memoryRoots.dataDir));
  background.add(() => attachments.maintain());
  const crews = new Crews({
    memory: { level: () => pressure.get() },
    sleepRisk: owners
      ? async () =>
          sleepRisk(
            (await run(["/usr/bin/pmset", "-g", "batt"], { timeoutMs: 2_000 })).stdout,
            new Date().getHours(),
          )
      : undefined,
    store: new CrewStore(db, () => bus.publish("coordination")),
    coordination,
    messenger,
    terminals: crewTerminals,
    workspace,
    images,
    aos: join(APP_ROOT, "bin", "aos"),
    // From what the usage ingest stored (every USAGE_EVERY_MS): a budget step can come a few
    // minutes late. A line with no calls spent nothing.
    spend: (ids, from) => {
      const read = sessionsUsage(db, config, ids, from);
      const cost = (l: UsageLine) => (l.calls === 0 ? 0 : l.cost);
      return {
        total: cost(read.total),
        sessions: new Map(read.sessions.map((l) => [l.key, cost(l)])),
      };
    },
  });
  // A launch the last server left half done carries on once the app starts.
  background.add(() => {
    crews.resume();
  });
  // A claimed queue item whose member went quiet: a reminder, then a line to its lead. A crew
  // that reached a step of its budget: a line to its lead.
  background.add(() => {
    const timer = setInterval(() => {
      crews.nudgeStale().catch((err) => log("crews").error("stale queue claims", { err }));
      crews.checkBudgets().catch((err) => log("crews").error("crew budgets", { err }));
    }, STALE_CHECK_MS);
    timer.unref();
    return () => clearInterval(timer);
  });
  return {
    ...deps,
    crews,
    asks,
    terminals,
    // As the host reports them, each with the ticket it was launched with: what the objective
    // store's own writes need, never the effective ticket it decorates `terminals` with.
    launched: deps.terminals,
    objectives,
    meetings,
    proposals: new ProposalStore(db, () => bus.publish("mail")),
    transcripts,
    review,
    machine,
    memoryRoots,
    memory,
    jira,
    github,
    images,
    attachments,
    sessions: deps.sessions ?? userSessionSources(),
    usage: deps.usage ?? usageIngest(db, config),
    judge: new EffortJudge(new JudgeStore(db), homedir(), deps.judgeAsk ?? null),
    envJobs,
    bus,
    tickets,
    team: teamLoader({ config, jira }, { onChange: () => bus.publish("tickets") }),
    boards: boardLoader({ config, jira }, { onChange: () => bus.publish("tickets") }),
    envs,
    scans,
    projectsChanged,
    machineCode: deps.machineCode && {
      ...deps.machineCode,
      onChange: () => bus.publish("machines"),
    },
    workspace,
    notes,
    summaries: new AgentSummaries(
      deps.summaryAsk ?? null,
      (t) => terminalConversation(homedir(), t, CONVERSATION.max),
      notes,
    ),
    workboard,
    // The images in each terminal's Claude draft, as its hud mod reports them.
    drafts: new Drafts(),
    coordination,
    messenger,
    mail,
    kickoffs,
    background,
    memoryLevel: () => pressure.get(),
    // A test hands in its own; the real one exists only on the owner's server.
    memoryGuard: guard ?? deps.memoryGuard,
  };
}

// The ingest reads every transcript and writes thousands of rows: in a worker with a connection
// of its own, so the server's thread keeps answering. A database in memory has no file a worker
// could open (tests): there it runs in this thread.
function usageIngest(db: Database, config: Config): Ingest {
  const grokBin = config.terminals.bins.grok;
  if (db.filename && db.filename !== ":memory:")
    return new WorkerIngest({ path: db.filename, home: homedir(), grokBin });
  return new UsageIngest({ db, home: homedir(), grokUsage: grokUsageCli(grokBin) });
}

function transcriptsFor(
  config: Config,
  db: Database,
  voice: VoiceEngine | undefined,
  meetings: MeetingStore,
) {
  const app = join(DATA_DIR, "bin", "AgenticAudio.app");
  return new Transcripts(
    new TranscriptStore(db),
    livePorts(config.transcripts, voice, undefined, app),
    {
      root: join(DATA_DIR, "transcripts"),
      app,
      bundle: config.transcripts.bundle,
      missing: () => missingPieces(config.transcripts, voice, app),
      pollMs: 5_000,
      graceMs: 30_000,
      expected: (at) => meetings.near(at, CALL_LEAD_MS),
      now: Date.now,
      id: () => crypto.randomUUID(),
    },
  );
}

export type Services = ReturnType<typeof build>;

// Services that went through here come back as they are: serverRoot builds, then createApp.
export const wire = (deps: Deps | Services): Services => ("bus" in deps ? deps : build(deps));

// What the process hands the root: a restart quiesces the server, then stops it.
export type ProcessExit = { quiesce: () => void; stop: () => Promise<void> };

// The real server's services: the PTY host client, the agent tracker, the sleep guard, voice,
// the restarter and the clipboard watcher on top of `build`, with their background work
// (usage ingest, log rotation) on the same list.
// The hub's code version, read again at most every few seconds: the machine list polls it.
const hubVersion = cached(async () => appVersion(APP_ROOT), { ttlMs: 10_000 });

export function serverRoot(config: Config, db: Database, exit: ProcessExit): Services {
  let crews: Crews | undefined;
  const loginEnv = loginEnvLoader(() => loadLoginEnv(config.terminals.shell));
  const host = new HostClient(() => connectHost(DATA_DIR), loginEnv);
  const objectives = new ObjectiveStore(db);
  const agents = new AgentTracker(host, {
    home: homedir(),
    db,
    onSession: (t, sessionId) => {
      objectives.freeze(t, sessionId);
      // Built below in `build`; a session seen before that is recorded on its next change.
      crews?.recordSession(t.id, sessionId);
    },
  });
  const terminals = withAgents(withModels(host, db), agents);
  const asks = new AgentAsks(
    (id) => onDialog(agents.infoOf(id)),
    (id) => atRest(agents.infoOf(id)),
    (span) => upsertSpans(db, [span]),
  );
  agents.subscribe(() => asks.sync());
  const keepAwake = new KeepAwake({
    screenWhileAgentsWork: config.system.screenWhileAgentsWork,
    remoteHeld: process.env[AWAKE_ENV] === "1",
  });
  const tailscale = config.remote.enabled ? tailscaleBin() : null;
  const voice = config.voice.model
    ? new VoiceEngine(config.voice.model, {
        idleMs: config.voice.idleMinutes * 60_000,
        words:
          config.voice.boost > 0
            ? {
                terms: glossary({ ...config.voice, jiraProject: config.jira?.project }),
                boost: config.voice.boost,
                language: config.language,
              }
            : { language: config.language },
      })
    : undefined;
  // Which model the voice lines come from, when two are installed to compare.
  if (config.voice.model) log("voice").info(`model ${basename(config.voice.model)}`);
  const ai = config.ai?.engine ? new AiEngine(config.ai.engine, { dataDir: DATA_DIR }) : undefined;
  const services = build({
    config,
    db,
    terminals,
    objectives,
    asks,
    tokens: new AttachTokens(),
    hostInfo: () => host.hostInfo(),
    keepAwake,
    rollout: (id) => agents.rolloutPath(id),
    voice,
    voiceEvalDir: config.voice.evalCapture ? join(DATA_DIR, "voice-eval") : undefined,
    ai,
    judgeAsk: claudeAsk(() => config, loginEnv, join(DATA_DIR, "judge")),
    summaryAsk: claudeAsk(() => config, loginEnv, join(DATA_DIR, "summary"), SUMMARY_HOW),
    restart: new Restarter({
      supervised: () => supervisedBy(join(DATA_DIR, "supervisor.pid")),
      preflight: () => startupProblem(APP_ROOT, loadConfig),
      quiesce: () => exit.quiesce(),
      hostPid: () => hostPidFrom(DATA_DIR),
      // No host: the next start launches one from the current code.
      hostStale: () => {
        const found = readHostFile(hostPaths(DATA_DIR).file);
        return found !== undefined && found.build !== hostBuild();
      },
      isHostPid,
      stopHost: async (pid) => {
        const found = readHostFile(hostPaths(DATA_DIR).file);
        return found?.pid === pid && (await stopHost(found));
      },
      sleep: (ms) => Bun.sleep(ms),
      rebuildWeb: () => rebuildWeb(APP_ROOT),
      exit: () => exit.stop(),
      log: (line) => log("restart").info(line),
    }),
    logs: [
      join(DATA_DIR, "server.log"),
      hostPaths(DATA_DIR).log,
      join(DATA_DIR, "launcher.log"),
      aiPaths(DATA_DIR).log,
    ],
    machineCode:
      config.role === "hub" && config.machines.length > 0
        ? {
            code: {
              version: () => hubVersion.get(),
              bundle: () => packBundle(APP_ROOT, join(DATA_DIR, "bundle")),
            },
            tokens: machineTokens,
            peer: tailscale ? peerReader(tailscaleExec(tailscale)) : undefined,
          }
        : undefined,
    update:
      config.role === "worker"
        ? {
            dataDir: DATA_DIR,
            apply: (bundle, version) =>
              applyBundle(bundle, version, {
                appRoot: APP_ROOT,
                dataDir: DATA_DIR,
                preflight: (root) => startupProblem(root, loadConfig),
                log: (line) => log("update").info(line),
                managed: process.env[UPDATES_ENV] === "1",
              }),
          }
        : undefined,
  });
  crews = services.crews;
  const { images, usage, background } = services;
  background.add(() => {
    seedMiner(services.memory, APP_ROOT, services.memoryRoots.dataDir, config.language).catch(
      (err) => log("memory").error("could not seed the miner prompt", { err }),
    );
    seedSortPrompts(services.memory, APP_ROOT, config.language).catch((err) =>
      log("mail").error("could not seed the mail sort prompts", { err }),
    );
  });
  const clipboard = new ClipboardWatch((bytes) => images.save(bytes));
  const hotkey = new CaptureHotkey({ port: config.port });
  background.add(() => {
    host.warm();
    return () => host.close();
  });
  const hub = config.role === "hub";
  const { mail, messenger } = services;
  if (mail)
    background.add(() => {
      // Every POLL_MS; a failure is logged once until it changes, not on every round while the
      // worker is off.
      let running = false;
      let failing = "";
      const collect = () => {
        if (running) return;
        running = true;
        mail
          .collect(messenger)
          .then(() => {
            failing = "";
          })
          .catch((err) => {
            const why = errorMessage(err);
            if (why !== failing) log("coordination").warn(`collecting worker messages: ${why}`);
            failing = why;
          })
          .finally(() => {
            running = false;
          });
      };
      const timer = setInterval(collect, POLL_MS);
      timer.unref();
      return () => clearInterval(timer);
    });
  // The Serve route the other devices come in by, checked every ROUTE_CHECK_MS: one CLI call
  // while it is there, put back when it is lost. A change is logged once, not every round.
  if (config.remote.enabled && !tailscale)
    log("tailscale").warn("remote access is on, but no Tailscale CLI was found");
  if (tailscale)
    background.add(() => {
      log("tailscale").info(`checking the Serve route every ${ROUTE_CHECK_MS / 1000} s`);
      const exec = tailscaleExec(tailscale);
      const ports = {
        local: config.port,
        remote: config.remote.port,
        https: httpsPort(config.remote.origin),
      };
      let running = false;
      let last = "ready";
      const check = () => {
        if (running) return;
        running = true;
        keepRoute(exec, ports)
          .then((step) => {
            if (step.do === "restored")
              log("tailscale").warn(
                `Serve route was missing on :${ports.https}; restored to 127.0.0.1:${ports.remote}`,
              );
            const now =
              step.do === "stop"
                ? step.reason
                : step.do === "up"
                  ? "Tailscale is stopped; the route waits for it"
                  : step.do === "restored"
                    ? "ready"
                    : step.do;
            if (now !== last && step.do !== "wait")
              log("tailscale")[now === "ready" ? "info" : "warn"](`Serve route: ${now}`);
            last = now;
          })
          .catch((err) => {
            const why = errorMessage(err);
            if (why !== last) log("tailscale").warn(`checking the Serve route: ${why}`);
            last = why;
          })
          .finally(() => {
            running = false;
          });
      };
      const timer = setInterval(check, ROUTE_CHECK_MS);
      timer.unref();
      return () => clearInterval(timer);
    });
  if (hub) background.add(() => agents.start());
  if (hub)
    background.add(() => {
      const off = keepAwake.follow(terminals);
      keepAwake.remote(config.remote.enabled);
      return () => {
        off();
        keepAwake.dispose();
      };
    });
  background.add(() => {
    if (hub && config.images.watchClipboard) clipboard.start();
    return () => clipboard.stop();
  });
  // macOS lets two processes hold the same keys, and both would open a selection: only the
  // production server starts the helper, never `bun run dev` beside it.
  const production = process.env.NODE_ENV === "production";
  background.add(() => {
    if (hub && production && process.platform === "darwin" && config.images.captureHotkey)
      hotkey.start();
    return () => hotkey.stop();
  });
  background.add(() => () => voice?.stop());
  // Unfinished recordings go on where they stopped; this is also the restart's resume.
  background.add(() => services.transcripts.watch());
  // A ready transcript gets its agent review (server/features/transcripts/review.ts).
  background.add(() =>
    services.transcripts.onReady((rec) => {
      // Also for a recording started before this server: its tile may not be there yet.
      placeInSystem(services.workspace, `rec:${rec.id}`);
      services.review
        .start(rec)
        .catch((err) => log("transcripts").error(`review ${rec.id} failed to start`, { err }));
    }),
  );
  // A recording's tile goes to the "System" block, so a call recorded on its own shows there.
  background.add(() =>
    services.transcripts.onStart((rec) => placeInSystem(services.workspace, `rec:${rec.id}`)),
  );
  // An engine a crashed or restarted server left behind would hold the GPU unseen.
  background.add(() => {
    void ai?.reapLeftover().catch((err) => log("ai").error("leftover check failed", { err }));
    return () => ai?.stop("stopped with the server");
  });
  if (hub)
    background.add(() => {
      const ingest = () =>
        usage
          .run()
          .then((r) => {
            if (r.errors.length)
              log("usage").error(`${r.errors.length} files failed: ${r.errors[0]}`);
          })
          .catch((err) => log("usage").error(err.message))
          .then(() => samplePlans(db, planReaders(config.terminals.bins)))
          .catch((err) => log("usage").error(`plan sample: ${err.message}`));
      void ingest();
      const timer = setInterval(ingest, USAGE_EVERY_MS);
      timer.unref();
      return () => clearInterval(timer);
    });
  // The effort judge's Monday pass: checked hourly, never at start, only where the config
  // turns it on.
  if (hub && config.usage.judgeAuto)
    background.add(() => {
      const check = () => {
        try {
          const run = services.judge.monday();
          if (run) log("usage").info(`effort judge: Monday pass ${run.id}`);
        } catch (err) {
          log("usage").error(`effort judge: ${errorMessage(err)}`);
        }
      };
      const timer = setInterval(check, JUDGE_CHECK_MS);
      timer.unref();
      return () => clearInterval(timer);
    });
  // The server's own log (the start script's redirect) and the PTY host's, both opened to
  // append, kept private (the shell creates the redirect 0644) and under LOG_MAX_BYTES with
  // one older file beside each.
  background.add(() => {
    const keepSmall = () => {
      for (const file of [
        join(DATA_DIR, "server.log"),
        hostPaths(DATA_DIR).log,
        aiPaths(DATA_DIR).log,
      ]) {
        const failed = makePrivate(file);
        if (failed) log("server").warn(`cannot make ${basename(file)} private`, { err: failed });
        if (rotate(file, LOG_MAX_BYTES)) log("server").info(`rotated ${basename(file)}`);
      }
    };
    keepSmall();
    const timer = setInterval(keepSmall, LOG_ROTATE_EVERY_MS);
    timer.unref();
    return () => clearInterval(timer);
  });
  return { ...services, clipboard: () => clipboard.state(), hotkey };
}
