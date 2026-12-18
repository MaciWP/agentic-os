import { afterEach, expect, test } from "bun:test";
import { MAX_BRING_IMAGES } from "../../../shared/terminals.ts";
import { memoryStorage } from "../../test-storage.ts";
import {
  attachedTo,
  attachFiles,
  attachIds,
  attachPicked,
  attachProblem,
  attachTerminalFiles,
  clearAttached,
  detach,
  dropIfGone,
} from "./attachments.tsx";
import "./test-fixtures.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("ids join the box once each, up to the cap, kept on disk; the rest are named", () => {
  const disk = memoryStorage("local");
  try {
    attachIds("t1", ["pasted:a.png", "pasted:b.png", "pasted:a.png"]);
    expect(attachedTo("t1")).toEqual(["pasted:a.png", "pasted:b.png"]);
    attachIds("t1", [
      "pasted:b.png",
      "pasted:c.png",
      "pasted:d.png",
      "pasted:e.png",
      "pasted:f.png",
      "pasted:g.png",
    ]);
    expect(attachedTo("t1")).toEqual([
      "pasted:a.png",
      "pasted:b.png",
      "pasted:c.png",
      "pasted:d.png",
      "pasted:e.png",
    ]);
    expect(JSON.parse(disk.data.get("aos.attach:t1") ?? "[]")).toHaveLength(MAX_BRING_IMAGES);
    detach("t1", "pasted:c.png");
    expect(attachedTo("t1")).toEqual([
      "pasted:a.png",
      "pasted:b.png",
      "pasted:d.png",
      "pasted:e.png",
    ]);
    // A stored draft that holds anything but history or file ids is no draft.
    disk.data.set("aos.attach:t1", JSON.stringify(["../etc/passwd"]));
    expect(attachedTo("t1")).toEqual([]);
    clearAttached("t1");
    expect(disk.data.has("aos.attach:t1")).toBe(false);
  } finally {
    disk.restore();
  }
});

test("a selection over the limits holds no place in the box", async () => {
  const disk = memoryStorage("local");
  try {
    const six = Array.from({ length: 6 }, (_, i) => new File(["x"], `${i}.txt`));
    await attachTerminalFiles("t10", six);
    attachPicked("t10", ["pasted:a.png"]);
    expect(attachedTo("t10")).toEqual(["pasted:a.png"]);
  } finally {
    disk.restore();
  }
});

test("one wording names every image left out", () => {
  expect(attachProblem({})).toBeNull();
  expect(attachProblem({ others: 2, failed: ["the image is over 10 MB"], over: 1 })).toBe(
    "Only PNG, JPEG, GIF or WebP images can be attached. Could not attach an image: the image is over 10 MB. At most 5 images go with one message; one was left out.",
  );
});

test("files are kept in the history one by one; a refused one does not stop the rest", async () => {
  const disk = memoryStorage("local");
  const sent: unknown[] = [];
  globalThis.fetch = (async (_: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    sent.push(body.source ?? null);
    return body.image.mime === "image/png"
      ? Response.json({ item: { id: `pasted:${sent.length}.png` } })
      : Response.json({ error: "bad_request", detail: "not an image" }, { status: 400 });
  }) as typeof fetch;
  try {
    const png = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
    const gif = new File([new Uint8Array([1])], "b.gif", { type: "image/gif" });
    await attachFiles("t2", [png, gif, png]);
    expect(attachedTo("t2")).toEqual(["pasted:1.png", "pasted:3.png"]);
    expect(sent).toEqual([null, null, null]);
  } finally {
    disk.restore();
  }
});

test("a room's pick from the history is copied as a note image; a note image stays as it is", async () => {
  const disk = memoryStorage("local");
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api/, "/api");
    asked.push(`${init?.method ?? "GET"} ${url}`);
    if (!init?.method)
      return new Response(new Uint8Array([0x89, 0x50]), {
        headers: { "content-type": "image/png" },
      });
    const body = JSON.parse(String(init.body));
    return Response.json({ item: { id: `${body.source}:copy.png` } });
  }) as typeof fetch;
  try {
    await attachPicked("room:c1", ["folder:shot.png", "note:kept.png"], "note");
    expect(attachedTo("room:c1")).toEqual(["note:copy.png", "note:kept.png"]);
    expect(asked).toEqual(["GET /api/images/folder%3Ashot.png", "POST /api/images"]);
  } finally {
    disk.restore();
  }
});

test("a thumbnail that fails to draw leaves the box only when its image is gone", async () => {
  const disk = memoryStorage("local");
  const answers: Record<string, number | "offline"> = {
    "gone.png": 410,
    "unknown.png": 404,
    "down.png": 500,
    "blip.png": "offline",
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const name = decodeURIComponent(String(input)).split(":").pop() ?? "";
    const answer = answers[name];
    if (answer === "offline") throw new TypeError("Failed to fetch");
    return new Response(null, { status: answer });
  }) as typeof fetch;
  try {
    const ids = Object.keys(answers).map((name) => `pasted:${name}`);
    attachIds("t3", ids);
    for (const id of ids) await dropIfGone("t3", id);
    expect(attachedTo("t3")).toEqual(["pasted:down.png", "pasted:blip.png"]);
  } finally {
    disk.restore();
  }
});

test("a pick from the history waits while files upload into the same box", async () => {
  const disk = memoryStorage("local");
  let answer: (res: Response) => void = () => {};
  globalThis.fetch = ((_: RequestInfo | URL) =>
    new Promise<Response>((resolve) => (answer = resolve))) as typeof fetch;
  try {
    const upload = attachTerminalFiles("t9", [new File(["abc"], "a.txt")]);
    attachPicked("t9", ["pasted:a.png"]);
    attachIds("t9", ["pasted:b.png"]);
    await attachFiles("t9", [new File(["png"], "c.png", { type: "image/png" })]);
    expect(attachedTo("t9")).toEqual([]);
    answer(Response.json({ error: "gone" }, { status: 500 }));
    await upload;
  } finally {
    disk.restore();
  }
});
