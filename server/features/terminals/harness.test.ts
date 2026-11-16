import { expect, test } from "bun:test";
import { ConfigSchema } from "../../config.ts";
import { codeModeLaunch } from "./harness.ts";

test("Code Mode with no plugins to turn off sets only the variable", () => {
  expect(codeModeLaunch(ConfigSchema.parse({}))).toEqual({
    args: [],
    env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1" },
  });
});

test("Code Mode turns the listed plugins off for its own session", () => {
  const config = ConfigSchema.parse({ terminals: { codeModeOff: ["a@m", "b@m"] } });
  expect(codeModeLaunch(config).args).toEqual([
    "--settings",
    '{"enabledPlugins":{"a@m":false,"b@m":false}}',
  ]);
});
