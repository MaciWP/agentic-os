import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectNamer } from "./dbs.ts";

test("without a config a project is its checkout's folder name, from any subfolder", () => {
  const dir = mkdtempSync(join(tmpdir(), "observe-repo-"));
  try {
    // gitRoot looks only for a .git entry.
    mkdirSync(join(dir, ".git"));
    const name = dir.split("/").at(-1);
    expect(projectNamer(null)(join(dir, "src", "deep"))).toBe(name as string);
    expect(projectNamer(null)(dir)).toBe(name as string);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
