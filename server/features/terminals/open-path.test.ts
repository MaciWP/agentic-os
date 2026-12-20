import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { OpenPathError, openArgs, openPath, resolveTarget } from "./open-path.ts";

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return err instanceof OpenPathError ? err.code : String(err);
  }
  return null;
};

describe("resolveTarget", () => {
  const cwd = "/repo";
  const home = "/Users/me";
  test("relative to the terminal's folder, ~ to the home folder, absolute as it is", () => {
    expect(resolveTarget("data/x/index.html", cwd, home)).toBe("/repo/data/x/index.html");
    expect(resolveTarget("./web/", cwd, home)).toBe("/repo/web");
    expect(resolveTarget("~/.gemini/plan.md", cwd, home)).toBe("/Users/me/.gemini/plan.md");
    expect(resolveTarget("~", cwd, home)).toBe("/Users/me");
    expect(resolveTarget("/etc/hosts", cwd, home)).toBe("/etc/hosts");
    expect(resolveTarget("../other/a.ts", cwd, home)).toBe("/other/a.ts");
  });
  test("drops a line and column suffix", () => {
    expect(resolveTarget("src/a.ts:12", cwd, home)).toBe("/repo/src/a.ts");
    expect(resolveTarget("src/a.ts:12:3", cwd, home)).toBe("/repo/src/a.ts");
  });
  test("file: URLs from this machine only, decoded", () => {
    expect(resolveTarget("file:///Users/me/My%20Notes/a.md", cwd, home)).toBe(
      "/Users/me/My Notes/a.md",
    );
    expect(resolveTarget("file://localhost/etc/hosts", cwd, home)).toBe("/etc/hosts");
    expect(resolveTarget(`file://${hostname()}/etc/hosts`, cwd, home)).toBe("/etc/hosts");
    expect(refusal(() => resolveTarget("file://other.example/etc/hosts", cwd, home))).toBe(
      "bad_path",
    );
    expect(refusal(() => resolveTarget("file:///a%ZZ", cwd, home))).toBe("bad_path");
  });
  test("a relative path needs the terminal's folder", () => {
    expect(refusal(() => resolveTarget("a/b.md", "", home))).toBe("cwd_unknown");
    expect(resolveTarget("/abs/b.md", "", home)).toBe("/abs/b.md");
  });
});

describe("openArgs", () => {
  const file = { dir: false, mode: 0o644 };
  test("opens folders and inert files", () => {
    expect(openArgs("/r/web", { dir: true, mode: 0o755 }, false)).toEqual(["/r/web"]);
    expect(openArgs("/r/index.html", file, false)).toEqual(["/r/index.html"]);
    expect(openArgs("/r/plan.MD", file, false)).toEqual(["/r/plan.MD"]);
    expect(openArgs("/r/README", file, false)).toEqual(["/r/README"]);
    expect(openArgs("/r/shot.PNG", file, false)).toEqual(["/r/shot.PNG"]);
    expect(openArgs("/r/scan.tiff", file, false)).toEqual(["/r/scan.tiff"]);
  });
  test("only reveals what could run: bundles, executables, unknown types", () => {
    expect(openArgs("/A/Evil.app", { dir: true, mode: 0o755 }, false)).toEqual([
      "-R",
      "/A/Evil.app",
    ]);
    expect(openArgs("/r/x.command", file, false)).toEqual(["-R", "/r/x.command"]);
    expect(openArgs("/r/i.pkg", file, false)).toEqual(["-R", "/r/i.pkg"]);
    expect(openArgs("/r/x.dmg", file, false)).toEqual(["-R", "/r/x.dmg"]);
    expect(openArgs("/r/run", { dir: false, mode: 0o755 }, false)).toEqual(["-R", "/r/run"]);
    expect(openArgs("/r/a.py", { dir: false, mode: 0o755 }, false)).toEqual(["-R", "/r/a.py"]);
    expect(openArgs("/r/b.py", file, false)).toEqual(["-R", "/r/b.py"]);
  });
  test("a sandboxed terminal's paths are only revealed", () => {
    expect(openArgs("/r/index.html", file, true)).toEqual(["-R", "/r/index.html"]);
    expect(openArgs("/r/web", { dir: true, mode: 0o755 }, true)).toEqual(["-R", "/r/web"]);
  });
});

describe("openPath", () => {
  const dir = mkdtempSync(join(tmpdir(), "aos-open-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "web"));
  writeFileSync(join(dir, "notes.md"), "# x");
  writeFileSync(join(dir, "x.command"), "echo hi");
  chmodSync(join(dir, "x.command"), 0o755);
  // A harmless name that leads to something that runs.
  symlinkSync(join(dir, "x.command"), join(dir, "readme.txt"));
  const ctx = { cwd: dir, home: dir, contained: false };
  const run = async (target: string) => {
    const calls: string[][] = [];
    const result = await openPath(target, ctx, (argv) => calls.push(argv));
    return { calls, result };
  };

  test("opens what exists, following links before deciding", async () => {
    const md = await run("notes.md:3");
    expect(md.result).toEqual({ revealed: false });
    expect(md.calls).toHaveLength(1);
    expect(md.calls[0]?.[0]).toBe("/usr/bin/open");
    expect(md.calls[0]?.at(-1)?.endsWith("/notes.md")).toBe(true);
    expect((await run("web/")).result).toEqual({ revealed: false });
    const link = await run("readme.txt");
    expect(link.result).toEqual({ revealed: true });
    expect(link.calls[0]?.[1]).toBe("-R");
    expect(link.calls[0]?.[2]?.endsWith("/x.command")).toBe(true);
  });
  test("a missing path runs nothing", async () => {
    const calls: string[][] = [];
    await expect(openPath("nope.md", ctx, (a) => calls.push(a))).rejects.toThrow("path_not_found");
    expect(calls).toEqual([]);
  });
});
