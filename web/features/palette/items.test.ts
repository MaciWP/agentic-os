import { describe, expect, test } from "bun:test";
import { projects } from "../projects/test-fixtures.ts";
import { terminal } from "../terminals/test-fixtures.ts";
import { buildItems, matchItems } from "./items.ts";

const items = buildItems({
  terminals: [
    terminal({ id: "t1", harness: "shell", location: "repo:alpha", cwd: "/src/alpha" }),
    terminal({ id: "t2", harness: "claude", ticket: "ABC-101", state: "exited" }),
  ],
  projects: projects(),
  tickets: [{ key: "ABC-101", summary: "Café assets" }],
  prs: [{ repo: "api", number: 7, title: "Fix login", url: "https://example.test/pr/7" }],
});
const labels = (q: string) => matchItems(items, q).map((it) => it.label);

describe("palette items", () => {
  test("every page, terminal, tree node, ticket and PR, in the groups' order", () => {
    expect(items.map((it) => it.key)).toEqual([
      "page:/",
      "page:/terminals",
      "page:/agents",
      "page:/usage",
      "page:/health",
      "page:/observe",
      "page:/tickets",
      "page:/docs",
      "t:t1",
      "t:t2",
      "n:env:env-a",
      "n:env:env-a/p-backend",
      "n:repo:alpha",
      "n:wt:alpha:fix",
      "n:repo:beta",
      "n:app",
      "k:ABC-101",
      "pr:api#7",
    ]);
  });

  test("the open Deck's commands come last and answer to what they act on", () => {
    const withDeck = buildItems({
      terminals: [],
      commands: [
        { key: "rename", label: "Rename the deck", hint: "Review" },
        { key: "close", label: "Close the deck", hint: "Review" },
      ],
    });
    expect(withDeck.at(-1)).toMatchObject({
      key: "c:close",
      group: "Open deck",
      action: { go: "command", key: "close" },
    });
    expect(matchItems(withDeck, "rename review").map((it) => it.key)).toEqual(["c:rename"]);
  });

  test("once Agentic OS is a repo, its node shows once", () => {
    const own = buildItems({
      terminals: [],
      projects: { ...projects(), app: { location: "repo:alpha", label: "alpha" } },
    });
    expect(own.filter((it) => it.key === "n:repo:alpha")).toHaveLength(1);
    expect(own.some((it) => it.key === "n:app")).toBe(false);
  });

  test("a terminal says where it runs, its ticket and its state; a node keeps the tree's label", () => {
    const byKey = new Map(items.map((it) => [it.key, it]));
    expect(byKey.get("t:t1")?.hint).toBe("alpha/main · running");
    expect(byKey.get("t:t2")?.hint).toBe("Agentic OS · ABC-101 · closed");
    expect(byKey.get("n:env:env-a/p-backend")?.label).toBe("env-a/p-backend");
    expect(byKey.get("n:wt:alpha:fix")?.label).toBe("alpha/fix");
  });

  test("every word must match, in any order, without accents or case", () => {
    expect(labels("cafe")).toEqual(["ABC-101 Café assets"]);
    expect(labels("ASSETS abc")).toEqual(["ABC-101 Café assets"]);
    expect(labels("abc-101")).toEqual(["Claude", "ABC-101 Café assets"]);
    expect(labels("alpha fix")).toEqual(["alpha/fix"]);
    expect(labels("nothing alike")).toEqual([]);
  });

  test("a named terminal is found by its name and still by its kind", () => {
    const named = buildItems({
      terminals: [terminal({ id: "t4", harness: "shell", name: "API tests", cwd: "/x/beta" })],
    });
    const found = (q: string) => matchItems(named, q).map((it) => it.key);
    expect(named.find((it) => it.key === "t:t4")?.label).toBe("API tests");
    expect(named.find((it) => it.key === "t:t4")?.hint).toBe("Shell · x/beta · running");
    expect(found("api tests")).toEqual(["t:t4"]);
    expect(found("shell")).toEqual(["t:t4"]);
  });

  test("no query lists everything, capped per group", () => {
    expect(matchItems(items, "").length).toBe(items.length);
    expect(matchItems(items, "", 2).map((it) => it.key)).toEqual([
      "page:/",
      "page:/terminals",
      "t:t1",
      "t:t2",
      "n:env:env-a",
      "n:env:env-a/p-backend",
      "k:ABC-101",
      "pr:api#7",
    ]);
  });

  test("without projects the terminals still say their folder", () => {
    const bare = buildItems({ terminals: [terminal({ id: "t3", cwd: "/x/src/beta" })] });
    expect(bare.find((it) => it.key === "t:t3")?.hint).toBe("src/beta · running");
    expect(bare.some((it) => it.group === "Projects")).toBe(false);
  });
});
