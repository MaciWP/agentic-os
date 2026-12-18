import { expect, test } from "bun:test";
import { contextLine, contextUsageOf } from "./context-usage.ts";

// As Claude Code 2.1.337 wrote it after `/context`, cut after the first table.
const REPORT = `## Context Usage

**Model:** claude-haiku-5-5  
**Tokens:** 49.2k / 120k (41%)

### Estimated usage by category

| Category | Tokens | Percentage |
|----------|--------|------------|
| System prompt | 5k | 4.2% |
| MCP tools (deferred) | 101k | 84.1% |
| Custom agents | 435 | 0.4% |
| Messages | 10.1k | 8.4% |
| Free space | 37.8k | 31.5% |
| Autocompact buffer | 33k | 27.5% |

### MCP Tools

| Tool | Server | Tokens |
|------|--------|--------|
| mcp__log-pose__set | log-pose | 170 |
`;
const AT = "2026-12-07T13:06:39.583Z";

test("the report's figures as Claude words them, without what takes no context", () => {
  expect(contextUsageOf(REPORT, AT)).toEqual({
    at: AT,
    model: "claude-haiku-5-5",
    used: "49.2k",
    total: "120k",
    percent: 41,
    rows: [
      { name: "System prompt", tokens: "5k", percent: 4.2 },
      { name: "Custom agents", tokens: "435", percent: 0.4 },
      { name: "Messages", tokens: "10.1k", percent: 8.4 },
      { name: "Free space", tokens: "37.8k", percent: 31.5 },
      { name: "Autocompact buffer", tokens: "33k", percent: 27.5 },
    ],
  });
});

test("a report that is not as measured gives nothing, never a part of it", () => {
  expect(contextUsageOf(REPORT.replace("**Tokens:**", "**Used:**"), AT)).toBeNull();
  expect(contextUsageOf(REPORT.replace("| 5k | 4.2% |", "| 5k | some |"), AT)).toBeNull();
  expect(
    contextUsageOf(REPORT.replace("### Estimated usage by category", "### Usage"), AT),
  ).toBeNull();
  expect(contextUsageOf(`The user pasted:\n${REPORT}`, AT)).toBeNull();
});

test("only Claude's own record counts: not the user's words, not a subagent's", () => {
  const record = (over: object) =>
    JSON.stringify({
      type: "user",
      isMeta: true,
      timestamp: AT,
      message: { content: REPORT },
      ...over,
    });
  expect(contextLine(record({}))?.percent).toBe(41);
  expect(contextLine(record({ isMeta: false }))).toBeNull();
  expect(contextLine(record({ isSidechain: true }))).toBeNull();
  expect(contextLine(record({ type: "assistant" }))).toBeNull();
});
