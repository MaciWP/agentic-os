import { expect, test } from "bun:test";
import { failQuery, renderWith } from "../../test-render.tsx";
import { AgentsPage } from "../monitor/page.tsx";
import { CoordinationPage } from "./page.tsx";

const empty = {
  revision: 0,
  agents: [],
  messages: [],
  consultations: [],
  reservations: [],
  audit: [],
};
test("coordination stays inside Agents and keeps the activity view reachable", async () => {
  const html = await renderWith(<AgentsPage search={{ s: "messages" }} />, [
    [["coordination"], empty],
  ]);
  for (const name of [
    "Activity",
    "Consultations",
    "Messages",
    "Reservations",
    "No messages yet",
    "Send message",
  ])
    expect(html).toContain(name);
  expect(html).toContain("Delivered means written to the terminal");
});
test("reservations explain the cooperative limit and preserve orphaned owners", async () => {
  const html = await renderWith(<CoordinationPage section="reservations" />, [
    [
      ["coordination"],
      {
        ...empty,
        reservations: [
          {
            id: "r",
            owner: "lost-agent",
            generation: "g",
            root: "/repo",
            path: "/repo/src/api/code.ts",
            reason: "API",
            status: "orphaned",
            createdAt: new Date(Date.now() - 3 * 60_000).toISOString(),
          },
        ],
      },
    ],
  ]);
  expect(html).toContain("Orphaned");
  expect(html).toContain("do not stop an editor from changing it");
  expect(html).toContain('aria-label="Release src/api/code.ts in repo"');
  expect(html).toContain("Release all orphaned");
  expect(html).toContain(">Release all<");
  // The tree: the folder chain as one row, the file under it; its age from createdAt.
  expect(html).toContain("src/api/");
  expect(html).toContain(">code.ts<");
  expect(html).toContain("3 min. ago");
  expect(html).not.toContain("History");
});
test("bulk release: all always, orphaned only with orphans, per project with several", async () => {
  const held = (id: string, root: string) => ({
    id,
    owner: "a1",
    generation: "g",
    root,
    path: `${root}/src/${id}.ts`,
    reason: "live work",
    status: "active",
    createdAt: new Date().toISOString(),
  });
  const one = await renderWith(<CoordinationPage section="reservations" />, [
    [["coordination"], { ...empty, reservations: [held("x", "/repo")] }],
  ]);
  expect(one).toContain('aria-label="Release src/x.ts in repo"');
  expect(one).toContain(">Release all<");
  expect(one).not.toContain("Release all orphaned");
  // One project: the header's "Release all" already covers it.
  expect(one).not.toContain("Release all in");
  const two = await renderWith(<CoordinationPage section="reservations" />, [
    [["coordination"], { ...empty, reservations: [held("x", "/repo"), held("y", "/other")] }],
  ]);
  expect(two).toContain('aria-label="Release all in repo"');
  expect(two).toContain('aria-label="Release all in other"');
});
test("released reservations fold under the list as history", async () => {
  const html = await renderWith(<CoordinationPage section="reservations" />, [
    [
      ["coordination"],
      {
        ...empty,
        agents: [{ id: "a1", harness: "codex", state: "running", name: null, location: "repo" }],
        audit: [
          {
            actor: "user",
            owner: "a1",
            path: "/repo/src/x.ts",
            action: "release",
            at: new Date().toISOString(),
          },
        ],
      },
    ],
  ]);
  expect(html).toContain("No reserved files.");
  expect(html).toContain("<details");
  expect(html).toContain("History");
  expect(html).toMatch(/You<\/span>released/);
  expect(html).toContain("held by Codex");
});
test("messages group by thread and the open thread shows bubbles with delivery words", async () => {
  const msg = (id: string, from: string, to: string, min: number, status: string) => ({
    id,
    requestId: id,
    from,
    to,
    threadId: "t1",
    createdAt: new Date(Date.UTC(2026, 9, 26, 10, min)).toISOString(),
    status,
    error: null,
    preview: `text ${id}`,
  });
  const html = await renderWith(<CoordinationPage section="messages" />, [
    [
      ["coordination"],
      {
        ...empty,
        agents: [{ id: "c1", harness: "claude", state: "running", name: null, location: "repo" }],
        messages: [msg("m2", "c1", "user", 2, "delivered"), msg("m1", "user", "c1", 1, "answered")],
      },
    ],
  ]);
  // One thread, two bubbles, oldest first, each with its state as a word for readers.
  expect(html.match(/aria-pressed="true"/g)?.length).toBeGreaterThanOrEqual(1);
  expect(html.indexOf("text m1")).toBeLessThan(html.lastIndexOf("text m2"));
  expect(html).toContain('<span class="sr-only">Answered</span>');
  expect(html).toContain('<span class="sr-only">Delivered</span>');
  expect(html).toContain('data-harness="claude"');
  // The agent wrote to the user, so the form answers in the thread.
  expect(html).toContain("Replies in this thread.");
  expect(html).toContain(">Reply<");
});
test("a consultation's answers sit side by side with their cost and tokens", async () => {
  const attempt = (harness: string, usage: Record<string, unknown> | null) => ({
    id: `a-${harness}`,
    participant: { harness, model: `m-${harness}` },
    kind: "opinion",
    state: "succeeded",
    startedAt: "2026-10-26T10:00:00.000Z",
    endedAt: "2026-10-26T10:02:00.000Z",
    result: `answer from ${harness}`,
    error: null,
    usage,
  });
  const attempts = [
    attempt("claude", { input_tokens: 10, output_tokens: 2000, total_cost_usd: 0.1 }),
    attempt("codex", null),
  ];
  const q = {
    id: "q",
    author: "user",
    input: {
      requestId: "r",
      location: "repo",
      prompt: "Is it safe?",
      context: "",
      participants: [],
      timeoutMs: 600_000,
    },
    contextText: "",
    createdAt: new Date().toISOString(),
    state: "finished",
    approvedAt: null,
    fingerprint: null,
    snapshot: null,
    snapshotInfo: null,
    source: "/repo",
    error: null,
    attempts,
  };
  const html = await renderWith(<CoordinationPage section="consultations" />, [
    [
      ["coordination"],
      {
        ...empty,
        consultations: [
          {
            id: "q",
            author: "user",
            createdAt: q.createdAt,
            state: "finished",
            prompt: "Is it safe?",
            location: "repo",
            attempts: attempts.map(({ result, usage, ...a }) => ({ ...a, hasResult: true })),
          },
        ],
      },
    ],
    [["coordination", "consultation", "q"], q],
  ]);
  expect(html).toContain("--n:2");
  expect(html).toContain("$0.10 · input 10 · output 2 k · 2 min");
  expect(html).toContain("answer from codex");
  expect(html).toContain('<span class="sr-only">Codex</span>');
  expect(html).toContain("Finished");
});
test("coordination fetch failure is never rendered as an empty list", async () => {
  const html = await renderWith(
    <CoordinationPage section="consultations" />,
    [],
    failQuery(["coordination"]),
  );
  expect(html).toContain('role="alert"');
  expect(html).not.toContain("No consultations yet");
});
