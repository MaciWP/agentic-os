import { describe, expect, test } from "bun:test";
import { openLink, safeHref } from "./links.ts";

const press = (uri: string) => {
  const opened: string[] = [];
  const paths: string[] = [];
  const handed: string[] = [];
  const notices: string[] = [];
  openLink(uri, {
    notice: (m) => notices.push(m),
    openPath: (p) => paths.push(p),
    open: (href) => opened.push(href),
    handOff: (href) => handed.push(href),
  });
  return { opened, paths, handed, notices };
};

describe("openLink", () => {
  test("opens http and https links in a new tab", () => {
    expect(press("https://example.com/a?b=1").opened).toEqual(["https://example.com/a?b=1"]);
    expect(press("http://localhost:4317/").opened).toEqual(["http://localhost:4317/"]);
  });
  test("sends file links to the server, as they came", () => {
    const { paths, opened, notices } = press("file:///Users/me/a%20b.png");
    expect(paths).toEqual(["file:///Users/me/a%20b.png"]);
    expect(opened).toEqual([]);
    expect(notices).toEqual([]);
  });
  test("hands an app's scheme to the browser", () => {
    for (const uri of ["vscode://file/a.ts", "mailto:a@b.c", "slack://open"]) {
      expect(press(uri).handed).toEqual([uri]);
    }
  });
  test("refuses schemes that run in the browser, unknown app schemes, and what is not a URL", () => {
    for (const uri of [
      "javascript:alert(1)",
      "x-installer://run?pkg=1",
      "smb://host/share",
      "data:text/html,x",
      "blob:x",
      "about:blank",
      "not a url",
    ]) {
      const { opened, paths, handed, notices } = press(uri);
      expect([...opened, ...paths, ...handed]).toEqual([]);
      expect(notices).toEqual([
        "This link does not open here; copy the address to open it elsewhere.",
      ]);
    }
  });
});

describe("safeHref", () => {
  test("keeps only parsed http(s) URLs", () => {
    expect(safeHref("https://example.com")).toBe("https://example.com/");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("file:///etc/hosts")).toBeNull();
    expect(safeHref(42)).toBeNull();
  });
});
