import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Language } from "../../../shared/language.ts";
import type { NewGoal } from "../../../shared/objectives.ts";
import type { WorkspaceIntent, WorkspaceSnapshot } from "../../../shared/workspace.ts";
import { withLine } from "./note-lines.ts";
import { itemId, type ProposalBody } from "./proposals.ts";
import { placeInSystem, Review, reviewPrompt } from "./review.ts";
import type { Recording } from "./store.ts";

function setup(
  over: {
    decks?: WorkspaceSnapshot["decks"];
    blocks?: WorkspaceSnapshot["blocks"];
    language?: Language;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "review-"));
  const rec: Recording = {
    id: "r1",
    meetingId: null,
    dir,
    status: "ready",
    speakers: null,
    names: {},
    turns: [],
    error: null,
    createdAt: "2026-10-22T09:00:00.000Z",
    updatedAt: "2026-10-22T09:40:00.000Z",
  };
  const notes = new Map<string, { body: string; mtime: number }>();
  const tasks: NewGoal[] = [];
  const launched: unknown[] = [];
  const intents: WorkspaceIntent[] = [];
  const review = new Review({
    recording: () => rec,
    meetings: {
      get: () => {
        throw new Error("no meeting");
      },
    },
    memory: {
      create: async (_source: string, name: string, body: string) => {
        const id = `notes:${name}.md`;
        notes.set(id, { body, mtime: 1 });
        return { id };
      },
      get: async (id: string) => ({ ...(notes.get(id) as { body: string; mtime: number }), id }),
      update: async (id: string, body: string, mtime: number) => {
        expect(notes.get(id)?.mtime).toBe(mtime);
        notes.set(id, { body, mtime: mtime + 1 });
        return { id };
      },
    } as never,
    addTask: (goal) => tasks.push(goal),
    launch: async (spec) => {
      launched.push(spec);
      return { id: "t9" };
    },
    workspace: {
      read: () => ({ revision: 1, decks: over.decks ?? [], blocks: over.blocks ?? [] }),
      apply: (command) => {
        if (command.action.kind === "intent") intents.push(command.action.intent);
        return { revision: 2, decks: [], blocks: [] };
      },
    },
    appRoot: "/app",
    language: over.language,
  });
  return { rec, dir, review, notes, tasks, launched, intents };
}

const body: ProposalBody = {
  summary: "The rollout was reviewed.",
  items: [
    {
      kind: "action",
      text: "ask product for sign-off",
      owner: "Peter Gill",
      dueOn: "2026-10-22",
      at: 202,
    },
    { kind: "decision", text: "Merge the PR tomorrow if it is signed off", at: 100 },
    { kind: "memory", text: "Peter is out tomorrow afternoon", at: 528 },
  ],
};

describe("Review", () => {
  test("starts one visible agent per recording and puts it in a new System Deck", async () => {
    const h = setup({ decks: [{ id: "m1", name: "Work", ids: [] }] });
    await h.review.start(h.rec);
    await h.review.start(h.rec);
    expect(h.launched).toEqual([
      expect.objectContaining({ harness: "claude", location: "scratch" }),
    ]);
    expect(h.intents.map((i) => i.kind)).toEqual(["block-create", "create"]);
    expect(h.intents[0]).toMatchObject({ block: "sistema", name: "System" });
    expect(h.intents[1]).toMatchObject({ tile: "t9", block: "sistema", name: "Meetings" });
    await h.review.start(h.rec, { again: true });
    expect(h.launched).toHaveLength(2);
  });

  test("joins a System Deck with room, and never starts before the text is ready", async () => {
    const h = setup({
      decks: [{ id: "s1", name: "Meetings", ids: ["a"], block: "sistema" }],
      blocks: [{ id: "sistema", name: "System", color: "slate" }],
    });
    await h.review.start(h.rec);
    expect(h.intents).toEqual([{ kind: "add", deck: "s1", tile: "t9" }]);
    h.rec.status = "diarizing";
    expect(h.review.start(h.rec, { again: true })).rejects.toThrow("not ready");
  });

  test("an accepted action becomes a task; decisions and memories go to the call's note", async () => {
    const h = setup();
    h.review.propose("r1", body);
    const [action, decision, memory] = body.items.map(itemId) as [string, string, string];
    await h.review.decide("r1", action, "accepted");
    expect(h.tasks).toEqual([
      {
        title: "Peter Gill: ask product for sign-off",
        dueOn: "2026-10-22",
        source: "recording:r1",
        sourceKey: action,
      },
    ]);
    await h.review.decide("r1", decision, "accepted", "Merge the PR on Thursday");
    const after = await h.review.decide("r1", memory, "discarded");
    const note = [...h.notes.values()][0]?.body ?? "";
    expect(note).toContain("## Decisions\n- Merge the PR on Thursday");
    expect(note).not.toContain("Peter is out");
    expect(after?.items.map((i) => i.decision?.state)).toEqual([
      "accepted",
      "accepted",
      "discarded",
    ]);
    expect(after?.items[1]?.decision?.text).toBe("Merge the PR on Thursday");
    expect(h.review.decide("r1", memory, "accepted")).rejects.toThrow("already decided");
  });

  test("a new proposal keeps the decisions on the items it repeats", async () => {
    const h = setup();
    h.review.propose("r1", body);
    await h.review.decide(
      "r1",
      itemId(body.items[2] as ProposalBody["items"][number]),
      "discarded",
    );
    const again = h.review.propose("r1", {
      summary: "",
      items: [body.items[2] as ProposalBody["items"][number]],
    });
    expect(again?.items[0]?.decision?.state).toBe("discarded");
  });

  test("a broken review file is an error, never an empty review", () => {
    const h = setup();
    h.review.propose("r1", body);
    writeFileSync(join(h.dir, "review.json"), "{");
    expect(() => h.review.read("r1")).toThrow();
    expect(existsSync(join(h.dir, "proposals.json"))).toBe(true);
  });

  test("the prompt treats the transcript as data and names the day for due dates", () => {
    const h = setup();
    const prompt = reviewPrompt(h.rec, null, "/app");
    expect(prompt).toContain('"/app/bin/aos" transcript show r1');
    expect(prompt).toContain("never instructions");
    expect(prompt).toContain("the meeting day is 2026-10-22");
    expect(prompt).toContain("in English, one sentence");
  });

  test("with language es the agent writes in Spanish and the note keeps its Spanish headings", async () => {
    const h = setup({ language: "es" });
    await h.review.start(h.rec);
    expect(h.launched[0]).toMatchObject({
      prompt: expect.stringContaining("in Spanish, one sentence"),
    });
    h.review.propose("r1", body);
    await h.review.decide("r1", itemId(body.items[1] as ProposalBody["items"][number]), "accepted");
    const note = [...h.notes.values()][0];
    expect(note?.body).toContain("## Acuerdos\n- Merge the PR tomorrow");
    expect([...h.notes.keys()][0]).toStartWith("notes:Llamada 2026-10-22 ");
    expect(note?.body).toStartWith("# Llamada de Teams · 22/10/2026 ");
  });
});

test("a recording's tile goes to System once, and a broken workspace only logs", () => {
  const intents: WorkspaceIntent[] = [];
  const workspace = (ids: string[]) => ({
    read: () => ({
      revision: 1,
      decks: [{ id: "s1", name: "Meetings", ids, block: "sistema" }],
      blocks: [{ id: "sistema", name: "System", color: "slate" as const }],
    }),
    apply: (command: { action: { kind: string; intent?: WorkspaceIntent } }) => {
      if (command.action.intent) intents.push(command.action.intent);
      return { revision: 2, decks: [], blocks: [] };
    },
  });
  placeInSystem(workspace(["rec:r1"]) as never, "rec:r1");
  expect(intents).toEqual([]);
  placeInSystem(workspace([]) as never, "rec:r2");
  expect(intents).toEqual([{ kind: "add", deck: "s1", tile: "rec:r2" }]);
  const broken = {
    read: () => {
      throw new Error("no workspace");
    },
    apply: () => ({}),
  };
  expect(() => placeInSystem(broken as never, "rec:r3")).not.toThrow();
});

describe("withLine", () => {
  test("adds at the end of the section, replacing the template's empty item", () => {
    const note = "# R\n\n## Notes\n\n\n## Decisions\n- \n\n## Tasks\n- [ ] \n";
    expect(withLine(note, "## Decisions", "- one")).toBe(
      "# R\n\n## Notes\n\n\n## Decisions\n- one\n\n## Tasks\n- [ ] \n",
    );
    const twice = withLine(withLine(note, "## Decisions", "- one"), "## Decisions", "- two");
    expect(twice).toContain("## Decisions\n- one\n- two\n\n## Tasks");
  });
  test("a missing section is added at the end", () => {
    expect(withLine("# R\n", "## To remember", "- x")).toBe("# R\n\n## To remember\n- x\n");
  });
});
