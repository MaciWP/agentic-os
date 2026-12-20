import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type Config, ConfigSchema, DATA_DIR } from "./config.ts";

// config.json written by the app (the projects' repos, the language). One change at a time, each
// re-reading the file, so a hand edit in between is kept. The whole file must still parse, and
// the new file replaces the old in one rename, so a failure leaves the old one as it was.

export const CONFIG_PATH = join(DATA_DIR, "config.json");

export class ConfigInvalid extends Error {}

let writing = Promise.resolve();

export function editConfig(
  configPath: string,
  edit: (raw: Record<string, unknown>) => Record<string, unknown>,
): Promise<Config> {
  const run = writing.then(async () => {
    // Only a missing file is an empty one: any other failure to read it (permissions, too many
    // open files) must not let the rename below replace the user's config with defaults.
    const text = await readFile(configPath, "utf8").catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return "{}";
      throw err;
    });
    const raw = JSON.parse(text) as Record<string, unknown>;
    const next = edit(raw);
    const parsed = ConfigSchema.safeParse(next);
    if (!parsed.success)
      throw new ConfigInvalid(`config.json would not be valid: ${z.prettifyError(parsed.error)}`);
    const tmp = `${configPath}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`);
    await rename(tmp, configPath);
    return parsed.data;
  });
  writing = run.then(
    () => {},
    () => {},
  );
  return run;
}
