import { describe, expect, test } from "bun:test";
import { findPaths } from "./path-links.ts";

const targets = (text: string) => findPaths(text).map((p) => p.target);

describe("findPaths", () => {
  test("finds the paths in agy's own lines", () => {
    expect(
      targets(
        "• Artefacto interactivo: data/evidence/ux/2026-12-18/evolucion-dan/index.html (puedes",
      ),
    ).toEqual(["data/evidence/ux/2026-12-18/evolucion-dan/index.html"]);
    expect(
      targets("  ~/.gemini/antigravity-cli/brain/b24b95ef-8c8a/implementation_plan.md (revisable"),
    ).toEqual(["~/.gemini/antigravity-cli/brain/b24b95ef-8c8a/implementation_plan.md"]);
    expect(targets("sin haber tocado todavía web/ ni server/.")).toEqual(["web/", "server/"]);
    expect(targets("(open data/x/index.html).")).toEqual(["data/x/index.html"]);
  });
  test("absolute, relative with dots, and line suffixes", () => {
    expect(targets("see /Users/me/a.ts:12:3 and ./b.md, ../c/d.json.")).toEqual([
      "/Users/me/a.ts:12:3",
      "./b.md",
      "../c/d.json",
    ]);
    expect(targets("server/features/x.ts:40")).toEqual(["server/features/x.ts:40"]);
    expect(targets("Imagen: data/pastes/shot.png")).toEqual(["data/pastes/shot.png"]);
  });
  test("a file URL written as text, whole", () => {
    const text = "see file:///Users/me/a%20b.png.";
    expect(findPaths(text)).toEqual([{ index: 4, target: "file:///Users/me/a%20b.png" }]);
    expect(targets("file://host/x and file:")).toEqual([]);
  });
  test("leaves prose, commands and URLs alone", () => {
    expect(targets("Mac/PC, Composer/Híbrida, cuotas/footer, 25–27/40")).toEqual([]);
    expect(targets("> /plan Resumen and /artifact")).toEqual([]);
    expect(targets("https://example.com/a/b.html")).toEqual([]);
    expect(targets("v1.2/3.4 and and/or")).toEqual([]);
  });
  test("indexes point at the path in the text", () => {
    const text = "x: web/a.md";
    const [found] = findPaths(text);
    expect(found && text.slice(found.index, found.index + found.target.length)).toBe("web/a.md");
  });
});
