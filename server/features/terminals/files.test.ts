import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import {
  FILE_CHUNK,
  FILE_REQUEST_LIMIT,
  FileAck,
  MAX_FILE_BYTES,
} from "../../../shared/terminals.ts";
import { createApp } from "../../app.ts";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import { machineRoutes } from "../../machines.ts";
import { AttachmentStore } from "../attachments/store.ts";
import type { TerminalInfo } from "./contract.ts";
import { attachmentRefusal } from "./files.ts";
import { attachmentPath } from "./paste-image.ts";
import { TerminalManager } from "./pty.ts";
import { AttachTokens } from "./ws-guard.ts";

const startedAt = "2026-12-17T00:00:00.000Z";
const shell: TerminalInfo = {
  id: "one",
  harness: "shell",
  location: "app",
  cwd: "/",
  ticket: null,
  name: null,
  env: null,
  action: null,
  state: "running",
  exitCode: null,
  signal: null,
  error: null,
  overflowed: false,
  attached: true,
  activity: "idle",
  lastOutputAt: null,
  lastInputAt: null,
  pid: 1,
  startedAt,
  endedAt: null,
};
const headers = {
  host: "127.0.0.1:4317",
  origin: "http://127.0.0.1:4317",
  "content-type": "application/json",
};
test("guard, a private upload, ordered injection once and stale process refusal", async () => {
  const db = openDb(":memory:");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aos-routes-")));
  try {
    const config = ConfigSchema.parse({ port: 4317, terminals: { shell: "/bin/sh" } });
    const terminals = new TerminalManager(config, db, () => Promise.resolve({}));
    const typed: string[] = [];
    let state = { ...shell };
    terminals.get = () => state;
    terminals.write = (_, data) => {
      typed.push(data);
      return true;
    };
    const app = createApp({
      config,
      terminals,
      db,
      tokens: new AttachTokens(),
      attachments: new AttachmentStore(root),
    });
    const post = (body: unknown, route = "files", custom = {}) =>
      app.request(`/api/terminals/one/${route}`, {
        method: "POST",
        headers: { ...headers, ...custom },
        body: JSON.stringify(body),
      });
    const start = { op: "start", name: "data.txt", startedAt, size: 1 };
    for (const [custom, status] of [
      [{ host: "evil.invalid" }, 403],
      [{ origin: "" }, 403],
      [{ "content-type": "text/plain" }, 415],
    ] as const)
      expect((await post(start, "files", custom)).status).toBe(status);
    expect((await post({ ...start, size: MAX_FILE_BYTES + 1 })).status).toBe(413);
    expect((await post("0".repeat(FILE_REQUEST_LIMIT))).status).toBe(413);
    const { upload } = FileAck.parse(await (await post(start)).json());
    // A piece is raw bytes with its place in the query; JSON no longer carries one.
    const piece = (query: string, body: BodyInit = "a", custom = {}) =>
      app.request(`/api/terminals/one/files?${query}`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/octet-stream", ...custom },
        body,
      });
    const at = `upload=${upload}&offset=0`;
    expect((await post({ op: "append", offset: 0, upload, data: "YQ==" })).status).toBe(400);
    for (const query of [
      `upload=${upload}`,
      `upload=nope&offset=0`,
      `${at}&x=1`,
      `upload=${upload}&offset=-1`,
    ])
      expect((await piece(query)).status).toBe(400);
    expect((await piece(at, "")).status).toBe(400);
    expect((await piece(at, new Uint8Array(FILE_CHUNK + 1))).status).toBe(400);
    expect((await piece(at, "a", { origin: "http://evil.invalid" })).status).toBe(403);
    const { id } = FileAck.parse(await (await piece(at)).json());
    const empty = FileAck.parse(await (await post({ ...start, name: "empty", size: 0 })).json());
    const bring = { attachments: [empty.id, id], startedAt, lastInputAt: null };
    expect((await post({ ...bring, enter: true }, "bring")).status).toBe(400);
    expect((await post({ ...bring, attachments: [id, id] }, "bring")).status).toBe(400);
    // A store refusal answers through SERVER_ERRORS, with its own code.
    const gone = await post(
      { ...bring, attachments: [id, `file:${crypto.randomUUID()}`] },
      "bring",
    );
    expect(gone.status).toBe(410);
    expect(await gone.json()).toMatchObject({ error: "file_gone" });
    expect(typed).toHaveLength(0);
    expect((await post(bring, "bring")).status).toBe(200);
    expect(typed).toHaveLength(1);
    expect(typed[0]).toMatch(/empty' '.*data\.txt'$/);
    expect(typed[0]).not.toMatch(/[\r\n]/);
    expect(readFileSync(typed[0]?.split("'")[3] ?? "", "utf8")).toBe("a");
    state = { ...shell, startedAt: new Date().toISOString() };
    expect((await post(bring, "bring")).status).toBe(409);
    expect(typed).toHaveLength(1);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test("before the worker proxy buffers a request, limit its stream even without a length", async () => {
  let calls = 0;
  const routes = new Hono().route(
    "/api/machines",
    machineRoutes([{ id: "pc", label: "PC", origin: "http://pc.invalid" }], new Set(), {
      get: async () => {
        calls++;
        return Response.json({});
      },
    }),
  );
  const post = (size: number) =>
    routes.request("/api/machines/pc/terminals/t/files", {
      method: "POST",
      headers,
      body: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(size));
          c.close();
        },
      }),
    });
  expect((await post(FILE_REQUEST_LIMIT + 1)).status).toBe(413);
  expect(calls).toBe(0);
  expect((await post(FILE_REQUEST_LIMIT)).status).toBe(200);
  expect(calls).toBe(1);
});
test("an isolated local model cannot receive a generic attachment", () => {
  const t = { ...shell, harness: "claude" as const, model: "local" };
  expect(attachmentRefusal(t, startedAt)).toBe("file_sandbox");
  expect(attachmentRefusal({ ...t, unsandboxed: true }, startedAt)).toBeNull();
  expect(
    attachmentRefusal(
      { ...shell, agent: { state: "needs_you", sessionId: null, asks: "permission" } },
      startedAt,
    ),
  ).toBe("file_prompt");
  const pwsh = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
  expect(attachmentPath("C:/O'Brien/$x", true, "win32", pwsh)).toBe("'C:/O''Brien/$x'");
  expect(attachmentPath("/O'Brien/$x", true, "darwin")).toBe("'/O'\\''Brien/$x'");
  // Git Bash reads POSIX quotes; cmd.exe and an unknown shell get no path.
  expect(attachmentPath("C:/O'Brien", true, "win32", "C:/Git/bin/bash.exe")).toBe(
    "'C:/O'\\''Brien'",
  );
  for (const bin of ["C:\\Windows\\System32\\cmd.exe", "C:/tools/nu.exe", ""])
    expect(() => attachmentPath("C:/a", true, "win32", bin)).toThrow("no safe quoting");
  // PowerShell closes a single-quoted string at any of ‘ ’ ‚ ‛.
  for (const quote of ["\u2018", "\u2019", "\u201A", "\u201B"])
    expect(() => attachmentPath(`C:/a${quote}; calc; ${quote}b`, true, "win32", pwsh)).toThrow(
      "unsafe path",
    );
  expect(() => attachmentPath("file\n", true)).toThrow("unsafe path");
});
