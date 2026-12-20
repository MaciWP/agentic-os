import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AiRows, engineText, speedRow } from "./ai-section.tsx";
import { type Ai, type AiState, readAi } from "./queries.ts";

const state = (over: Partial<AiState> = {}): AiState => ({
  state: "off",
  gameMode: false,
  inFlight: 0,
  idleMinutes: 15,
  detail: null,
  ...over,
});
const text = (html: string) => html.replace(/<[^>]+>/g, "");

describe("local AI", () => {
  test("a machine that runs the engine is asked directly", async () => {
    const asked: string[] = [];
    const ai = await readAi(async (url) => {
      asked.push(url);
      return { configured: true, ...state({ state: "ready" }) };
    });
    expect(asked).toEqual(["/api/ai"]);
    expect(ai).toMatchObject({ base: "/api/ai", machine: null, state: { state: "ready" } });
  });

  test("a hub follows the worker it names; with none, there is no local AI", async () => {
    const asked: string[] = [];
    const ai = await readAi(async (url) => {
      asked.push(url);
      return url === "/api/ai"
        ? { configured: false, machine: "win" }
        : { configured: true, ...state() };
    });
    expect(asked).toEqual(["/api/ai", "/api/machines/win/ai"]);
    expect(ai).toMatchObject({ base: "/api/machines/win/ai", machine: "win" });
    expect(await readAi(async () => ({ configured: false, machine: null }))).toBeNull();
  });

  test("a worker that cannot be read is an error, never 'no local AI'", async () => {
    const failed = await readAi(async (url) => {
      if (url === "/api/ai") return { configured: false, machine: "win" };
      throw new Error("502 worker_unreachable");
    }).catch((e: Error) => e.message);
    expect(failed).toBe("502 worker_unreachable");
  });

  test("the row names the state, the queue, game mode and where it runs", () => {
    expect(engineText(state({ state: "ready", inFlight: 2 }))).toBe("Working (2 in progress)");
    expect(engineText(state({ gameMode: true }))).toBe("Game mode: will not start");
    const row = (ai: Ai) =>
      text(
        renderToStaticMarkup(<AiRows ai={ai} pending={false} error={null} onAction={() => {}} />),
      );
    const off = row({ base: "/api/machines/win/ai", machine: "win", state: state() });
    expect(off).toContain("Runs on win. Shuts down after 15 min idle.");
    expect(off).toContain("Turn on");
    const failed = row({
      base: "/api/ai",
      machine: null,
      state: state({ state: "failed", detail: "engine exited with code 3" }),
    });
    expect(failed).toContain("Failed");
    expect(failed).toContain("engine exited with code 3");
    expect(row({ base: "/api/ai", machine: null, state: state({ state: "ready" }) })).toContain(
      "Turn off",
    );
  });

  test("the last answer's speed, then how it read, its drafts and the session", () => {
    const fast = {
      genTps: 224.6,
      promptTps: 4345.9,
      genTokens: 300,
      promptTokens: 1000,
      acceptance: 0.664,
    };
    const both = speedRow({ last: fast, session: { ...fast, genTps: 210, genTokens: 14866 } });
    expect(both?.value).toBe("225 tok/s");
    expect(both?.note).toMatch(
      /^Read the prompt at 4.346 tok\/s\. Kept 66 % of the drafted tokens\. Session: 210 tok\/s over 14.866 tokens\.$/,
    );
    const plain = speedRow({ last: { ...fast, acceptance: null }, session: null });
    expect(plain?.note).not.toContain("drafted");
    expect(plain?.note).not.toContain("Session");
    // Nothing measured yet, or a worker too old to send it: no row.
    expect(speedRow({ last: null, session: null })).toBeNull();
    expect(speedRow(undefined)).toBeNull();
    const shown = text(
      renderToStaticMarkup(
        <AiRows
          ai={{
            base: "/api/ai",
            machine: null,
            state: state({ state: "ready", speed: { last: fast, session: null } }),
          }}
          pending={false}
          error={null}
          onAction={() => {}}
        />,
      ),
    );
    expect(shown).toContain("Last answer225 tok/s");
  });
});
