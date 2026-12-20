import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { APP_ROOT } from "../server/config.ts";

// Dead code guard: an export that no other shipped file names, and its own file never uses,
// is dead. Tests do not keep code alive: a block only its test renders still ships nothing.
// A word match, not a parser (TypeScript 7 has no JS API): a name in a comment counts as a use,
// and `export { … }` lists and default exports are not checked.
const DECLARATION = /^export (?:async )?(?:function|const|let|class|type|interface) (\w+)/gm;
const EXPORT_LIST = /^export \{([^}]+)\}(?!\s*from\b)/gm;
const NOT_SHIPPED = /(\.(test|e2e)\.tsx?$)|(\/test-[\w-]+\.tsx?$)/;

function exportedNames(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(DECLARATION)) {
    if (match[1]) names.add(match[1]);
  }
  for (const match of text.matchAll(EXPORT_LIST)) {
    const body = match[1];
    if (!body) continue;
    for (const part of body.split(",")) {
      const clean = part.replace(/^type\s+/, "").trim();
      if (!clean) continue;
      const exported = clean
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      if (exported && /^\w+$/.test(exported)) names.add(exported);
    }
  }
  return [...names];
}

function deadExports(sources: Map<string, string>): string[] {
  const shipped = [...sources.keys()].filter((f) => !NOT_SHIPPED.test(f));
  const dead: string[] = [];
  for (const file of shipped) {
    const text = sources.get(file) ?? "";
    for (const name of exportedNames(text)) {
      const word = new RegExp(`\\b${name}\\b`);
      // A name declared locally and re-exported in `export { name }` appears twice in its own file;
      // check whether any other shipped file references it, or whether it is used beyond decl+export.
      const selfHits = (text.match(new RegExp(word, "g")) ?? []).length;
      const inExportList = new RegExp(
        `^export \\{[^}]*\\b${name}\\b[^}]*\\}(?!\\s*from\\b)`,
        "m",
      ).test(text);
      if (selfHits > (inExportList ? 2 : 1)) continue;
      if (shipped.some((other) => other !== file && word.test(sources.get(other) ?? ""))) continue;
      dead.push(`${file}: ${name}`);
    }
  }
  return dead;
}

describe("unused exports", () => {
  test("an export nobody ships with, and its file never uses, is reported", () => {
    const sources = new Map([
      [
        "web/a.tsx",
        "export function Used() {}\nexport function Dead() {}\nexport const own = 1;\nown;",
      ],
      ["web/b.tsx", 'import { Used } from "./a.tsx";'],
      ["web/a.test.tsx", 'import { Dead } from "./a.tsx";'],
      ["web/test-render.tsx", "export function helper() {}"],
    ]);
    expect(deadExports(sources)).toEqual(["web/a.tsx: Dead"]);
  });

  test("the shipped tree has none", () => {
    const files = new Glob("{web,server,shared,scripts}/**/*.{ts,tsx}").scanSync(APP_ROOT);
    const sources = new Map([...files].map((f) => [f, readFileSync(join(APP_ROOT, f), "utf8")]));
    expect(deadExports(sources)).toEqual([]);
  });
});
