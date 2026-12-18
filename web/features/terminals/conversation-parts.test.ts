import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConversationStep } from "../../../shared/terminals.ts";
import {
  ImagesOf,
  rowsOf,
  Steps,
  saidParts,
  toolSentence,
  UserPost,
} from "./conversation-parts.tsx";
import { messageKeys } from "./reader.tsx";

type Tool = Extract<ConversationStep, { type: "tool" }>;
const tool = (name: string, summary: string, state: Tool["state"] = "ok"): Tool => ({
  type: "tool",
  name,
  summary,
  state,
});

test("a tool call reads as a sentence: a verb and what, the agent's own words for a command", () => {
  expect(toolSentence([tool("Read", "login.ts")])).toBe("Read login.ts");
  expect(toolSentence([tool("Read", "a.ts"), tool("Read", "b.ts")])).toBe("Read 2 files");
  expect(toolSentence([tool("Bash", "Run the tests")])).toBe("Run the tests");
  expect(toolSentence([tool("Bash", "a"), tool("Bash", "b"), tool("Bash", "c")])).toBe(
    "Ran 3 commands",
  );
  // A tool the reader has no verb for: its summary, or its name; several by count.
  expect(toolSentence([tool("jira_search", "open bugs")])).toBe("open bugs");
  expect(toolSentence([tool("jira_search", "")])).toBe("jira_search");
  expect(toolSentence([tool("jira_search", "a"), tool("jira_search", "b")])).toBe(
    "jira_search × 2",
  );
  expect(toolSentence([])).toBe("");
});

test("steps group into runs: calls of one tool that went well share a box, a failure never", () => {
  const rows = rowsOf(
    [
      { type: "thinking" },
      tool("Read", "a.ts"),
      tool("Read", "b.ts"),
      tool("Read", "c.ts", "error"),
      tool("Bash", "Run the tests"),
      { type: "text", text: "Done." },
      { type: "thinking" },
      { type: "text", text: "More." },
      { type: "thinking" },
    ],
    // Seven steps came before the ones shown: places count from there.
    7,
  );
  expect(
    rows.map((r) =>
      r.kind === "text" ? r.text : r.kind === "run" ? r.boxes.map((b) => b.tools.length) : r.kind,
    ),
  ).toEqual(
    // Thinking alone between two texts says nothing; at the end the agent is still at it.
    [[2, 1, 1], "Done.", "More.", []],
  );
  expect(rows.map((r) => r.at)).toEqual([7, 12, 14, 15]);
  const first = rows[0];
  expect(first?.kind === "run" && first.thought).toBe(true);
  expect(first?.kind === "run" && first.boxes.map((b) => b.at)).toEqual([8, 10, 11]);
});

test("a post's key does not move with the window of messages, and two alike stay apart", () => {
  const at = "2026-10-08T09:00:00.000Z";
  const messages = [
    { role: "user" as const, text: "a", at },
    { role: "user" as const, text: "b", at, from: "courier" },
    { role: "user" as const, text: "c", at, from: "courier" },
    { role: "assistant" as const, text: "d", at: null },
  ];
  const keys = messageKeys(messages);
  expect(new Set(keys).size).toBe(4);
  // The oldest message leaves the window: the others keep their keys.
  expect(messageKeys(messages.slice(1))).toEqual(keys.slice(1));
});

test("a call the reader draws with its content is a row of its own, between the runs", () => {
  const detail = { kind: "effort" as const, effort: "high", reason: "Risky" };
  const rows = rowsOf([
    { type: "thinking" },
    tool("Read", "a.ts"),
    { ...tool("set", ""), detail },
    { ...tool("set", ""), detail },
    tool("Read", "b.ts"),
  ]);
  expect(rows.map((r) => [r.kind, r.at])).toEqual([
    ["run", 0],
    ["detail", 2],
    ["detail", 3],
    ["run", 4],
  ]);
});

test("the router's note and the closing ROBIN line come out of an answer's words", () => {
  expect(
    saidParts("Router: dev-workflow sí, shadcn no.\n\n**Done.**\n\nROBIN: All green."),
  ).toEqual({
    router: "dev-workflow sí, shadcn no.",
    body: "**Done.**",
    robin: "All green.",
  });
  expect(saidParts("ROBIN: Only this.")).toEqual({ body: "", robin: "Only this." });
  expect(saidParts("**ROBIN:** Bold label.")).toEqual({ body: "", robin: "Bold label." });
  // Only as the first and the last line: the same words inside the text are the text.
  const inside = "The ROBIN: line goes last.\nRouter: is said first.\nAnd more.";
  expect(saidParts(inside)).toEqual({ body: inside });
  expect(saidParts("ROBIN: early\n\nand then more")).toEqual({
    body: "ROBIN: early\n\nand then more",
  });
  expect(saidParts("Router:\n\nROBIN:")).toEqual({ body: "Router:\n\nROBIN:" });
});

test("images draw as thumbnails from their terminal's transcript; with no terminal, none", () => {
  const line = "12345678-1234-4123-8123-123456789abc";
  const images = [
    { line, n: 0, mime: "image/png" as const },
    { line, n: 2, mime: "image/jpeg" as const },
  ];
  const inReader = (node: ReturnType<typeof createElement>) =>
    renderToStaticMarkup(createElement(ImagesOf.Provider, { value: "t 1" }, node));
  const post = inReader(createElement(UserPost, { text: "", images }));
  expect(post.match(/<img [^>]*>/g)?.map((img) => /src="([^"]*)"/.exec(img)?.[1])).toEqual([
    `/api/agents/t%201/images/${line}/0`,
    `/api/agents/t%201/images/${line}/2`,
  ]);
  expect(post).toContain('loading="lazy"');
  expect(post).toContain('aria-label="View image 2 larger"');
  // An images-only message has no empty line of text.
  expect(post).not.toContain("<p");
  // A tool's images go under its box.
  const steps = inReader(
    createElement(Steps, { steps: [{ ...tool("Read", "shot.png"), images: images.slice(0, 1) }] }),
  );
  expect(steps).toContain(`/images/${line}/0`);
  // The crew room's feed names no terminal: its images are in its Markdown, not here.
  expect(renderToStaticMarkup(createElement(UserPost, { text: "hi", images }))).not.toContain(
    "<img",
  );
});

test("a failure folded among the earlier actions is said on their button", () => {
  const html = (steps: ConversationStep[]) =>
    renderToStaticMarkup(createElement(Steps, { steps })).replace(/<[^>]+>/g, "");
  // Five boxes: the failed Bash is the one folded away, behind the four shown.
  const steps = [
    tool("Bash", "make lint", "error"),
    tool("Read", "a.ts"),
    tool("Write", "a.ts"),
    tool("Read", "b.ts"),
    tool("Bash", "bun test"),
  ];
  expect(html(steps)).toContain("1 earlier action · 1 failed");
  // Which one failed is on the count's hover, though its box is folded away.
  expect(renderToStaticMarkup(createElement(Steps, { steps }))).toContain("make lint");
  // With nothing failed among them, the button says only how many.
  const fine = html([tool("Bash", "ls"), ...steps.slice(1)]);
  expect(fine).toContain("1 earlier action");
  expect(fine).not.toContain("failed");
});
