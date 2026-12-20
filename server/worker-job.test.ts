import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runWorker } from "./worker-job.ts";

const dir = mkdtempSync(join(tmpdir(), "worker-job-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const worker = (name: string, body: string) => {
  const path = join(dir, name);
  writeFileSync(path, `declare const self: Worker;\nself.onmessage = ({ data }) => { ${body} };\n`);
  return pathToFileURL(path);
};

test("the answer, an error, and a hung worker each reach the caller", async () => {
  const opts = { timeoutMs: 300, what: "the test read" };
  const echo = worker("echo.ts", "self.postMessage({ value: data * 2 });");
  expect(await runWorker<number, { value: number }>(echo, 21, opts)).toEqual({ value: 42 });
  const fails = worker("fails.ts", 'self.postMessage({ error: "no table" });');
  await expect(runWorker(fails, 0, opts)).rejects.toThrow("no table");
  const hangs = worker("hangs.ts", "");
  await expect(runWorker(hangs, 0, opts)).rejects.toThrow("the test read took over 0.3 s");
});
