import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Io, outTo, run, writeAll } from "./aos.ts";

type Seen = { method: string; path: string; headers: Headers; body: unknown };

describe("aos CLI", () => {
  const seen: Seen[] = [];
  // Replies the fake server gives to waits, in order.
  let waits: string[] = [];
  let server: ReturnType<typeof Bun.serve>;
  let env: Record<string, string>;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const body = req.method === "GET" ? undefined : await req.json();
        seen.push({
          method: req.method,
          path: url.pathname + url.search,
          headers: req.headers,
          body,
        });
        if (url.pathname.includes("/nope"))
          return Response.json({ error: "not_found" }, { status: 404 });
        if (url.pathname.endsWith("/wait"))
          return Response.json({ reason: waits.shift() ?? "idle", seq: 7, state: "running" });
        if (url.pathname.endsWith("/text"))
          return Response.json({ text: "line 1\nline 2", seq: 7, state: "running" });
        if (url.pathname === "/api/terminals" && req.method === "POST")
          return Response.json({ terminal: { id: "t1" } }, { status: 201 });
        return Response.json({ terminals: [{ id: "t1" }] });
      },
    });
    env = { AOS_URL: `http://localhost:${server.port}` };
  });
  afterAll(() => server.stop(true));

  const aos = async (args: string[], files: Record<string, string> = {}) => {
    seen.length = 0;
    const out: string[] = [];
    const err: string[] = [];
    const io: Io = {
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      readFile: (path) => files[path] ?? "",
    };
    const code = await run(args, env, io);
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  test("create sends the prompt file's text, model, effort and Deck, with the app's Origin", async () => {
    const r = await aos(
      [
        "create",
        "--harness",
        "codex",
        "--location",
        "app",
        "--prompt-file",
        "brief.md",
        "--model",
        "m1",
        "--effort",
        "high",
        "--deck",
        "d1",
      ],
      { "brief.md": "Review this" },
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ id: "t1", deck: null });
    const [call] = seen;
    expect(call?.body).toEqual({
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
      harness: "codex",
      location: "app",
      prompt: "Review this",
      model: "m1",
      effort: "high",
      deck: "d1",
    });
    expect(call?.headers.get("origin")).toBe(env.AOS_URL);
    expect(call?.headers.get("content-type")).toBe("application/json");
  });

  test("read prints JSON, or only the text with --plain", async () => {
    expect(JSON.parse((await aos(["read", "t1"])).out)).toMatchObject({ seq: 7 });
    const plain = await aos(["read", "t1", "--lines", "50", "--plain"]);
    expect(plain.out).toBe("line 1\nline 2");
    expect(seen[0]?.path).toBe("/api/terminals/t1/text?lines=50");
  });

  test("send passes the text and its flags", async () => {
    const r = await aos(["send", "t1", "--text-file", "-", "--enter", "--interrupt"], {
      "-": "hi",
    });
    expect(r.code).toBe(0);
    expect(seen[0]?.body).toEqual({ text: "hi", enter: true, interrupt: true });
  });

  test("a wait past the server's cap is several waits; one that runs out exits 3", async () => {
    waits = ["timeout", "idle"];
    const long = await aos(["wait", "t1", "--after", "3", "--timeout-ms", "150000"]);
    expect(long.code).toBe(0);
    expect(seen.map((s) => s.body)).toEqual([
      { after: 3, timeoutMs: 100_000 },
      { after: 3, timeoutMs: 50_000 },
    ]);
    waits = ["timeout"];
    const short = await aos(["wait", "t1", "--timeout-ms", "100"]);
    expect(short.code).toBe(3);
    expect(JSON.parse(short.out)).toMatchObject({ reason: "timeout" });
    expect(seen).toHaveLength(1);
  });

  test("--until keeps waiting past quiet output until the text shows, or the terminal exits", async () => {
    waits = ["idle"];
    const found = await aos(["wait", "t1", "--until", "line 2"]);
    expect(found.code).toBe(0);
    expect(JSON.parse(found.out)).toMatchObject({ reason: "idle", found: true });
    expect(seen.map((s) => s.path)).toEqual([
      "/api/terminals/t1/wait",
      "/api/terminals/t1/text?lines=2000",
    ]);

    // Quiet twice without the text: the second wait asks for output newer than the first.
    waits = ["idle", "exit"];
    const gone = await aos(["wait", "t1", "--after", "1", "--until", "DONE_0"]);
    expect(gone.code).toBe(3);
    expect(JSON.parse(gone.out)).toMatchObject({ reason: "exit", found: false });
    const bodies = seen.filter((s) => s.path.endsWith("/wait")).map((s) => s.body);
    expect(bodies).toMatchObject([{ after: 1 }, { after: 7 }]);
  });

  test("server errors exit 1 and usage errors exit 2, both on stderr", async () => {
    const missing = await aos(["read", "nope"]);
    expect(missing).toMatchObject({ code: 1, out: "" });
    expect(missing.err).toContain("404 not_found");
    for (const args of [
      ["frobnicate"],
      ["send"],
      ["read", "a", "b"],
      ["read", "t1", "--lines", "abc"],
      ["list", "--bogus"],
      ["create", "--harness", "shell"],
      ["send", "t1", "--text", "a", "--text-file", "f"],
    ]) {
      const r = await aos(args);
      expect(r.code).toBe(2);
      expect(r.err).toContain("usage:");
    }
    expect(seen).toHaveLength(0);
  });

  test("--machine sends terminal commands through the hub's door; notes stay here", async () => {
    const send = await aos(["send", "t1", "--machine", "win", "--text", "hola"]);
    expect([send.code, seen.map((r) => r.path)]).toEqual([
      0,
      ["/api/machines/win/terminals/t1/send"],
    ]);
    // A long wait through the hub goes in slices under its relay deadline.
    const wait = await aos(["wait", "t1", "--machine", "win", "--timeout-ms", "120000"]);
    expect(wait.code).toBe(0);
    expect(seen.map((r) => (r.body as { timeoutMs: number }).timeoutMs)).toEqual([50_000]);
    const list = await aos(["list", "--machine", "win"]);
    expect([list.code, seen.map((r) => r.path)]).toEqual([0, ["/api/machines/win/terminals"]]);
    const notes = await aos(["notes", "search", "x", "--machine", "win"]);
    expect([notes.code, seen.length]).toEqual([2, 0]);
    expect(notes.err).toContain("--machine works with");
  });

  test("an unreachable server is an error, not a hang", async () => {
    const probe = Bun.serve({ port: 0, fetch: () => new Response() });
    const url = `http://localhost:${probe.port}`;
    probe.stop(true);
    const err: string[] = [];
    const code = await run(
      ["list"],
      { AOS_URL: url },
      {
        out: () => {},
        err: (s) => err.push(s),
        readFile: () => "",
      },
    );
    expect(code).toBe(1);
    expect(err.join()).toContain("cannot reach");
  });
});

test("coordination keeps managed identity and idempotency while sending a reply", async () => {
  const calls: { path: string; agent: string | null; body: unknown }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      calls.push({
        path: new URL(req.url).pathname,
        agent: req.headers.get("x-aos-agent-id"),
        body: req.method === "GET" ? null : await req.json(),
      });
      return Response.json({ id: "m1", from: "sender", to: "recipient" });
    },
  });
  try {
    const err: string[] = [];
    const code = await run(
      ["message", "reply", "m1", "--text", "Checked", "--request-id", "stable"],
      { AOS_URL: `http://localhost:${server.port}`, AOS_AGENT_ID: "recipient" },
      { out() {}, err: (s) => err.push(s), readFile: () => "" },
    );
    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(calls[1]).toEqual({
      path: "/api/coordination/messages",
      agent: "recipient",
      body: { requestId: "stable", to: "sender", text: "Checked", replyTo: "m1" },
    });
  } finally {
    server.stop(true);
  }
});

test("notes search prints one line per note, filtered and capped; read prints the note", async () => {
  const paths: string[] = [];
  const hit = (id: string, source: string, description: string | null) => ({
    id,
    source,
    title: id.split(":")[1],
    description,
    snippet: `the ${String.fromCharCode(2)}rack${String.fromCharCode(3)}\n  plan`,
  });
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      paths.push(url.pathname + url.search);
      if (url.pathname === "/api/memory/doc")
        return Response.json({ doc: { body: "# Plan\nbody" } });
      return Response.json({
        hits: [
          hit("notes:a.md", "notes", "About racks"),
          hit("claude-memory:p/b.md", "claude-memory", null),
          hit("claude-memory:p/c.md", "claude-memory", null),
        ],
      });
    },
  });
  const cli = async (args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(
      args,
      { AOS_URL: `http://localhost:${server.port}` },
      { out: (s) => out.push(s), err: (s) => err.push(s), readFile: () => "" },
    );
    return { code, out, err };
  };
  try {
    expect(await cli(["notes", "search", "rack", "plan&co"])).toEqual({
      code: 0,
      out: [
        "notes:a.md\ta.md: About racks",
        "claude-memory:p/b.md\tp/b.md: the rack plan",
        "claude-memory:p/c.md\tp/c.md: the rack plan",
      ],
      err: [],
    });
    expect(paths.at(-1)).toBe("/api/memory/search?q=rack%20plan%26co");
    const some = await cli([
      "notes",
      "search",
      "rack",
      "--source",
      "claude-memory",
      "--limit",
      "1",
    ]);
    expect(some.out).toEqual(["claude-memory:p/b.md\tp/b.md: the rack plan"]);
    expect((await cli(["notes", "read", "notes:a.md"])).out).toEqual(["# Plan\nbody"]);
    expect(paths.at(-1)).toBe("/api/memory/doc?id=notes%3Aa.md");
    expect((await cli(["notes", "search"])).code).toBe(2);
    expect((await cli(["notes", "read", "a", "b"])).code).toBe(2);
  } finally {
    server.stop(true);
  }
});

test("notes search says so on stderr when nothing matches", async () => {
  const server = Bun.serve({ port: 0, fetch: () => Response.json({ hits: [] }) });
  try {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(
      ["notes", "search", "nothing"],
      { AOS_URL: `http://localhost:${server.port}` },
      { out: (s) => out.push(s), err: (s) => err.push(s), readFile: () => "" },
    );
    expect({ code, out, err }).toEqual({ code: 0, out: [], err: ["aos: no notes match"] });
  } finally {
    server.stop(true);
  }
});

test("an error answered with a null body is reported, never a crash", async () => {
  const server = Bun.serve({ port: 0, fetch: () => new Response("null", { status: 502 }) });
  try {
    const err: string[] = [];
    const code = await run(
      ["list"],
      { AOS_URL: `http://localhost:${server.port}` },
      { out() {}, err: (s) => err.push(s), readFile: () => "" },
    );
    expect(code).toBe(1);
    expect(err.join()).toContain("502");
    expect(err.join()).not.toContain("null is not an object");
  } finally {
    server.stop(true);
  }
});

test("mail reads each account by its own id and proposes, never applies", async () => {
  const seen: { method: string; path: string; query: string; body: unknown }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.push({
        method: req.method,
        path: url.pathname,
        query: url.search,
        body: req.method === "POST" ? await req.json() : undefined,
      });
      if (url.pathname === "/api/mac/outlook/inbox")
        return Response.json({
          total: 9,
          messages: [
            {
              id: "42",
              messageId: "a@x.test",
              from: "Ana",
              subject: "Hola",
              at: "t",
              unread: true,
              flagged: false,
            },
          ],
        });
      if (url.pathname === "/api/google/inbox") return Response.json({ disabled: true });
      if (url.pathname === "/api/mail/personal/outside")
        return Response.json({
          total: 300,
          next: "p2",
          threads: [
            { id: "o1", from: "Banco", subject: "Extracto", at: "t", unread: false, snippet: "x" },
          ],
        });
      if (url.pathname === "/api/mail/work/proposals")
        return Response.json({ proposal: { id: 3, items: [{}, {}] } });
      return Response.json({ folders: [] });
    },
  });
  const cli = async (args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(
      args,
      { AOS_URL: `http://localhost:${server.port}` },
      {
        out: (s) => out.push(s),
        err: (s) => err.push(s),
        readFile: () => '{"items":[]}',
      },
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  try {
    const inbox = await cli(["mail", "inbox", "work"]);
    expect(JSON.parse(inbox.out)).toEqual({
      total: 9,
      mails: [
        { id: "a@x.test", from: "Ana", subject: "Hola", at: "t", unread: true, flagged: false },
      ],
    });
    // Fresh: the server's kept copy may predate the agent's run.
    expect(seen.at(-1)?.query).toBe("?fresh=1");
    expect((await cli(["mail", "profile", "work"])).code).toBe(0);
    expect(seen.at(-1)?.path).toBe("/api/mac/outlook/folders");
    expect((await cli(["mail", "decisions", "personal"])).code).toBe(0);
    expect(seen.at(-1)?.path).toBe("/api/mail/personal/decisions");
    const outside = await cli(["mail", "outside", "personal", "--page", "p1"]);
    expect(JSON.parse(outside.out)).toEqual({
      total: 300,
      next: "p2",
      mails: [{ id: "o1", from: "Banco", subject: "Extracto", at: "t", unread: false }],
    });
    expect(seen.at(-1)?.query).toBe("?page=p1");
    const off = await cli(["mail", "inbox", "personal"]);
    expect([off.code, off.err]).toEqual([1, "aos: Google is off in Agentic OS"]);
    const proposed = await cli(["mail", "propose", "work", "--input-file", "plan.json"]);
    expect(JSON.parse(proposed.out)).toMatchObject({ proposal: 3, items: 2 });
    expect(seen.at(-1)).toEqual({
      method: "POST",
      path: "/api/mail/work/proposals",
      query: "",
      body: { items: [] },
    });
    expect((await cli(["mail", "propose", "work"])).code).toBe(2);
    expect((await cli(["mail", "inbox", "home"])).code).toBe(2);
    expect(seen.some((s) => s.path.includes("apply"))).toBe(false);
  } finally {
    server.stop(true);
  }
});

test("transcript prints the text and proposes, never decides", async () => {
  const seen: { method: string; path: string; body: unknown }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.push({
        method: req.method,
        path: url.pathname,
        body: req.method === "POST" ? await req.json() : undefined,
      });
      if (req.method === "POST")
        return Response.json({ proposals: { items: [{ kind: "action" }, { kind: "memory" }] } });
      return Response.json({ transcript: { status: "ready", markdown: "[00:00:01] me: hola" } });
    },
  });
  const cli = async (args: string[]) => {
    const out: string[] = [];
    const code = await run(
      args,
      { AOS_URL: `http://localhost:${server.port}` },
      { out: (s) => out.push(s), err: () => {}, readFile: () => '{"summary":"","items":[]}' },
    );
    return { code, out: out.join("\n") };
  };
  try {
    expect(await cli(["transcript", "show", "r 1"])).toEqual({
      code: 0,
      out: "[00:00:01] me: hola",
    });
    expect(seen.at(-1)?.path).toBe("/api/transcripts/r%201");
    const proposed = await cli(["transcript", "propose", "r1", "--input-file", "p.json"]);
    expect(JSON.parse(proposed.out)).toMatchObject({ decisions: 0, actions: 1, memories: 1 });
    expect(seen.at(-1)).toEqual({
      method: "POST",
      path: "/api/transcripts/r1/proposals",
      body: { summary: "", items: [] },
    });
    expect((await cli(["transcript", "propose", "r1"])).code).toBe(2);
    expect((await cli(["transcript", "decide", "r1"])).code).toBe(2);
    expect((await cli(["transcript", "show"])).code).toBe(2);
  } finally {
    server.stop(true);
  }
});

test("room and crew act on the caller's own crew; the lead proposes, never decides", async () => {
  const seen: { method: string; path: string; agent: string | null; body: unknown }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.push({
        method: req.method,
        path: url.pathname + url.search,
        agent: req.headers.get("x-aos-agent-id"),
        body: req.method === "POST" ? await req.json() : undefined,
      });
      if (url.pathname === "/api/crews/self")
        return Response.json({ crew: "c1", role: "lead", lead: "lead" });
      // A server older than the CLI answers without `reached`.
      if (
        url.pathname === "/api/crews/c1/posts" &&
        (seen.at(-1)?.body as { text?: string })?.text === "old"
      )
        return Response.json({ id: "p8" }, { status: 201 });
      if (url.pathname === "/api/crews/c1/posts")
        return Response.json(
          {
            id: "p9",
            reached: ["writer"],
            later: ["api"],
            unmatched: ["ghost"],
            unread: ["p7", "p8"],
          },
          { status: 201 },
        );
      if (req.method === "POST") return Response.json({ id: "p9" }, { status: 201 });
      return Response.json({
        name: "Docs",
        status: "running",
        members: [
          { role: "lead", terminalState: "running", state: "launched" },
          { role: "writer", terminalState: null, state: "uncertain" },
        ],
        posts: [
          { id: "p1", fromRole: "user", kind: "post", text: "go", deliveries: [{ role: "lead" }] },
          {
            id: "p2",
            fromRole: "writer",
            kind: "post",
            text: "@lead done",
            deliveries: [{ role: "lead" }],
            addressed: ["lead"],
            replyTo: "p1",
          },
          // From before posts stored their addressees.
          { id: "p3", fromRole: "writer", kind: "post", text: "@all old post", deliveries: [] },
        ],
      });
    },
  });
  const cli = async (args: string[]) => {
    const out: string[] = [];
    const code = await run(
      args,
      { AOS_URL: `http://localhost:${server.port}`, AOS_AGENT_ID: "t1" },
      { out: (s) => out.push(s), err: () => {}, readFile: () => "Check every link" },
    );
    return { code, out: out.join("\n") };
  };
  try {
    const posted = await cli(["room", "post", "--text", "@writer go", "--request-id", "r1"]);
    expect(posted).toEqual({
      code: 0,
      out: "posted p9 · wakes: @writer · reads it on next wake: @api\nno member is @ghost yet\nunread posts to you were waiting: p7, p8. Read them (room read) and correct this post if they change it.",
    });
    expect(seen.at(-1)).toEqual({
      method: "POST",
      path: "/api/crews/c1/posts",
      agent: "t1",
      body: { requestId: "r1", text: "@writer go" },
    });
    const read = await cli(["room", "read", "--since", "p0"]);
    expect(seen.at(-1)?.path).toBe("/api/crews/c1?paths=1&since=p0");
    expect(read.out).toBe(
      'Room "Docs" · running · @lead (you) running, @writer uncertain\n\n[p1] @user\ngo\n\n[p2] @writer → @lead ↳ p1 (for you)\n@lead done\n\n[p3] @writer → @all (for you)\n@all old post',
    );
    await cli(["room", "post", "--text", "@writer yes", "--reply", "p2", "--request-id", "r2"]);
    expect(seen.at(-1)?.body).toEqual({ requestId: "r2", text: "@writer yes", replyTo: "p2" });
    await cli(["crew", "propose", "--member", "tester", "--mission-file", "m.md", "--why", "w"]);
    expect(seen.at(-1)?.body).toMatchObject({
      proposal: { kind: "member", role: "tester", mission: "Check every link", why: "w" },
    });
    await cli(["crew", "propose", "--task", "Fix links", "--to", "writer", "--why", "dead"]);
    expect(seen.at(-1)?.body).toMatchObject({
      proposal: { kind: "task", to: "writer", text: "Fix links", why: "dead" },
    });
    await cli(["crew", "propose", "--ask", "Which DB?", "--option", "sqlite", "--option", "pg"]);
    expect(seen.at(-1)?.body).toMatchObject({
      proposal: { kind: "ask", question: "Which DB?", options: ["sqlite", "pg"] },
    });
    const ask = ["crew", "propose", "--ask", "Which DB?", "--option", "a", "--option", "b"];
    await cli([...ask, "--recommend", "2"]);
    expect(seen.at(-1)?.body).toMatchObject({ proposal: { recommend: 1 } });
    await cli(["crew", "propose", "--remove", "writer", "--why", "done"]);
    const proposal = () => (seen.at(-1)?.body as { proposal?: unknown })?.proposal;
    expect(proposal()).toEqual({ kind: "remove", role: "writer", why: "done" });
    await cli(["crew", "propose", "--replace", "writer", "--why", "stuck"]);
    expect(proposal()).toEqual({ kind: "replace", role: "writer", why: "stuck" });
    await cli(["crew", "propose", "--replace", "writer", "--mission-file", "m.md", "--why", "s"]);
    expect(seen.at(-1)?.body).toMatchObject({
      proposal: { kind: "replace", role: "writer", mission: "Check every link" },
    });
    const calls = seen.length;
    expect((await cli(["crew", "propose", "--remove", "writer"])).code).toBe(2);
    expect(
      (await cli(["crew", "propose", "--remove", "a", "--replace", "b", "--why", "c"])).code,
    ).toBe(2);
    expect((await cli(["crew", "propose", "--ask", "q", "--option", "only"])).code).toBe(2);
    expect((await cli(["crew", "propose", "--ask", "q", "--task", "t", "--why", "w"])).code).toBe(
      2,
    );
    expect((await cli(["crew", "propose", "--task", "x", "--why", "y"])).code).toBe(2);
    expect(
      (await cli(["crew", "propose", "--member", "a", "--task", "b", "--why", "c"])).code,
    ).toBe(2);
    expect((await cli(["crew", "decide", "p1"])).code).toBe(2);
    expect((await cli(["room", "post"])).code).toBe(2);
    expect((await cli([...ask, "--recommend", "3"])).code).toBe(2);
    // A usage error sends no request at all.
    expect(seen).toHaveLength(calls);
    // A server older than the CLI says nothing of whom it reached: no "reached nobody".
    expect(await cli(["room", "post", "--text", "old"])).toEqual({ code: 0, out: "posted p8" });
  } finally {
    server.stop(true);
  }
});

test("a held call lifts Bun's own fetch timeout: an ask waits as long as its signal lets it", async () => {
  // Bun's fetch drops a request after about 6 minutes without a byte; the hook then sent the
  // ask again and the page saw a new one. Too long to wait for here, and
  // BUN_CONFIG_HTTP_IDLE_TIMEOUT does not shorten it in a child: the option is checked, and a
  // 400 s bench (2026-11-18, Bun 1.4.2) showed it holds where the default drops at 360 s.
  const server = Bun.serve({ port: 0, fetch: () => Response.json({ decision: null }) });
  const real = globalThis.fetch;
  const inits: (RequestInit & { timeout?: unknown })[] = [];
  globalThis.fetch = ((input: Request | string | URL, init?: RequestInit) => {
    inits.push(init ?? {});
    return real(input, init);
  }) as typeof fetch;
  try {
    const payload = {
      hook_event_name: "PermissionRequest",
      session_id: "0b0f6c1e-3f0e-4d55-9a53-6f3d1c2b7a10",
      tool_name: "AskUserQuestion",
      tool_input: {},
    };
    const code = await run(
      ["ask-hook"],
      { AOS_URL: `http://localhost:${server.port}`, AOS_AGENT_ID: "t1" },
      { out() {}, err() {}, readFile: () => JSON.stringify(payload) },
    );
    expect(code).toBe(0);
    expect(inits).toHaveLength(1);
    expect(inits[0]?.timeout).toBe(false);
    expect(inits[0]?.signal).toBeInstanceOf(AbortSignal);
  } finally {
    globalThis.fetch = real;
    server.stop(true);
  }
});

test("crew launch sends the dialog's body; the place is the caller's terminal unless named", async () => {
  const seen: { method: string; path: string; agent: string | null; body: unknown }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const body = req.method === "POST" ? await req.json() : undefined;
      seen.push({
        method: req.method,
        path: url.pathname,
        agent: req.headers.get("x-aos-agent-id"),
        body,
      });
      if (url.pathname === "/api/coordination/self") {
        const agent = req.headers.get("x-aos-agent-id");
        return Response.json({ id: agent ?? "user", terminal: agent ? { location: "app" } : null });
      }
      const b = body as { requestId: string; name: string };
      return Response.json({ id: b.requestId, name: b.name, status: "launching" }, { status: 201 });
    },
  });
  const cli = async (args: string[], agent?: string) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(
      args,
      { AOS_URL: `http://localhost:${server.port}`, ...(agent && { AOS_AGENT_ID: agent }) },
      { out: (s) => out.push(s), err: (s) => err.push(s), readFile: () => "" },
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  try {
    const base = ["crew", "launch", "--name", "Docs", "--purpose", "Fix the guide"];
    const lead = await cli([...base, "--request-id", "00000000-0000-4000-8000-000000000001"], "t1");
    expect(lead.code).toBe(0);
    expect(lead.out).toStartWith(
      'launched crew 00000000-0000-4000-8000-000000000001 "Docs" in app · launching · @lead',
    );
    expect(seen.at(-1)).toEqual({
      method: "POST",
      path: "/api/crews",
      agent: "t1",
      body: {
        requestId: "00000000-0000-4000-8000-000000000001",
        name: "Docs",
        purpose: "Fix the guide",
        location: "app",
        slots: [{ role: "lead", harness: "claude", model: "opus", effort: "medium" }],
      },
    });

    // Its own agents, with missions, at a place it names: no lookup of the caller.
    seen.length = 0;
    const team = await cli([
      ...base,
      "--location",
      "env-7",
      "--slot",
      "lead=claude",
      "--slot",
      "api=codex:gpt-5.4:high",
      "--mission",
      "api=Add the export route",
    ]);
    expect(team.code).toBe(0);
    expect(seen.map((s) => s.path)).toEqual(["/api/crews"]);
    expect(seen[0]?.body).toMatchObject({
      location: "env-7",
      slots: [
        { role: "lead", harness: "claude" },
        {
          role: "api",
          harness: "codex",
          model: "gpt-5.4",
          effort: "high",
          mission: "Add the export route",
        },
      ],
    });

    // A budget: dollars, minutes or both.
    expect((await cli([...base, "--budget", "$20", "--minutes", "90"], "t1")).code).toBe(0);
    expect(seen.at(-1)?.body).toMatchObject({ budget: { usd: 20, minutes: 90 } });
    expect((await cli([...base, "--minutes", "45"], "t1")).code).toBe(0);
    expect(seen.at(-1)?.body).toMatchObject({ budget: { minutes: 45 } });

    // Usage errors, all before a request; a shell outside an agent must name the place.
    seen.length = 0;
    expect((await cli([...base, "--budget", "lots"], "t1")).code).toBe(2);
    expect((await cli([...base, "--minutes", "1.5"], "t1")).code).toBe(2);
    expect((await cli([...base, "--budget", "0"], "t1")).code).toBe(2);
    expect((await cli(["crew", "launch", "--name", "Docs"])).code).toBe(2);
    expect((await cli([...base, "--slot", "Lead=claude"])).code).toBe(2);
    expect((await cli([...base, "--slot", "lead=gemini"])).code).toBe(2);
    expect((await cli([...base, "--mission", "qa=test it"], "t1")).code).toBe(2);
    expect((await cli([...base, "--mission", "lead=a", "--mission", "lead=b"], "t1")).code).toBe(2);
    expect((await cli([...base, "--mission", "lead= "], "t1")).code).toBe(2);
    expect((await cli([...base, "--slot", "lead=claude:opus:loud"], "t1")).code).toBe(2);
    expect((await cli([...base, "--slot", "a=claude", "--slot", "a=codex"], "t1")).code).toBe(2);
    expect((await cli([...base, "--mission", `lead=${"x".repeat(5000)}`], "t1")).code).toBe(2);
    expect(seen).toEqual([]);
    const shell = await cli(base);
    expect(shell.code).toBe(2);
    expect(shell.err).toContain("needs --location outside an agent's terminal");
    expect(seen.map((s) => s.path)).toEqual(["/api/coordination/self"]);
    // A model id may hold ":"; its last part is the effort only when it is a word.
    expect(
      (await cli([...base, "--slot", "lead=claude", "--slot", "local=claude:qwen3:8b"], "t1")).code,
    ).toBe(0);
    expect(JSON.stringify(seen.at(-1)?.body)).toContain('"model":"qwen3:8b"');
  } finally {
    server.stop(true);
  }
});

test("pains takes options only, and says so", async () => {
  const err: string[] = [];
  const io: Io = { out: () => {}, err: (s) => err.push(s), readFile: () => "" };
  expect(await run(["pains", "extra"], {}, io)).toBe(2);
  expect(err.join("\n")).toContain("pains takes no argument");
});

test("writeAll waits out a full pipe and never drops bytes", async () => {
  const got: number[] = [];
  let calls = 0;
  const write = ((_fd: number, b: Buffer) => {
    calls++;
    if (calls === 2) throw Object.assign(new Error("full"), { code: "EAGAIN" });
    const n = Math.min(3, b.length);
    got.push(...b.subarray(0, n));
    return n;
  }) as unknown as typeof import("node:fs").writeSync;
  writeAll(1, "abcdefgh", write);
  expect(Buffer.from(got).toString()).toBe("abcdefgh");
  expect(() =>
    writeAll(1, "x", (() => {
      throw Object.assign(new Error("gone"), { code: "EPIPE" });
    }) as never),
  ).toThrow("gone");
});

test("a large output reaches a slow pipe whole before the process exits", async () => {
  const code = `import {writeAll} from "${import.meta.dir}/aos.ts"; writeAll(1, "x".repeat(600000)); process.exit(0)`;
  const p = Bun.spawn(["bun", "-e", code], { stdout: "pipe" });
  await Bun.sleep(200);
  expect((await new Response(p.stdout).text()).length).toBe(600000);
});

test("stdout ignores a reader that closed early, and fails on any other error", () => {
  const fail = (code: string) => () => {
    throw Object.assign(new Error(code), { code });
  };
  expect(() => outTo(fail("EPIPE"))("x")).not.toThrow();
  expect(() => outTo(fail("EBADF"))("x")).toThrow("EBADF");
});
