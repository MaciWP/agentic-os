import { realpath, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { extname, isAbsolute, resolve } from "node:path";

// A path a terminal's output points at (a `file:` link or a path in plain text), opened on the
// Mac as `open` would: a folder in Finder, a file in its default app. The output is untrusted,
// so only types known to be inert open; anything else (an app, a script, an installer, a file
// with the execute bit, an unknown type) is only shown selected in Finder, never launched.

// Inert types: opening them shows them, never runs them. Images open in Preview. Not `py`:
// Python Launcher, when it owns the type, runs the script.
const INERT = new Set(
  (
    "txt md markdown json jsonc yaml yml toml csv tsv log html htm css xml svg png jpg jpeg gif " +
    "webp avif heic tif tiff bmp ico pdf ts tsx js jsx mjs cjs rs go java c h cpp sql diff patch"
  ).split(" "),
);

export type OpenRefusal = "path_not_found" | "cwd_unknown" | "bad_path";

export class OpenPathError extends Error {
  constructor(readonly code: OpenRefusal) {
    super(code);
  }
}

// A `:12` or `:12:3` after the path is where in the file, not part of its name.
const LINE_SUFFIX = /:\d+(?::\d+)?$/;

// The absolute path `target` names, before following links. `file:` URLs from this machine
// only; `~` is the home folder; a relative path is the terminal's folder's.
export function resolveTarget(target: string, cwd: string, home: string): string {
  let path = target;
  if (/^file:/i.test(target)) {
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      throw new OpenPathError("bad_path");
    }
    const host = url.hostname.toLowerCase();
    if (host && host !== "localhost" && host !== hostname().toLowerCase())
      throw new OpenPathError("bad_path");
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      throw new OpenPathError("bad_path");
    }
  }
  if (path.includes("\0")) throw new OpenPathError("bad_path");
  path = path.replace(LINE_SUFFIX, "");
  if (path === "~" || path.startsWith("~/")) return resolve(home, path.slice(2));
  if (isAbsolute(path)) return resolve(path);
  if (!isAbsolute(cwd)) throw new OpenPathError("cwd_unknown");
  return resolve(cwd, path);
}

type Kind = { dir: boolean; mode: number };

// `open`'s arguments for the real path: shown selected (`-R`) unless it is safe to open.
// `contained`: the terminal's program runs in a sandbox, and whatever it wrote must not be opened
// by the server, which runs outside it.
export function openArgs(real: string, kind: Kind, contained: boolean): string[] {
  const ext = extname(real).slice(1).toLowerCase();
  const executable = (kind.mode & 0o111) !== 0;
  // A bundle (`.app`, `.pkg`) is a folder with an extension: `open` would launch it.
  const safe = kind.dir ? ext === "" : !executable && (ext === "" || INERT.has(ext));
  return safe && !contained ? [real] : ["-R", real];
}

// Resolves and checks `target`, then hands `open`'s argv to `run`. Says whether it only revealed.
export async function openPath(
  target: string,
  { cwd, home, contained }: { cwd: string; home: string; contained: boolean },
  run: (argv: string[]) => unknown,
): Promise<{ revealed: boolean }> {
  const abs = resolveTarget(target, cwd, home);
  let real: string;
  let kind: Kind;
  try {
    real = await realpath(abs);
    const info = await stat(real);
    kind = { dir: info.isDirectory(), mode: info.mode };
  } catch {
    throw new OpenPathError("path_not_found");
  }
  const args = openArgs(real, kind, contained);
  await run(["/usr/bin/open", ...args]);
  return { revealed: args[0] === "-R" };
}
