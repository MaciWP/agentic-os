import { describe, expect, test } from "bun:test";
import { openLink, safeHref } from "./links.ts";

const press = (uri: string) => {
  const opened: string[] = [];
  const notices: string[] = [];
  openLink(
    uri,
    (m) => notices.push(m),
    (href) => opened.push(href),
  );
  return { opened, notices };
};

describe("openLink", () => {
  test("opens http and https links", () => {
    expect(press("https://example.com/a?b=1").opened).toEqual(["https://example.com/a?b=1"]);
    expect(press("http://localhost:4317/").opened).toEqual(["http://localhost:4317/"]);
  });
  test("refuses any other scheme with a notice", () => {
    for (const uri of ["javascript:alert(1)", "file:///etc/passwd", "not a url"]) {
      const { opened, notices } = press(uri);
      expect(opened).toEqual([]);
      expect(notices).toEqual([
        "Only http and https links open here; copy the address to open it elsewhere.",
      ]);
    }
  });
});

describe("safeHref", () => {
  test("keeps only parsed http(s) URLs", () => {
    expect(safeHref("https://example.com")).toBe("https://example.com/");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref(42)).toBeNull();
  });
});
