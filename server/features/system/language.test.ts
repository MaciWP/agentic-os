import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { SERVER_ERRORS } from "../../app-errors.ts";
import type { Services } from "../../deps.ts";
import { errorHandler } from "../../errors.ts";
import { systemRoutes } from "./routes.ts";

describe("the language route", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "aos-language-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const app = (configPath: string) =>
    new Hono()
      .onError(errorHandler(SERVER_ERRORS))
      .route(
        "/api/system",
        systemRoutes(
          { configPath, config: { language: "en" } } as unknown as Services,
          undefined,
          undefined,
          null,
        ),
      );
  const post = (a: Hono, body: unknown) =>
    a.request("/api/system/language", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  test("writes the language into config.json, keeping the rest, and says a restart applies it", async () => {
    const file = join(dir, "config.json");
    writeFileSync(file, JSON.stringify({ processes: { corporate: ["CorpAgent"] } }));
    const res = await post(app(file), { language: "es" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ language: "es", restart: true });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      processes: { corporate: ["CorpAgent"] },
      language: "es",
    });
    expect(await (await post(app(file), { language: "en" })).json()).toEqual({
      language: "en",
      restart: false,
    });
  });

  test("an unknown language or a file that would not parse is refused, and the file kept", async () => {
    const file = join(dir, "bad.json");
    writeFileSync(file, JSON.stringify({ language: "en", repos: "not a list" }));
    expect((await post(app(file), { language: "fr" })).status).toBe(400);
    expect((await post(app(file), { language: "es" })).status).toBe(409);
    expect(JSON.parse(readFileSync(file, "utf8")).language).toBe("en");
  });
});
