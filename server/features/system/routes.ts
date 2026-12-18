import { type Context, Hono } from "hono";
import { z } from "zod";
import { LANGUAGES } from "../../../shared/language.ts";
import { type OrphanError, StopOrphanBody, StopOrphansBody } from "../../../shared/orphans.ts";
import { CONFIG_PATH, editConfig } from "../../config-file.ts";
import { DATA_DIR } from "../../config-host.ts";
import type { Services } from "../../deps.ts";
import { isHostPid } from "../../host/files.ts";
import { hostPidFrom } from "../../host/launch.ts";
import type { ProcRow } from "../monitor/monitor.ts";
import { logsText } from "./logs.ts";
import { machineView } from "./machine-view.ts";
import {
  appContext,
  listOrphans,
  type OrphanEnv,
  stopOrphan,
  stopOrphans,
  systemOrphanEnv,
} from "./orphans.ts";
import { type Plans, readPlans, systemSnapshot } from "./system.ts";
import { installPending, paired } from "./update.ts";

// The screen kept on for 1, 2 or 4 hours, or until switched off (null); `screen: null` frees it.
export const AwakeBody = z.object({
  screen: z
    .object({ minutes: z.union([z.literal(60), z.literal(120), z.literal(240)]).nullable() })
    .nullable(),
});

export const LogsQuery = z.object({
  lines: z.coerce.number().int().min(1).max(2000).default(200),
});

export const LanguageBody = z.object({ language: z.enum(LANGUAGES) });

export const SystemRestartBody = z.object({ scope: z.enum(["server", "all"]) });

// The hub's code for a worker: its version and the gzipped tar, base64 inside JSON so the
// request passes local-guard like any other write.
export const UpdateBody = z.object({
  version: z.string().regex(/^[0-9a-f]{16}$/),
  bundle: z.string().min(1),
});

const refuse = (c: Context, detail: string) => c.json({ error: "update_refused", detail }, 409);

// The host file outlives a crashed host: its pid counts only while it is still a host.
const livePtyHost = async () => {
  const pid = hostPidFrom(DATA_DIR);
  return pid !== null && (await isHostPid(pid)) ? pid : null;
};
const orphanRefusal = (
  c: Context,
  error: z.infer<typeof OrphanError>["error"],
  status: 400 | 409 | 501,
) => c.json({ error }, status);

const PidParam = z.coerce.number().int().positive();

export function systemRoutes(
  deps: Services,
  ps?: () => Promise<ProcRow[]>,
  plans?: () => Promise<Plans>,
  orphans: OrphanEnv | null = process.platform === "win32"
    ? null
    : systemOrphanEnv(appContext(deps, livePtyHost)),
) {
  const { terminals, hostInfo, keepAwake, memoryLevel, memoryGuard, restart, update } = deps;
  const logs = deps.logs ?? [];
  const paused = memoryGuard ? () => memoryGuard.paused() : undefined;
  return (
    new Hono()
      .get("/", async (c) =>
        c.json(
          await systemSnapshot({
            terminals,
            hostInfo,
            keepAwake,
            memory: memoryLevel,
            paused,
            ps,
            plans: plans ?? (() => readPlans(deps.config.terminals.bins, deps.db)),
            machine: () => machineView(deps.machine.current()),
          }),
        ),
      )
      // Plain text, to read with curl from another machine as well as in a browser.
      .get("/logs", async (c) => {
        const query = LogsQuery.safeParse({ lines: c.req.query("lines") });
        if (!query.success)
          return c.json({ error: "bad_request", detail: query.error.issues }, 400);
        return c.text(await logsText(logs, query.data.lines));
      })
      .post("/awake", async (c) => {
        const body = AwakeBody.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: "bad_request", detail: body.error.issues }, 400);
        if (!keepAwake) return c.json({ error: "unavailable" }, 409);
        const { screen } = body.data;
        if (screen) keepAwake.hold(screen.minutes);
        else keepAwake.release();
        return c.json({ awake: keepAwake.state() });
      })
      // macOS and Linux only: the PC's worker reads no ps.
      .get("/orphans", async (c) =>
        orphans
          ? c.json({ orphans: await listOrphans(orphans) })
          : orphanRefusal(c, "unsupported", 501),
      )
      // "Close all" in the PC panel: the ones the user saw listed, each refused unsignalled when
      // it is no orphan now. Answers once every one has ended or been killed (5 s at most).
      .post("/orphans/stop", async (c) => {
        const body = StopOrphansBody.safeParse(await c.req.json().catch(() => null));
        if (!orphans) return orphanRefusal(c, "unsupported", 501);
        if (!body.success) return orphanRefusal(c, "bad_request", 400);
        return c.json(await stopOrphans(orphans, body.data.orphans));
      })
      // The user's click in the system panel. It re-reads the process: one that is no orphan now,
      // or a pid reused by another start, is refused.
      .post("/orphans/:pid/stop", async (c) => {
        const pid = PidParam.safeParse(c.req.param("pid"));
        const body = StopOrphanBody.safeParse(await c.req.json().catch(() => null));
        if (!orphans) return orphanRefusal(c, "unsupported", 501);
        if (!pid.success || !body.success) return orphanRefusal(c, "bad_request", 400);
        const stopped = await stopOrphan(orphans, pid.data, body.data.startedAt);
        if (!stopped) return orphanRefusal(c, "not_orphan", 409);
        return c.json(stopped);
      })
      // The user's click on "Resume": everything the memory guard paused runs again, and the
      // guard leaves those trees alone until the memory has been calm once.
      .post("/memory/resume", async (c) => {
        await memoryGuard?.resume();
        return c.json({ paused: memoryGuard?.paused().length ?? 0 });
      })
      // The PC panel's language: written to config.json, which the server reads at start (the
      // page's <html lang>, the meetings, the seeded prompts), so it applies after a restart.
      .post("/language", async (c) => {
        const body = LanguageBody.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: "bad_request", detail: body.error.issues }, 400);
        const { language } = body.data;
        // A config.json that the edit would leave invalid is a ConfigInvalid: 409 (app-errors.ts).
        await editConfig(deps.configPath ?? CONFIG_PATH, (raw) => ({ ...raw, language }));
        return c.json({ language, restart: language !== deps.config.language });
      })
      // Read when the restart dialog opens, never polled: hashing the host's code takes ~0.1 s.
      .get("/restart", (c) => c.json({ hostStale: restart?.hostStale() ?? false }))
      .post("/restart", async (c) => {
        // Allowed remotely on purpose: it is how a device away from the Mac loads new code. The
        // 202 comes before the stop; the page then waits for a server with another pid.
        const body = SystemRestartBody.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: "bad_request", detail: body.error.issues }, 400);
        if (!restart)
          return c.json(
            { error: "restart_refused", detail: "this server cannot be restarted" },
            409,
          );
        const refused = await restart.start(body.data.scope);
        if (refused) return c.json({ error: "restart_refused", detail: refused }, 409);
        return c.json({ restarting: body.data.scope, pid: process.pid }, 202);
      })
      .post("/update", async (c) => {
        // It runs new code, so a Tailscale login is not enough: only the paired hub's token.
        if (!update) return refuse(c, "this server is not updated from the hub");
        if (!paired(update.dataDir, c.req.header("authorization")))
          return c.json(
            {
              error: "unpaired",
              detail: "this machine's token is missing or is not the paired one",
            },
            401,
          );
        const body = UpdateBody.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: "bad_request", detail: body.error.issues }, 400);
        const unsupervised = restart ? await restart.unsupervised() : "has no supervisor";
        if (!restart || unsupervised) return refuse(c, unsupervised ?? "has no supervisor");
        const { version } = body.data;
        const refused = await update.apply(Buffer.from(body.data.bundle, "base64"), version);
        if (refused) return refuse(c, refused);
        // New packages are installed between the stop and the start, with the PTY host gone.
        const scope = installPending(update.dataDir) ? "all" : "server";
        const late = await restart.start(scope);
        if (late) return refuse(c, `code ${version} copied, but it does not restart: ${late}`);
        return c.json({ restarting: scope, pid: process.pid, version }, 202);
      })
  );
}
