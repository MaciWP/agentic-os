import { expect, test } from "bun:test";
import { ConfigSchema } from "../../config.ts";
import { argvFor, askHookCommand, checkModelEffort, claudeSettings } from "./harness.ts";

const settingsOf = (args: string[]) => {
  expect(args[0]).toBe("--settings");
  return JSON.parse(args[1] ?? "") as {
    hooks?: Record<string, { matcher: string; hooks: { command: string; timeout: number }[] }[]>;
    enabledPlugins?: Record<string, boolean>;
  };
};

test("every Claude launch carries the ask hook: any tool's permission, the two asking tools' end", () => {
  const command = askHookCommand();
  expect(command).toMatch(/^'\/.+\/bin\/aos' ask-hook$/);
  const s = settingsOf(claudeSettings(ConfigSchema.parse({}), false));
  expect(Object.keys(s.hooks ?? {})).toEqual([
    "PermissionRequest",
    "PostToolUse",
    "PostToolUseFailure",
  ]);
  expect(s.hooks?.PermissionRequest).toEqual([
    { matcher: "*", hooks: [{ type: "command", command, timeout: 3600 }] } as never,
  ]);
  // One process per tool call would be the price of a wider matcher here.
  for (const event of ["PostToolUse", "PostToolUseFailure"])
    expect(s.hooks?.[event]).toEqual([
      {
        matcher: "AskUserQuestion|ExitPlanMode",
        hooks: [{ type: "command", command, timeout: 30 }],
      } as never,
    ]);
  expect(s).not.toHaveProperty("enabledPlugins");
});

test("Code Mode turns the listed plugins off in the same --settings, and only in Code Mode", () => {
  const config = ConfigSchema.parse({ terminals: { codeModeOff: ["a@m", "b@m"] } });
  expect(settingsOf(claudeSettings(config, true)).enabledPlugins).toEqual({
    "a@m": false,
    "b@m": false,
  });
  expect(settingsOf(claudeSettings(config, false))).not.toHaveProperty("enabledPlugins");
  // One --settings in the argv, before the prompt; none for the other harnesses.
  const argv = argvFor("claude", config, { codeMode: true, resume: undefined });
  expect(argv.filter((a) => a === "--settings")).toHaveLength(1);
  expect(argvFor("claude", config, { prompt: "P" }).at(-1)).toBe("P");
  expect(argvFor("codex", config)).not.toContain("--settings");
  expect(() => argvFor("codex", config, { codeMode: true })).toThrow();
});

test("a model and an effort are checked as a pair, before anything launches or stops", () => {
  expect(() => checkModelEffort("claude", "sonnet", "low")).not.toThrow();
  expect(() => checkModelEffort("claude", "local")).not.toThrow();
  expect(() => checkModelEffort("claude")).not.toThrow();
  expect(() => checkModelEffort("claude", "local", "high")).toThrow("no effort level");
  expect(() => checkModelEffort("codex", "local")).toThrow("only Claude");
  expect(() => checkModelEffort("claude", "--dangerous")).toThrow("invalid model id");
  expect(() => checkModelEffort("claude", undefined, "minimal")).toThrow("claude takes effort");
});

test("where srt does not run (Windows), the local model starts only without the sandbox", () => {
  expect(() => checkModelEffort("claude", "local", undefined, false, false)).toThrow(
    "the sandbox does not run on this system",
  );
  expect(() => checkModelEffort("claude", "local", undefined, true, false)).not.toThrow();
  expect(() => checkModelEffort("claude", "local", undefined, false, true)).not.toThrow();
  // The pick reaches the check through the launch's argv.
  const config = ConfigSchema.parse({ terminals: { bins: { claude: "/usr/bin/true" } } });
  expect(argvFor("claude", config, { model: "local", unsandboxed: true })).toContain("local");
});

test("agy launches with bypass, inline, trusting its folder, and its prompt after -i", () => {
  const config = ConfigSchema.parse({});
  const argv = argvFor("agy", config, {
    cwd: "/work/repo",
    model: "gemini-4-neon",
    effort: "high",
    prompt: "P",
  });
  expect(argv.slice(1)).toEqual([
    "--dangerously-skip-permissions",
    "--model",
    "gemini-4-neon",
    "--effort",
    "high",
    "--settings",
    '{"altScreenMode":"never","trustedWorkspaces":["/work/repo"]}',
    "-i",
    "P",
  ]);
  expect(argv[0]).toEndWith("/.local/bin/agy");
  // A resume reopens the conversation by id and takes no prompt.
  const id = "3ae99637-95b1-4ba8-adaf-0cb93a329ba4";
  expect(argvFor("agy", config, { cwd: "/w", resume: id }).slice(1)).toEqual([
    "--dangerously-skip-permissions",
    "--conversation",
    id,
    "--settings",
    '{"altScreenMode":"never","trustedWorkspaces":["/w"]}',
  ]);
  expect(() => argvFor("agy", config, { plan: true })).toThrow("only a new Claude session");
  expect(() => argvFor("agy", config, { pick: true })).toThrow("no session picker");
  expect(() => checkModelEffort("agy", undefined, "max")).toThrow("agy takes effort");
});

test("freehand launches with no flag of its own, Claude on Anthropic, and its prompt last", () => {
  const config = ConfigSchema.parse({});
  const argv = argvFor("freehand", config, { cwd: "/w", effort: "high", prompt: "P" });
  expect(argv[0]).toEndWith("/.local/bin/freehand");
  expect(argv.slice(1)).toEqual(["--effort", "high", "P"]);
  // It starts on ChatGPT and does not tell Claude from the model's name.
  expect(argvFor("freehand", config, { model: "claude-opus-5-5", effort: "max" }).slice(1)).toEqual(
    ["--provider", "anthropic", "--model", "claude-opus-5-5", "--effort", "max"],
  );
  expect(argvFor("freehand", config, { model: "claude" }).slice(1)).toEqual([
    "--provider",
    "anthropic",
  ]);
  expect(argvFor("freehand", config, { model: "gpt-6.1-sol" }).slice(1)).toEqual([
    "--model",
    "gpt-6.1-sol",
  ]);
  // Its session ids are a start time and six hex digits, not a UUID.
  const id = "20261208-210045-a5b242";
  expect(argvFor("freehand", config, { resume: id }).slice(1)).toEqual(["--resume", id]);
  expect(() =>
    argvFor("freehand", config, { resume: "3ae99637-95b1-4ba8-adaf-0cb93a329ba4" }),
  ).toThrow("invalid session id");
  expect(() => argvFor("claude", config, { resume: id })).toThrow("invalid session id");
  // A resumed session keeps its provider, so only the model goes; FreeHand would warn otherwise.
  expect(argvFor("freehand", config, { resume: id, model: "claude" }).slice(1)).toEqual([
    "--resume",
    id,
  ]);
  expect(argvFor("freehand", config, { resume: id, model: "claude-opus-5-5" }).slice(1)).toEqual([
    "--resume",
    id,
    "--model",
    "claude-opus-5-5",
  ]);
  // Without an id it opens FreeHand's own picker, `--resume` last as its value is optional.
  expect(argvFor("freehand", config, { pick: true, model: "claude" }).slice(1)).toEqual([
    "--provider",
    "anthropic",
    "--resume",
  ]);
  // A prompt that is one of its subcommands would run it.
  expect(() => argvFor("freehand", config, { prompt: "logout" })).toThrow("FreeHand command");
  expect(argvFor("freehand", config, { prompt: "logout now" }).at(-1)).toBe("logout now");
  expect(() => argvFor("freehand", config, { plan: true })).toThrow("only a new Claude session");
  expect(() => checkModelEffort("freehand", undefined, "minimal")).toThrow("freehand takes effort");
});
