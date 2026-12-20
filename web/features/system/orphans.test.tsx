import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { Orphan } from "../../../shared/orphans.ts";
import { failQuery, renderWith } from "../../test-render.tsx";
import { OrphanList, OrphansSection, orphanId, orphansQueryFn } from "./orphans.tsx";

const orphan = (over: Partial<Orphan> = {}): Orphan => ({
  pid: 4242,
  startedAt: "2026-12-06T10:00:00Z",
  command: "codex app-server",
  family: "codex",
  ageS: 3 * 3600 + 120,
  footprintMb: 465.4,
  reason: "parentless",
  ...over,
});

const list = (props: Partial<Parameters<typeof OrphanList>[0]> = {}) =>
  renderToStaticMarkup(
    <OrphanList
      orphans={[orphan()]}
      error={null}
      stopping={null}
      stopError={null}
      onStop={() => {}}
      {...props}
    />,
  );

describe("OrphanList", () => {
  test("none: the section is not drawn", () => {
    expect(list({ orphans: [] })).toBe("");
  });

  test("each orphan: its command, age, memory, why it is one and a Close button", () => {
    const html = list({
      orphans: [
        orphan(),
        orphan({ pid: 7, reason: "hostChildWithoutTerminal", footprintMb: null, ageS: 150 }),
      ],
    });
    expect(html).toContain("Orphan processes (2)");
    expect(html).toContain("codex app-server");
    expect(html).toContain("3 h 2 min · 465\u00a0MB");
    expect(html).toContain("No parent · pid 4242");
    expect(html).toContain("Left by the PTY host, no terminal · pid 7");
    expect(html).toContain("3 min · memory unknown");
    expect(html.match(/>Close…</g)).toHaveLength(2);
  });

  test("a failed read is said, never drawn as no orphans", () => {
    const html = list({ orphans: undefined, error: "ps failed" });
    expect(html).toContain("Could not list them: ps failed");
  });

  test("a failed refetch keeps the list and says it is not updated", () => {
    const html = list({ error: "ps failed" });
    expect(html).toContain("Not updated: ps failed");
    expect(html).toContain("codex app-server");
  });

  test("the one being closed says so and cannot be pressed again; a failed close says why", () => {
    const two = [orphan(), orphan({ pid: 7, startedAt: "2026-12-06T11:00:00Z" })];
    // While one stops, no other can be started: each stop keeps its own outcome on screen.
    const html = list({ orphans: two, stopping: orphanId(orphan()) });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Closing…</);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Close…</);
    expect(html).toContain("Closing codex (pid 4242)…");
    expect(list({ stopError: { id: orphanId(orphan()), text: "not the same process" } })).toContain(
      "Not closed: not the same process",
    );
  });
});

describe("useOrphans", () => {
  test("a machine without the list (501 unsupported) shows no section; another error is one", async () => {
    const real = globalThis.fetch;
    const answer = (status: number, body: unknown) => {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch;
    };
    try {
      const client = new QueryClient();
      const run = () =>
        client.fetchQuery({ queryKey: ["probe", Math.random()], queryFn: orphansQueryFn });
      answer(501, { error: "unsupported" });
      expect(await run()).toEqual({ orphans: [] });
      answer(500, { error: "internal", detail: "ps failed" });
      await expect(run()).rejects.toThrow();
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe("OrphansSection", () => {
  test("reads the list from its query", async () => {
    const html = await renderWith(<OrphansSection />, [
      [["system", "orphans"], { orphans: [orphan()] }],
    ]);
    expect(html).toContain("codex app-server");
  });

  test("a failed read shows the error", async () => {
    const html = await renderWith(<OrphansSection />, [], failQuery(["system", "orphans"]));
    expect(html).toContain("Could not list them: read failed");
  });
});
