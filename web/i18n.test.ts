import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isBinaryExpression,
  isCallExpression,
  isCaseClause,
  isConditionalExpression,
  isElementAccessExpression,
  isExportDeclaration,
  isExpressionStatement,
  isFunctionExpression,
  isIdentifier,
  isImportDeclaration,
  isJsxAttribute,
  isJsxElement,
  isJsxExpression,
  isJsxFragment,
  isJsxText,
  isNamedImports,
  isNewExpression,
  isNoSubstitutionTemplateLiteral,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isSpreadAssignment,
  isStringLiteral,
  isTemplateExpression,
  isThrowStatement,
  isTypeNode,
  isVariableStatement,
  type Node,
  type SourceFile,
  SyntaxKind,
} from "typescript/unstable/ast";
import { API } from "typescript/unstable/async";
import { z } from "zod";
import { ZONES } from "./i18n/es/index.ts";
import { CTX, plural, t } from "./i18n.ts";

const ROOT = join(import.meta.dir, "..");

describe("t and plural in English (bun test has no document, so the language is en)", () => {
  test("return the English text with its values filled in", () => {
    expect(t("Open terminal")).toBe("Open terminal");
    expect(t("{n} of {total} done", { n: 2, total: 5 })).toBe("2 of 5 done");
    expect(t("All", { ctx: "images" })).toBe("All");
    expect(t("Keep {unknown} as it is", { n: 1 })).toBe("Keep {unknown} as it is");
  });

  test("plural picks the English form by count", () => {
    const forms = { one: "{n} agent", other: "{n} agents" };
    expect(plural(1, forms)).toBe("1 agent");
    expect(plural(0, forms)).toBe("0 agents");
    expect(plural(3, forms, { n: "3.0" })).toBe("3.0 agents");
  });
});

// LANGUAGE and UI_LANGUAGE are read once, when web/locale.ts loads, and bun test shares loaded
// modules between files; so each language runs in its own Bun process, with <html lang> set
// before the first import.
async function inLanguage(lang: string, body: string) {
  const code = `globalThis.document = { documentElement: { lang: ${JSON.stringify(lang)} } };\n${body}`;
  const proc = Bun.spawn([process.execPath, "-e", code], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, exit] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exit !== 0) throw new Error(`bun -e (${lang}) exited ${exit}: ${err}`);
  return JSON.parse(out) as Record<string, unknown>;
}

const fixtureDir = mkdtempSync(join(tmpdir(), "aos-i18n-"));
afterAll(() => rmSync(fixtureDir, { recursive: true, force: true }));

describe("other languages", () => {
  test("qps wraps every text and leaves dates and server values out of it", async () => {
    const got = await inLanguage(
      "qps",
      `const i18n = await import("./web/i18n.ts");
const locale = await import("./web/locale.ts");
console.log(JSON.stringify({
  open: i18n.t("Open terminal"),
  count: i18n.plural(2, { one: "{n} agent", other: "{n} agents" }),
  ui: locale.UI_LANGUAGE, language: locale.LANGUAGE, locale: locale.LOCALE,
}));`,
    );
    expect(got).toEqual({
      open: "⟦Open terminal⟧",
      count: "⟦2 agents⟧",
      ui: "qps",
      language: "en",
      locale: "ja-JP",
    });
  });

  test("es: a module table built at load already reads the dictionary", async () => {
    const fixture = join(fixtureDir, "table.ts");
    writeFileSync(
      fixture,
      `import { t } from ${JSON.stringify(join(ROOT, "web/i18n.ts"))};\nexport const TABLE = { label: t("Fixture label") };\n`,
    );
    const got = await inLanguage(
      "es",
      `const { ZONES } = await import("./web/i18n/es/index.ts");
Object.assign(ZONES.common, {
  "Fixture label": "Etiqueta de prueba",
  "All\\u0004images": "Todas",
  "{n} agent": "{n} agente",
  "{n} agents": "{n} agentes",
});
const { TABLE } = await import(${JSON.stringify(fixture)});
const i18n = await import("./web/i18n.ts");
const locale = await import("./web/locale.ts");
const forms = { one: "{n} agent", other: "{n} agents" };
console.log(JSON.stringify({
  table: TABLE.label,
  ctx: i18n.t("All", { ctx: "images" }),
  noCtx: i18n.t("All"),
  missing: i18n.t("Not in the dictionary"),
  one: i18n.plural(1, forms),
  many: i18n.plural(1e6, forms),
  language: locale.LANGUAGE, locale: locale.LOCALE,
}));`,
    );
    expect(got).toEqual({
      table: "Etiqueta de prueba",
      ctx: "Todas",
      noCtx: "All",
      missing: "Not in the dictionary",
      one: "1 agente",
      many: "1000000 agentes",
      language: "es",
      locale: "es-ES",
    });
  });
});

describe("the dictionaries", () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  test("no key in two zones, no empty value, the same placeholders as the English", () => {
    const problems: string[] = [];
    const owner = new Map<string, string>();
    for (const [zone, entries] of Object.entries(ZONES)) {
      for (const [key, value] of Object.entries(entries)) {
        const other = owner.get(key);
        if (other) problems.push(`${JSON.stringify(key)} is in ${other} and ${zone}`);
        owner.set(key, zone);
        if (!value.trim()) problems.push(`${zone}: ${JSON.stringify(key)} has no Spanish`);
        const english = key.split(CTX)[0] as string;
        if (placeholders(english).join() !== placeholders(value).join())
          problems.push(`${zone}: ${JSON.stringify(key)} and its Spanish differ in placeholders`);
      }
    }
    expect(problems).toEqual([]);
  });

  test("no literal control character: a context separator is written \\u0004", () => {
    const dir = join(ROOT, "web/i18n/es");
    const bad = readdirSync(dir).filter((file) =>
      // biome-ignore lint/suspicious/noControlCharactersInRegex: finding them is the point.
      /[\u0000-\u0008\u000b-\u001f]/.test(readFileSync(join(dir, file), "utf8")),
    );
    expect(bad).toEqual([]);
  });
});

// The source scan, on TypeScript's own parser (typescript/unstable/async: the sync API reads a
// Node-only stdout handle and fails under Bun). It reads every interface file of web/ once.

type Scan = {
  // Each t()/plural() key with the files that use it.
  keys: Map<string, Set<string>>;
  // Calls whose text or context is not a literal, so the test cannot read their key.
  nonLiteral: string[];
  // Interface text outside t()/plural(), as "web/<file>: <text>".
  unwrapped: string[];
  // Every interface file the scan read.
  files: string[];
};

const ATTRIBUTES = new Set(["aria-label", "title", "placeholder", "alt", "label"]);
const TEXT_PROPERTIES = new Set([
  "label",
  "title",
  "text",
  "hint",
  "description",
  "placeholder",
  "empty",
  "message",
  "tooltip",
]);
// Class lists and identifiers, such as dot: "bg-ok", are not interface text.
const CLASS_LIKE = /^[a-z0-9:_/[\](),%\-. ]+$/;
// Words a person reads, outside a JSX text or a text attribute: two words of letters side by side
// ("memory unknown", "has a subagent asking permission"), so keys, selectors, media queries and
// class lists ("input, textarea", "(min-width: 1440px)") are not taken for interface text.
const SENTENCE = /(^|[\s(“"'])[A-Za-z][a-z']+\s+[a-z][a-z']+(\s|[.,;:!?…)”"']|$)/;
const CODE_LIKE = /[{}<>=#\\|]|=>|^\/|^https?:|var\(--/;
// Operators whose operands are compared or picked, never shown: `kind === "asks"`.
const COMPARE = new Set([
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
]);
// Operators that pass one side through as the value: `title ?? "Could not load the data"`.
const PICK = new Set([
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.AmpersandAmpersandToken,
]);
// Calls whose text is for a developer or the browser: errors, logs and reports.
const QUIET_CALLS = /^(console\.\w+|reportError|report|Error|TypeError|RangeError|ApiError)$/;
const hasWords = (text: string) => /[A-Za-z]/.test(text.replaceAll(/&\w+;/g, ""));
const tidy = (text: string) => text.replaceAll(/\s+/g, " ").trim();

function literal(node: Node | undefined) {
  if (node && (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node))) return node.text;
  return undefined;
}

// Names this file gives to t and plural from web/i18n.ts, aliases included.
function i18nNames(file: SourceFile) {
  const names = new Map<string, "t" | "plural" | "namespace">();
  for (const statement of file.statements) {
    if (!isImportDeclaration(statement)) continue;
    const from = literal(statement.moduleSpecifier);
    const bindings = statement.importClause?.namedBindings;
    if (!from?.match(/(^|\/)i18n\.ts$/) || !bindings) continue;
    if (!isNamedImports(bindings)) {
      names.set(bindings.name.text, "namespace");
      continue;
    }
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (imported === "t" || imported === "plural") names.set(element.name.text, imported);
    }
  }
  return names;
}

function scanFile(file: SourceFile, name: string, scan: Scan) {
  const names = i18nNames(file);
  const source = (node: Node) => tidy(file.text.slice(node.pos, node.end));
  const addKey = (key: string) => {
    const files = scan.keys.get(key) ?? new Set<string>();
    scan.keys.set(key, files.add(name));
  };
  const options = (node: Node | undefined, call: Node) => {
    if (!node) return "";
    if (!isObjectLiteralExpression(node)) {
      scan.nonLiteral.push(`${name}: options are not an object literal in ${source(call)}`);
      return undefined;
    }
    if (node.properties.some(isSpreadAssignment)) {
      scan.nonLiteral.push(`${name}: options spread a value in ${source(call)}`);
      return undefined;
    }
    const ctx = node.properties.find(
      (p) =>
        (isPropertyAssignment(p) || isShorthandPropertyAssignment(p)) &&
        isIdentifier(p.name) &&
        p.name.text === "ctx",
    );
    if (!ctx) return "";
    const value = isPropertyAssignment(ctx) ? literal(ctx.initializer) : undefined;
    if (value === undefined)
      scan.nonLiteral.push(`${name}: ctx is not a literal in ${source(call)}`);
    return value === undefined ? undefined : `${CTX}${value}`;
  };
  // Each literal reported once, whichever pass meets it first.
  const seen = new Set<number>();
  const unwrapped = (text: string, at?: Node) => {
    if (at) {
      if (seen.has(at.pos)) return;
      seen.add(at.pos);
    }
    scan.unwrapped.push(`${name}: ${tidy(text)}`);
  };
  const textOf = (node: Node) =>
    literal(node) ?? (isTemplateExpression(node) ? source(node) : undefined);
  // What a reader sees of a literal: a template's own text, without the values it takes in.
  const ownText = (node: Node) =>
    isTemplateExpression(node)
      ? [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ")
      : (literal(node) ?? "");
  // A class list joins its parts inside a word ("h-7", "lg:grid"); a sentence's colon has a space.
  const classLike = (text: string) => CLASS_LIKE.test(text) && /\S[-:/[]\S/.test(text);
  // The literals an expression can show: through `?:` and the operators that pass a side on.
  const leaves = (node: Node | undefined): Node[] => {
    if (!node) return [];
    if (isParenthesizedExpression(node)) return leaves(node.expression);
    if (isConditionalExpression(node)) return [...leaves(node.whenTrue), ...leaves(node.whenFalse)];
    if (isBinaryExpression(node) && PICK.has(node.operatorToken.kind))
      return node.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken
        ? leaves(node.right)
        : [...leaves(node.left), ...leaves(node.right)];
    return textOf(node) === undefined ? [] : [node];
  };
  const shown = (node: Node | undefined) => {
    for (const leaf of leaves(node)) {
      const text = ownText(leaf);
      if (hasWords(text) && !classLike(text)) unwrapped(textOf(leaf) ?? text, leaf);
    }
  };

  const visit = (node: Node): void => {
    if (isImportDeclaration(node)) return;
    // t or plural passed around (items.map(t)), or i18n.t through a namespace: the test cannot
    // read the text such a call gets.
    if (isIdentifier(node) && names.has(node.text)) {
      scan.nonLiteral.push(`${name}: ${node.text} used other than as a direct call`);
      return;
    }
    if (isCallExpression(node) && isIdentifier(node.expression)) {
      const kind = names.get(node.expression.text);
      const [first, second, third] = node.arguments;
      if (kind === "t") {
        const text = literal(first);
        const suffix = options(second, node);
        if (text === undefined) scan.nonLiteral.push(`${name}: ${source(node)}`);
        else if (suffix !== undefined) addKey(text + suffix);
        for (const argument of node.arguments) visit(argument);
        return;
      }
      if (kind === "plural") {
        const suffix = options(third, node);
        const forms =
          second && isObjectLiteralExpression(second)
            ? second.properties.map((p) =>
                isPropertyAssignment(p) ? literal(p.initializer) : undefined,
              )
            : [];
        if (forms.length === 0 || forms.includes(undefined))
          scan.nonLiteral.push(`${name}: ${source(node)}`);
        else if (suffix !== undefined) for (const form of forms) addKey(`${form}${suffix}`);
        for (const argument of node.arguments) visit(argument);
        return;
      }
    }
    if (isJsxText(node) && hasWords(node.text)) unwrapped(node.text);
    // A child in braces: {busy ? "Saving" : "Save"}.
    if (
      isJsxExpression(node) &&
      node.parent &&
      (isJsxElement(node.parent) || isJsxFragment(node.parent))
    )
      shown(node.expression);
    if (isJsxAttribute(node) && isIdentifier(node.name) && ATTRIBUTES.has(node.name.text)) {
      const value = node.initializer;
      shown(value && isJsxExpression(value) ? value.expression : value);
    }
    node.forEachChild(visit);
  };
  visit(file);

  // Text properties of module-scope tables, which build their labels when the module loads.
  const table = (node: Node): void => {
    if (isArrowFunction(node) || isFunctionExpression(node) || isCallExpression(node)) return;
    if (isPropertyAssignment(node) && node.name) {
      const key = isIdentifier(node.name) || isStringLiteral(node.name) ? node.name.text : "";
      const value = node.initializer;
      const text = literal(value) ?? (isTemplateExpression(value) ? source(value) : undefined);
      const isText = TEXT_PROPERTIES.has(key) || key.startsWith("aria");
      if (isText && text !== undefined && hasWords(text)) {
        if (!classLike(text)) unwrapped(text, value);
        return;
      }
    }
    if (
      isObjectLiteralExpression(node) ||
      isArrayLiteralExpression(node) ||
      isAsExpression(node) ||
      isSatisfiesExpression(node) ||
      isPropertyAssignment(node)
    )
      node.forEachChild(table);
  };
  for (const statement of file.statements) {
    if (!isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations)
      if (declaration.initializer) table(declaration.initializer);
  }

  // Anywhere else, a literal that reads as a sentence: a returned message, a property such as
  // `detail`, a default prop, a branch of a value built before the JSX. Code that only compares,
  // keys, types, imports or reports to a developer is left out.
  const loose = (node: Node): void => {
    if (isImportDeclaration(node) || isExportDeclaration(node) || isTypeNode(node)) return;
    if (isThrowStatement(node) || isCaseClause(node) || isElementAccessExpression(node)) return;
    // A directive such as "use client".
    if (isExpressionStatement(node) && literal(node.expression) !== undefined) return;
    if (isBinaryExpression(node) && COMPARE.has(node.operatorToken.kind)) return;
    if (isJsxAttribute(node) && !(isIdentifier(node.name) && ATTRIBUTES.has(node.name.text)))
      return;
    if (isCallExpression(node) || isNewExpression(node)) {
      const callee = node.expression;
      if (isIdentifier(callee) && names.has(callee.text)) return;
      const called = isIdentifier(callee)
        ? callee.text
        : isPropertyAccessExpression(callee)
          ? source(callee)
          : "";
      if (QUIET_CALLS.test(called)) return;
    }
    if (isPropertyAssignment(node)) {
      loose(node.initializer);
      return;
    }
    const text = textOf(node);
    if (text !== undefined) {
      const words = ownText(node);
      if (SENTENCE.test(words) && !CODE_LIKE.test(words) && !classLike(words))
        unwrapped(text, node);
      if (isTemplateExpression(node)) node.forEachChild(loose);
      return;
    }
    node.forEachChild(loose);
  };
  loose(file);
}

let scanned: Promise<Scan> | undefined;
function scanWeb() {
  scanned ??= (async () => {
    const api = new API({ cwd: ROOT });
    try {
      const snapshot = await api.updateSnapshot({ openProject: join(ROOT, "tsconfig.json") });
      const [project] = snapshot.getProjects();
      if (!project) throw new Error("tsconfig.json opened no project");
      const scan: Scan = { keys: new Map(), nonLiteral: [], unwrapped: [], files: [] };
      const web = join(ROOT, "web");
      const files = (await project.program.getSourceFileNames()).filter(
        (f) =>
          f.startsWith(`${web}/`) &&
          /\.tsx?$/.test(f) &&
          !/\.(test|d)\.tsx?$/.test(f) &&
          !/\/test-[\w-]+\.tsx?$/.test(f) &&
          !f.startsWith(`${web}/i18n/`) &&
          f !== `${web}/i18n.ts`,
      );
      for (const fileName of files) {
        const file = await project.program.getSourceFile(fileName);
        if (!file) continue;
        scan.files.push(relative(ROOT, fileName));
        scanFile(file, relative(ROOT, fileName), scan);
      }
      if (files.length < 100) throw new Error(`only ${files.length} web files: a wrong project?`);
      return scan;
    } finally {
      await api.close();
    }
  })();
  return scanned;
}

// One file per zone: its source paths, its routes, where its text sits on them (`roots`, CSS) and
// what shows once their data is in (`ready`), whether it is done, and its exceptions
// ("web/<file>: <text>" → reason). Every zone's scan is empty; a zone is done when its routes
// also pass in qps (e2e/i18n.e2e.ts reads the same files), which needs the data they show marked
// data-i18n="server".
const ZoneSchema = z
  .strictObject({
    paths: z.array(z.string().startsWith("web/")).min(1),
    routes: z.array(z.string().startsWith("/")),
    roots: z.array(z.string().min(1)).min(1),
    ready: z.string().min(1),
    done: z.boolean(),
    allow: z.record(z.string(), z.string().min(3)),
  })
  .refine((zone) => !zone.done || zone.ready !== "main", {
    message: "a done zone needs an element that shows once its data is in as `ready`",
  });
// A folder path ends in "/"; a file path claims that file only.
const owns = (path: string, file: string) =>
  path.endsWith("/") ? file.startsWith(path) : file === path;
const ZONES_DIR = join(ROOT, "web/i18n/zones");
const zones = readdirSync(ZONES_DIR)
  .filter((file) => file.endsWith(".json"))
  .map((file) => ({
    zone: file.replace(/\.json$/, ""),
    ...ZoneSchema.parse(JSON.parse(readFileSync(join(ZONES_DIR, file), "utf8"))),
  }));

describe("the source", () => {
  test("every t() and plural() reads a literal and has its Spanish; no entry is left over", async () => {
    const scan = await scanWeb();
    const spanish = new Set(Object.values(ZONES).flatMap((zone) => Object.keys(zone)));
    const missing = [...scan.keys]
      .filter(([key]) => !spanish.has(key))
      .map(([key, files]) => `${JSON.stringify(key)} (${[...files].join(", ")})`);
    const unused = [...spanish].filter((key) => !scan.keys.has(key));
    expect({ nonLiteral: scan.nonLiteral, missing, unused }).toEqual({
      nonLiteral: [],
      missing: [],
      unused: [],
    });
  }, 60_000);

  test("no zone shows text outside t(), and its exceptions still match", async () => {
    const scan = await scanWeb();
    const found = new Set(scan.unwrapped);
    const problems: string[] = [];
    for (const { zone, paths, allow } of zones) {
      const mine = scan.unwrapped.filter((hit) =>
        paths.some((path) => owns(path, hit.slice(0, hit.indexOf(": ")))),
      );
      for (const entry of Object.keys(allow))
        if (!found.has(entry)) problems.push(`${zone}: stale exception ${entry}`);
      problems.push(...mine.filter((hit) => !(hit in allow)).map((hit) => `${zone}: ${hit}`));
    }
    expect(problems).toEqual([]);
  }, 60_000);

  test("every interface file of web/ belongs to exactly one zone", async () => {
    const scan = await scanWeb();
    const wrong = scan.files
      .map((file) => ({ file, owners: zones.filter((z) => z.paths.some((p) => owns(p, file))) }))
      .filter(({ owners }) => owners.length !== 1)
      .map(({ file, owners }) => `${file}: ${owners.map((z) => z.zone).join(", ") || "no zone"}`);
    const empty = zones.flatMap((z) =>
      z.paths
        .filter((p) => !scan.files.some((f) => owns(p, f)))
        .map((p) => `${z.zone}: ${p} owns no file`),
    );
    expect([...wrong, ...empty]).toEqual([]);
  }, 60_000);
});
