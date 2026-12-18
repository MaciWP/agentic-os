import { afterEach, describe, expect, test } from "bun:test";
import { PROMPT_REFUSAL_TEXT } from "../../../shared/work-bar.ts";
import { ApiError } from "../../api.ts";
import { memoryStorage } from "../../test-storage.ts";
import {
  bringBlocked,
  bringErrorText,
  bringLabel,
  bringMode,
  checkSelection,
  decodeBring,
  discardSelection,
  encodeBring,
  imagesIn,
  pasteProblem,
  pathsTyped,
  reportTarget,
  retryable,
  sendWithImages,
  uploadImage,
  uploadSelection,
  withMode,
} from "./bring.ts";
import { terminal } from "./test-fixtures.ts";

describe("bring", () => {
  test("an item survives the drag, and only an item this app wrote comes out of a drop", () => {
    const ticket = { ticket: "ABC-101" };
    const pr = { pr: { repo: "api", number: 7 } };
    expect(decodeBring(encodeBring(ticket))).toEqual(ticket);
    for (const task of ["work", "review"] as const)
      expect(decodeBring(encodeBring({ ticket: "ABC-101", task }))).toEqual({
        ticket: "ABC-101",
        task,
      });
    expect(decodeBring(encodeBring(pr))).toEqual(pr);
    expect(decodeBring(encodeBring({ ...pr, task: "review" }))).toEqual({ ...pr, task: "review" });
    const images = {
      images: ["pasted:a.png", "captured:b.png", "folder:Captura 10.00.00\u202fp. m. #2.png"],
    };
    expect(decodeBring(encodeBring(images))).toEqual(images);
    for (const raw of [
      "ABC-101",
      "null",
      "[]",
      '"ABC-101"',
      '{"ticket":"abc-101; rm -rf ~"}',
      '{"ticket":"ABC-101","pr":{"repo":"api","number":7}}',
      '{"pr":{"repo":"","number":7}}',
      '{"pr":{"repo":"api","number":0}}',
      '{"pr":{"repo":"api","number":1.5}}',
      '{"pr":{"repo":"api","number":"7"}}',
      '{"pr":null}',
      '{"text":"rm -rf ~"}',
      '{"ticket":"ABC-101","intent":"review"}',
      '{"ticket":"ABC-101","task":"merge"}',
      '{"ticket":"ABC-101","task":null}',
      '{"ticket":"ABC-101","task":"review","text":"extra"}',
      '{"task":"review"}',
      '{"pr":{"repo":"api","number":7},"task":"work"}',
      '{"images":["pasted:a.png"],"task":"review"}',
      '{"images":[]}',
      '{"images":["/etc/passwd"]}',
      '{"images":["folder:../x.png"]}',
      '{"images":["folder:a\\\\b.png"]}',
      '{"images":["nope:x.png"]}',
      '{"images":[1]}',
      '{"images":"pasted:a.png"}',
      `{"images":${JSON.stringify(Array(6).fill("pasted:a.png"))}}`,
    ])
      expect([raw, decodeBring(raw)]).toEqual([raw, null]);
  });

  test("the mode adds the task, work for mine and review for the rest, or takes it away", () => {
    const pr = { pr: { repo: "api", number: 7 } };
    expect(withMode({ ticket: "ABC-1" }, "content")).toEqual({ ticket: "ABC-1" });
    expect(withMode({ ticket: "ABC-1", task: "work" }, "content")).toEqual({ ticket: "ABC-1" });
    expect(withMode({ ticket: "ABC-1" }, "task")).toEqual({ ticket: "ABC-1", task: "work" });
    expect(withMode({ ticket: "ABC-1" }, "task", false)).toEqual({
      ticket: "ABC-1",
      task: "review",
    });
    expect(withMode(pr, "content")).toEqual(pr);
    expect(withMode(pr, "task")).toEqual({ ...pr, task: "review" });
    const images = { images: ["pasted:a.png"] };
    expect(withMode(images, "task")).toBe(images);
  });

  test("labels name the ticket or the PR", () => {
    expect(bringLabel({ ticket: "ABC-101" })).toBe("ABC-101");
    expect(bringLabel({ pr: { repo: "api", number: 7 } })).toBe("api#7");
    expect(bringLabel({ images: ["pasted:a.png"] })).toBe("1 image");
    expect(bringLabel({ images: ["pasted:a.png", "folder:b.png"] })).toBe("2 images");
  });

  test("a running shell or agent takes it; env commands, ended and gone terminals do not", () => {
    expect(bringBlocked(terminal({ harness: "shell" }))).toBeNull();
    expect(bringBlocked(terminal({ harness: "claude" }))).toBeNull();
    expect(bringBlocked(terminal({ harness: "env" }))).toBe("an environment command takes no text");
    // An ended env command still says what it is, not that it ended.
    expect(bringBlocked(terminal({ harness: "env", state: "exited" }))).toBe(
      "an environment command takes no text",
    );
    expect(bringBlocked(terminal({ state: "exited" }))).toBe("the terminal is not running");
    expect(bringBlocked(terminal({ state: "failed" }))).toBe("the terminal is not running");
    expect(bringBlocked(undefined)).toBe("the terminal no longer exists");
  });

  test("a bar prompt survives the drag, keeps its mode and names its file", () => {
    const item = { prompt: "prompts:Review ticket.md" };
    expect(decodeBring(encodeBring(item))).toEqual(item);
    expect(withMode(item, "task")).toEqual(item);
    expect(bringLabel(item)).toBe("“Review ticket”");
    for (const bad of [{ prompt: "" }, { prompt: 1 }, { prompt: "p", task: "work" }])
      expect(decodeBring(JSON.stringify(bad))).toBeNull();
  });

  test("a bar prompt needs Claude or Codex waiting for its next message", () => {
    const idle = { sessionId: "s", state: "needs_you" as const };
    expect(bringBlocked(terminal({ harness: "claude", agent: idle }), true)).toBeNull();
    expect(
      bringBlocked(terminal({ harness: "claude", agent: { ...idle, state: "working" } }), true),
    ).toBe("the agent is working");
    expect(bringBlocked(terminal({ harness: "grok", agent: null }), true)).toBe(
      "it is not known whether this agent is free",
    );
    expect(bringBlocked(terminal({ harness: "shell" }), true)).toBe(
      PROMPT_REFUSAL_TEXT.not_an_agent,
    );
    // The usual checks come first.
    expect(bringBlocked(terminal({ harness: "claude", state: "exited" }), true)).toBe(
      "the terminal is not running",
    );
    expect(bringErrorText(new ApiError(409, "missing", "{{ticket}}"))).toBe(
      "this terminal is missing {{ticket}}",
    );
  });

  test("the server's refusals read as sentences; a rejected PR keeps the server's reason", () => {
    expect(bringErrorText(new ApiError(409, "no_paste", ""))).toContain(
      "does not accept pasted text yet",
    );
    expect(bringErrorText(new ApiError(409, "not_running", ""))).toBe(
      "the terminal is not running",
    );
    expect(
      bringErrorText(new ApiError(400, "launch_rejected", "pull request api#9 is closed")),
    ).toBe("pull request api#9 is closed");
    expect(bringErrorText(new ApiError(400, "jira_not_configured", ""))).toBe(
      "Jira is not configured",
    );
  });
});

describe("pasted images", () => {
  const file = (type: string, size = 4) => new File([new Uint8Array(size)], "x", { type });
  // The items a clipboard carries, as the paste event hands them over.
  const clipboard = (...items: { kind: string; type: string; file?: File }[]) =>
    ({
      items: items.map((i) => ({ ...i, getAsFile: () => i.file ?? null })),
    }) as unknown as DataTransfer;

  test("every image in order wins over the text beside it; other files are counted", () => {
    const png = file("image/png");
    const jpg = file("image/jpeg");
    const both = clipboard(
      { kind: "string", type: "text/plain" },
      { kind: "file", type: "image/png", file: png },
      { kind: "file", type: "application/pdf", file: file("application/pdf") },
      { kind: "file", type: "image/jpeg", file: jpg },
    );
    expect(imagesIn(both)).toEqual({ images: [png, jpg], others: 1 });
    expect(imagesIn(clipboard({ kind: "string", type: "text/plain" }))).toEqual({
      images: [],
      others: 0,
    });
    expect(
      imagesIn(clipboard({ kind: "file", type: "image/svg+xml", file: file("image/svg+xml") })),
    ).toEqual({ images: [], others: 1 });
    expect(imagesIn(null)).toEqual({ images: [], others: 0 });
  });

  test("a paste says what went wrong, and nothing when every image was typed", () => {
    expect(pasteProblem({ kept: ["a"], typed: 1, failed: [], refused: null })).toBeNull();
    expect(
      pasteProblem({ kept: ["a"], typed: 0, failed: [], refused: "the terminal is not running" }),
    ).toMatch(/^Could not paste the image: the terminal is not running\. It is in the history/);
    expect(pasteProblem({ kept: ["a", "b"], typed: 0, failed: [], refused: "x" })).toMatch(
      /^Could not paste any of the 2 images: x\. They are in the history/,
    );
    expect(
      pasteProblem({
        kept: ["a", "b", "c", "d", "e", "f", "g"],
        typed: 5,
        failed: [],
        refused: null,
      }),
    ).toBe("Pasted 5 of 7 images: at most 5 at a time; the rest are in the history.");
    expect(
      pasteProblem({ kept: ["a"], typed: 1, failed: ["the image is over 10 MB"], refused: null }),
    ).toBe("Could not save an image: the image is over 10 MB.");
    expect(pasteProblem({ kept: [], typed: 0, failed: ["x", "y"], refused: null })).toBe(
      "Could not save 2 images: x.",
    );
  });

  test("an image over the cap is refused before it is sent", async () => {
    await expect(uploadImage(file("image/png", (10 << 20) + 1))).rejects.toThrow("10 MB");
  });

  test("every focus tells the hub, with the label cut; a failed send is dropped", async () => {
    const sent: [string, string][] = [];
    const saved = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      sent.push([url, String(init.body)]);
      if (sent.length === 3) throw new TypeError("Failed to fetch");
      return new Response("{}");
    }) as typeof fetch;
    try {
      reportTarget("t1", "Claude · repo/app");
      reportTarget("t2", "x".repeat(100));
      reportTarget("t1", "Claude · repo/app");
      await Bun.sleep(1);
      expect(sent).toEqual([
        ["/api/images/target", JSON.stringify({ terminal: "t1", label: "Claude · repo/app" })],
        ["/api/images/target", JSON.stringify({ terminal: "t2", label: "x".repeat(80) })],
        ["/api/images/target", JSON.stringify({ terminal: "t1", label: "Claude · repo/app" })],
      ]);
    } finally {
      globalThis.fetch = saved;
    }
  });

  test("a Send types the paths, then the words; after a failed send the next batch goes after a space", async () => {
    const sent: string[] = [];
    let refuse: string | null = null;
    const saved = globalThis.fetch;
    const startedAt = "2026-12-17T00:00:00.000Z";
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      // Paths go only to the process the box was written for: its start is read first.
      if (url.endsWith("/api/terminals"))
        return Response.json({ terminals: [{ id: "s1", startedAt, state: "running" }] });
      const call = `${url.split("/").pop()} ${String(init.body)}`;
      sent.push(call);
      if (refuse && call.startsWith(refuse))
        return Response.json({ error: "busy", detail: "the terminal is busy" }, { status: 409 });
      return Response.json({ sent: true });
    }) as typeof fetch;
    try {
      let typed = 0;
      const onTyped = () => typed++;
      // A refused paste sends nothing else and keeps the images.
      refuse = "bring";
      expect(await sendWithImages("s1", ["pasted:a.png"], "hi", onTyped)).toContain(
        "Could not paste the image",
      );
      expect(typed).toBe(0);
      // Typed, then the words refused: the paths are the prompt's.
      refuse = "send";
      await expect(sendWithImages("s1", ["pasted:a.png"], "hi", onTyped)).rejects.toThrow();
      expect(typed).toBe(1);
      // The retry with one more image: a space, the new path, then the words after a space.
      refuse = null;
      sent.length = 0;
      expect(await sendWithImages("s1", ["pasted:b.png"], "hi", onTyped)).toBeNull();
      expect(sent).toEqual([
        `send ${JSON.stringify({ text: " ", expectedStartedAt: startedAt })}`,
        `bring ${JSON.stringify({ images: ["pasted:b.png"] })}`,
        `send ${JSON.stringify({ text: " hi", enter: true, expectedStartedAt: startedAt })}`,
      ]);
      // Settled: the next message starts clean.
      sent.length = 0;
      expect(await sendWithImages("s1", [], "next", onTyped)).toBeNull();
      expect(sent).toEqual([`send ${JSON.stringify({ text: "next", enter: true })}`]);
    } finally {
      globalThis.fetch = saved;
    }
  });

  test("the server's refusals read as words", () => {
    expect(bringErrorText(new ApiError(403, "capture_denied", ""))).toContain("Screen Recording");
    expect(bringErrorText(new ApiError(400, "bad_image", ""))).toContain("not a valid");
    expect(bringErrorText(new ApiError(413, "too_large", ""))).toBe("the image is over 10 MB");
    expect(bringErrorText(new ApiError(410, "image_gone", ""))).toContain("no longer in");
  });

  test("the mode is content unless this browser chose task, also under the old name", () => {
    let disk = memoryStorage("local", {});
    expect(bringMode.get()).toBe("content");
    disk.restore();
    disk = memoryStorage("local", { "bring-mode": "task" });
    expect(bringMode.get()).toBe("task");
    expect(Object.fromEntries(disk.data)).toEqual({ "aos.bring-mode": "task" });
    disk.restore();
    disk = memoryStorage("local", { "aos.bring-mode": "other" });
    expect(bringMode.get()).toBe("content");
    disk.restore();
  });
});

describe("file uploads", () => {
  const target = {
    id: "t1",
    startedAt: "2026-12-17T10:00:00.000Z",
    lastInputAt: null,
    state: "running",
  };
  const saved = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = saved;
  });
  // A hub with one running terminal per id asked; `start` may refuse a file by name, and
  // `appended` runs while each piece is in flight. Returns the ops it received, in order.
  const hub = (start: (name: string) => Response | null = () => null, appended = () => {}) => {
    const ops: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (!init?.method) return Response.json({ terminals: [target, { ...target, id: "s2" }] });
      // A piece: raw bytes, its place in the query (server/features/terminals/files.ts).
      const query = new URL(String(url), "http://hub.invalid").searchParams;
      if (query.has("offset")) {
        expect(new Headers(init.headers).get("content-type")).toBe("application/octet-stream");
        ops.push("append");
        appended();
        const upload = query.get("upload") ?? "";
        const offset = Number(query.get("offset")) + (init.body as Blob).size;
        return Response.json({ upload, offset, id: `file:${upload}` });
      }
      const body = JSON.parse(String(init.body));
      if (String(url).endsWith("/api/images")) {
        ops.push("image");
        return Response.json({ item: { id: `pasted:${ops.length}.png` } });
      }
      if (!String(url).endsWith("/files")) {
        ops.push(`${String(url).split("/").pop()} ${String(init.body)}`);
        if (body.attachments) throw new TypeError("Failed to fetch");
        return Response.json({ sent: true });
      }
      ops.push(`${body.op} ${body.name ?? ""}`.trim());
      if (body.op === "cancel") return Response.json({ cancelled: true });
      return start(body.name) ?? Response.json({ upload: crypto.randomUUID(), offset: 0 });
    }) as typeof fetch;
    return ops;
  };

  test("a piece answered after Cancel shows no progress", async () => {
    const controller = new AbortController();
    hub(undefined, () => controller.abort());
    const reports: string[] = [];
    const files = [new File(["abc"], "a.txt")];
    await expect(
      uploadSelection("t1", files, controller.signal, (m) => reports.push(m)),
    ).rejects.toThrow();
    expect(reports).toEqual(["Uploading a.txt to this computer · 0%"]);
  });

  test("a Retry uploads only the files that did not finish", async () => {
    let full = true;
    const ops = hub((name) =>
      name === "b.txt" && full ? Response.json({ error: "file_full" }, { status: 507 }) : null,
    );
    const files = [new File(["abc"], "a.txt"), new File(["de"], "b.txt")];
    const signal = new AbortController().signal;
    await expect(uploadSelection("t1", files, signal, () => {})).rejects.toThrow();
    full = false;
    ops.length = 0;
    const batch = await uploadSelection("t1", files, signal, () => {});
    expect(ops).toEqual(["start b.txt", "append"]);
    expect(batch.ids).toHaveLength(2);
  });

  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

  test("the files go up before the images; the box keeps the order they were picked in", async () => {
    const ops = hub();
    const files = [new File([PNG], "shot.png"), new File(["abc"], "a.txt")];
    const batch = await uploadSelection("t1", files, new AbortController().signal, () => {});
    expect(ops).toEqual(["start a.txt", "append", "image"]);
    expect(batch.ids[0]).toStartWith("pasted:");
    expect(batch.ids[1]).toStartWith("file:");
  });

  test("a terminal that takes no file refuses before any image is kept", async () => {
    const ops = hub(() => Response.json({ error: "file_sandbox" }, { status: 409 }));
    const files = [new File([PNG], "shot.png"), new File(["abc"], "a.txt")];
    const err = await uploadSelection("t1", files, new AbortController().signal, () => {}).catch(
      (e) => e,
    );
    expect(ops).toEqual(["start a.txt"]);
    expect(retryable(err)).toBe(false);
  });

  test("only what can go otherwise is offered again", () => {
    const limits = (() => {
      try {
        checkSelection([], 9);
      } catch (e) {
        return e;
      }
    })();
    expect(retryable(limits)).toBe(false);
    for (const code of ["file_large", "file_full", "file_sandbox", "file_invalid"])
      expect(retryable(new ApiError(409, code, ""))).toBe(false);
    expect(retryable(new ApiError(413, "too_large", ""))).toBe(false);
    for (const code of ["file_prompt", "file_stale", "file_gone"])
      expect(retryable(new ApiError(409, code, ""))).toBe(true);
    expect(retryable(new ApiError(503, "internal", ""))).toBe(true);
    expect(retryable(new TypeError("Failed to fetch"))).toBe(true);
  });

  test("a selection given up frees its finished copies, and a new pick uploads them again", async () => {
    const ops = hub();
    const files = [new File(["abc"], "a.txt")];
    const signal = new AbortController().signal;
    const first = await uploadSelection("t1", files, signal, () => {});
    ops.length = 0;
    discardSelection(files);
    await Bun.sleep(0);
    expect(ops).toEqual(["cancel"]);
    ops.length = 0;
    const again = await uploadSelection("t1", files, signal, () => {});
    expect(ops).toEqual(["start a.txt", "append"]);
    expect(again.ids).not.toEqual(first.ids);
  });

  test("paths a terminal refused cleanly put no space before the next words", async () => {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (!init?.method) return Response.json({ terminals: [{ ...target, id: "s3" }] });
      if (String(url).endsWith("/bring"))
        return Response.json({ error: "file_prompt" }, { status: 409 });
      return Response.json({ sent: true, url: String(url), body: String(init.body) });
    }) as typeof fetch;
    const file = "file:0b7c3c1e-2f4a-4d6b-9c8d-1e2f3a4b5c6d";
    await expect(sendWithImages("s3", [file], "hi", () => {})).rejects.toThrow();
    const sent: string[] = [];
    const answer = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method) sent.push(String(init.body));
      return answer(url, init);
    }) as typeof fetch;
    expect(await sendWithImages("s3", [], "hi", () => {})).toBeNull();
    expect(sent).toEqual([JSON.stringify({ text: "hi", enter: true })]);
  });

  test("paths typed while the tile reads, or maybe typed, put the next words after a space", async () => {
    const ops = hub();
    pathsTyped("s2", target.startedAt);
    expect(await sendWithImages("s2", [], "hi", () => {})).toBeNull();
    expect(ops).toEqual([
      `send ${JSON.stringify({ text: " hi", enter: true, expectedStartedAt: target.startedAt })}`,
    ]);
    // A bring whose reply was lost may have typed the paths: the resend keeps the space.
    const file = "file:0b7c3c1e-2f4a-4d6b-9c8d-1e2f3a4b5c6d";
    await expect(sendWithImages("t1", [file], "hi", () => {})).rejects.toThrow();
    ops.length = 0;
    expect(await sendWithImages("t1", [], "hi", () => {})).toBeNull();
    expect(ops).toEqual([
      `send ${JSON.stringify({ text: " hi", enter: true, expectedStartedAt: target.startedAt })}`,
    ]);
  });
});
