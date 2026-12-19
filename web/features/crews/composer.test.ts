import { expect, test } from "bun:test";
import { appendDictation, pastPosts, splitImages, withImages } from "./composer.tsx";
import { boxDraft, setBoxDraft } from "./selection.ts";

test("↑ walks the user's own posts, newest first", () => {
  const posts = [
    { from: "user", kind: "post", text: "first" },
    { from: "t1", kind: "post", text: "lead" },
    { from: "user", kind: "system", text: "answered" },
    { from: "user", kind: "post", text: "second" },
  ] as unknown as Parameters<typeof pastPosts>[0]["posts"];
  expect(pastPosts({ posts })).toEqual(["second", "first"]);
});

test("a dictation lands after the room's draft, one space apart", () => {
  setBoxDraft("c1", { text: "" });
  appendDictation("c1", "mundo");
  expect(boxDraft("c1").text).toBe("mundo");
  setBoxDraft("c1", { text: "hola" });
  appendDictation("c1", "mundo");
  expect(boxDraft("c1").text).toBe("hola mundo");
  setBoxDraft("c1", { text: "@lead\n" });
  appendDictation("c1", "mira");
  expect(boxDraft("c1").text).toBe("@lead\nmira");
  // Another crew's draft is untouched.
  expect(boxDraft("c2").text).toBe("");
});

test("a post carries its images as lines after the text, and ↑ reads them back out", () => {
  const ids = ["note:a.png", "note:b.png"];
  expect(withImages("@lead look", ids)).toBe(
    "@lead look\n![Attached image](/api/images/note:a.png)\n![Attached image](/api/images/note:b.png)",
  );
  expect(withImages("", ["note:a.png"])).toBe("![Attached image](/api/images/note:a.png)");
  expect(splitImages(withImages("@lead look\nsecond line", ids))).toEqual({
    text: "@lead look\nsecond line",
    ids,
  });
  // What the box wrote before the strip: the line inside the text, under another name.
  expect(splitImages("@lead look \n![Pasted image](/api/images/note:a.png)\n")).toEqual({
    text: "@lead look",
    ids: ["note:a.png"],
  });
  // An image named inside a sentence is the text's, not an attachment.
  expect(splitImages("see ![x](/api/images/note:a.png) here").ids).toEqual([]);
});
