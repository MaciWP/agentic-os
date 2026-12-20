import { ImageError } from "../images/store.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";

// The path of an image as one typed line, so a shell and Claude Code read one path: on macOS
// spaces and quotes escaped as a Finder drag does, on Windows the path in double quotes (it
// cannot hold one). Control characters never reach a PTY.
export function typedPath(path: string, platform: NodeJS.Platform = process.platform) {
  if (/[\p{Cc}]/u.test(path)) throw new ImageError("path has control characters");
  if (platform === "win32") {
    if (path.includes('"')) throw new ImageError("path has a double quote");
    return `"${path}"`;
  }
  return path.replace(/([ \\'"])/g, "\\$1");
}

// The quoting the terminal's shell reads: PowerShell's or POSIX single quotes. On Windows the
// shell is any configured binary; cmd.exe and the unknown ones have no quoting that holds every
// path, so they get none.
function quoting(platform: NodeJS.Platform, shellBin: string) {
  if (platform !== "win32") return "posix";
  const name = (shellBin.split(/[\\/]/).pop() ?? "").replace(/\.exe$/i, "").toLowerCase();
  if (name === "pwsh" || name === "powershell") return "powershell";
  if (name === "bash" || name === "sh" || name === "zsh") return "posix";
  return null;
}

// A path in a shell prompt is a literal argument. Agent prompts use their own path syntax.
export function attachmentPath(
  path: string,
  shell: boolean,
  platform: NodeJS.Platform = process.platform,
  shellBin = "",
) {
  if (!shell) return typedPath(path, platform);
  const quote = quoting(platform, shellBin);
  if (!quote) throw new ImageError("this shell has no safe quoting for a path");
  // PowerShell also closes a single-quoted string at ‘ ’ ‚ ‛, and only ' can be doubled.
  if (
    /[\p{Cc}\u2028\u2029]/u.test(path) ||
    (quote === "powershell" && /[\u2018-\u201B]/u.test(path))
  )
    throw new ImageError("unsafe path");
  return `'${path.replaceAll("'", quote === "powershell" ? "''" : "'\\''")}'`;
}

// Why a terminal takes no typed text, or null when it does: "Move to…" and a capture taken
// with ⌃⌘4 ask the same.
export function inputRefusal(
  t: TerminalInfo,
): { error: "not_running" } | { error: "not_an_input"; detail: string } | null {
  if (t.state !== "running") return { error: "not_running" };
  if (t.harness === "env")
    return { error: "not_an_input", detail: "an env command takes no input" };
  return null;
}

// A kept image's path typed into a terminal, never followed by Enter: false when the terminal
// is gone or takes no input.
export async function typeImage(
  terminals: Pick<Terminals, "get" | "write">,
  id: string,
  path: string,
): Promise<boolean> {
  const t = await terminals.get(id);
  if (!t || inputRefusal(t)) return false;
  return terminals.write(id, typedPath(path), { paste: true });
}
