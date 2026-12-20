import { type Context, Hono } from "hono";
import { z } from "zod";
import { errorMessage } from "../../error-message.ts";
import { type AiEngine, AiError } from "./engine.ts";

const GameModeBody = z.strictObject({ on: z.boolean() });

const NOT_HERE = {
  error: "ai_not_configured",
  detail: "this machine does not run local AI (ai.engine in config.json)",
} as const;

type Part = { type?: unknown; tool_name?: unknown; content?: unknown };

// A tool search answers with `tool_reference` parts inside a tool result. The template raises
// on any part type it does not know, and the part stays in the history, so every later turn of
// that terminal would fail: say the same thing as text. Returns whether a part changed.
function referencesAsText(parts: unknown): boolean {
  if (!Array.isArray(parts)) return false;
  let changed = false;
  for (const [i, part] of (parts as Part[]).entries()) {
    if (typeof part !== "object" || part === null) continue;
    if (part.type === "tool_reference") {
      parts[i] = { type: "text", text: `Tool loaded: ${String(part.tool_name)}` };
      changed = true;
    } else if (part.type === "tool_result" && referencesAsText(part.content)) {
      changed = true;
    }
  }
  return changed;
}

// Rewrites what the local model's chat template cannot take into what it can, so a terminal
// never dies on a vocabulary difference. The template takes low, high and xhigh; Claude Code
// sends "medium" for some of its tiers, which becomes the closest level. Anything else goes
// through.
function templateSafe(body: ArrayBuffer): ArrayBuffer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return body;
  }
  if (typeof parsed !== "object" || parsed === null) return body;
  const request = parsed as {
    output_config?: { effort?: string };
    reasoning_effort?: string;
    messages?: unknown;
  };
  let changed = false;
  if (request.output_config?.effort === "medium") {
    request.output_config = { ...request.output_config, effort: "high" };
    changed = true;
  }
  if (request.reasoning_effort === "medium") {
    request.reasoning_effort = "high";
    changed = true;
  }
  for (const message of Array.isArray(request.messages) ? (request.messages as Part[]) : []) {
    if (typeof message === "object" && message !== null && referencesAsText(message.content))
      changed = true;
  }
  return changed ? new TextEncoder().encode(JSON.stringify(request)).buffer : body;
}

function failed(c: Context, err: unknown) {
  const code = err instanceof AiError ? err.code : "ai_unavailable";
  return c.json({ error: code, detail: errorMessage(err) }, code === "ai_game_mode" ? 409 : 503);
}

// The control routes for the system panel, and the one door Claude terminals use: the
// Anthropic Messages API, forwarded to the engine on loopback after starting it if needed.
// `machine`: on a hub, the worker that runs it, so the page knows where to ask.
export function aiRoutes(engine: AiEngine | null, machine: string | null) {
  return (
    new Hono()
      .get("/", (c) =>
        c.json(engine ? { configured: true, ...engine.state() } : { configured: false, machine }),
      )
      .post("/start", async (c) => {
        if (!engine) return c.json(NOT_HERE, 400);
        try {
          await engine.ensure();
          return c.json(engine.state());
        } catch (err) {
          return failed(c, err);
        }
      })
      .post("/stop", (c) => {
        if (!engine) return c.json(NOT_HERE, 400);
        engine.stop();
        return c.json(engine.state());
      })
      .post("/game-mode", async (c) => {
        const body = GameModeBody.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: "bad_request", detail: body.error.issues }, 400);
        if (!engine) return c.json(NOT_HERE, 400);
        engine.setGameMode(body.data.on);
        return c.json(engine.state());
      })
      // Claude Code appends /v1/messages (and its query) to ANTHROPIC_BASE_URL. Errors come in
      // the API's own shape, so the terminal shows the reason. 403: the SDK retries 409 and
      // 5xx, and a retry cannot leave game mode or fix a failed start.
      .post("/v1/*", async (c) => {
        const url = new URL(c.req.url);
        const path = url.pathname.slice(url.pathname.indexOf("/v1/")) + url.search;
        try {
          if (!engine) throw new AiError("ai_unavailable", NOT_HERE.detail);
          return await engine.forward(path, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: templateSafe(await c.req.arrayBuffer()),
            signal: c.req.raw.signal,
          });
        } catch (err) {
          return c.json(
            {
              type: "error",
              error: { type: "permission_error", message: `IA local: ${errorMessage(err)}` },
            },
            403,
          );
        }
      })
  );
}
