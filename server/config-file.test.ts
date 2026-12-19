import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { editConfig } from "./config-file.ts";

const dirs: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "config-file-"));
  dirs.push(dir);
  return join(dir, "config.json");
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a missing config.json is written from the edit alone", async () => {
  const path = fresh();
  await editConfig(path, (raw) => ({ ...raw, language: "es" }));
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ language: "es" });
});

test("a config.json that cannot be read is left as it was, not replaced by the edit", async () => {
  const path = fresh();
  const before = `${JSON.stringify({ language: "en", repos: [] })}\n`;
  writeFileSync(path, before);
  chmodSync(path, 0o000);
  try {
    await expect(editConfig(path, (raw) => ({ ...raw, language: "es" }))).rejects.toThrow();
  } finally {
    chmodSync(path, 0o600);
  }
  expect(readFileSync(path, "utf8")).toBe(before);
});
