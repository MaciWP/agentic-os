import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { FILE_CHUNK, MAX_FILE_BYTES } from "../../../shared/terminals.ts";
import { AttachmentStore, safeName } from "./store.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function setup(count = 1024, bytes = 1 << 30) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aos-files-")));
  roots.push(root);
  let now = Date.now();
  const store = new AttachmentStore(root, () => now, { count, bytes });
  return {
    store,
    root,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
test("a replay compares the last range, also after publication", async () => {
  const { store, root } = setup();
  const { upload } = await store.start("one", "q3 report.pdf", FILE_CHUNK + 1);
  const part = Buffer.alloc(FILE_CHUNK, 97);
  await expect(store.append("one", upload, 1, part)).rejects.toThrow("offset");
  await expect(store.append("two", upload, 0, part)).rejects.toThrow("gone");
  const ack = await store.append("one", upload, 0, part);
  expect(await store.append("one", upload, 0, part)).toEqual(ack);
  await expect(store.resolve("one", `file:${upload}`)).rejects.toThrow("gone");
  const end = await store.append("one", upload, FILE_CHUNK, Buffer.from("A"));
  expect(await store.append("one", upload, FILE_CHUNK, Buffer.from("A"))).toEqual(end);
  await expect(store.append("one", upload, FILE_CHUNK, Buffer.from("B"))).rejects.toThrow("offset");
  const id = end.id ?? "";
  const restored = new AttachmentStore(root);
  const path = await restored.resolve("one", id);
  expect(basename(path)).toBe("q3-report.pdf");
  expect(readFileSync(path).equals(Buffer.concat([part, Buffer.from("A")]))).toBe(true);
  await expect(restored.resolve("two", id)).rejects.toThrow("gone");
  unlinkSync(path);
  const other = join(root, "outside");
  writeFileSync(other, "original");
  symlinkSync(other, path);
  await expect(restored.resolve("one", id)).rejects.toThrow("gone");
  expect(readFileSync(other, "utf8")).toBe("original");
});
test("quota includes reservations and zero bytes, cancellation and expiry release slots", async () => {
  const { store, advance } = setup(2, MAX_FILE_BYTES);
  const both = await Promise.allSettled(["a", "b"].map((t) => store.start(t, "f", MAX_FILE_BYTES)));
  expect(both.map((x) => x.status)).toEqual(["fulfilled", "rejected"]);
  const empty = await store.start("b", "empty", 0);
  expect(readFileSync(await store.resolve("b", empty.id ?? "")).length).toBe(0);
  await expect(store.start("a", "empty", 0)).rejects.toThrow("full");
  advance(16 * 60000);
  const { upload } = await store.start("a", "f", 1);
  await store.cancel("a", upload);
  await store.start("b", "f", 1);
  advance(8 * 86400000);
  await store.sweep();
  await expect(store.resolve("b", empty.id ?? "")).rejects.toThrow("gone");
});
async function publish(store: AttachmentStore, root: string, owner: string, size: number) {
  const { upload } = await store.start(owner, "a.txt", size);
  await store.append(owner, upload, 0, Buffer.alloc(size, 97));
  return join(root, readdirSync(root).find((name) => name.endsWith(upload)) ?? "");
}
test("a folder with something else in it counts its bytes and goes after a week", async () => {
  const { store, root, advance } = setup(10, 3000);
  const dir = await publish(store, root, "one", 2000);
  writeFileSync(join(dir, ".DS_Store"), "x");
  await expect(store.start("one", "b", 2000)).rejects.toThrow("full");
  advance(8 * 86400000);
  await store.sweep();
  expect(readdirSync(root)).toEqual([]);
  await store.start("one", "b", 2000);
});
test("an empty folder left by a crash frees its place", async () => {
  const { store, root, advance } = setup(1);
  mkdirSync(join(root, `${"0".repeat(32)}-${randomUUID()}`));
  await expect(store.start("one", "b", 1)).rejects.toThrow("full");
  advance(16 * 60000);
  await store.start("one", "b", 1);
});
test("a folder that cannot be pruned is counted and does not stop the uploads", async () => {
  const { store, root, advance } = setup();
  const dir = await publish(store, root, "one", 10);
  chmodSync(dir, 0o500);
  try {
    advance(8 * 86400000);
    await store.sweep();
    await store.start("one", "b", 1);
    expect(readdirSync(root)).toContain(basename(dir));
  } finally {
    chmodSync(dir, 0o700);
  }
});
test("a last piece whose publishing failed publishes on its replay", async () => {
  const { store, root } = setup();
  const { upload } = await store.start("one", "a.txt", 2);
  const dir = join(root, readdirSync(root).find((name) => name.endsWith(upload)) ?? "");
  chmodSync(dir, 0o500);
  try {
    await expect(store.append("one", upload, 0, Buffer.from("ab"))).rejects.toThrow("file_storage");
  } finally {
    chmodSync(dir, 0o700);
  }
  const done = await store.append("one", upload, 0, Buffer.from("ab"));
  expect(readFileSync(await store.resolve("one", done.id ?? ""), "utf8")).toBe("ab");
});
test("a finished copy given up leaves the cache at once", async () => {
  const { store, root } = setup(1);
  const { upload } = await store.start("one", "a.txt", 1);
  const done = await store.append("one", upload, 0, Buffer.from("a"));
  await expect(store.cancel("two", upload)).rejects.toThrow("file_gone");
  await store.cancel("one", upload);
  expect(readdirSync(root)).toEqual([]);
  await expect(store.resolve("one", done.id ?? "")).rejects.toThrow("file_gone");
  await store.start("one", "b.txt", 1);
});
test("a cache removed mid-upload answers gone", async () => {
  const { store, root } = setup();
  const { upload } = await store.start("one", "a.txt", 2);
  rmSync(root, { recursive: true });
  await expect(store.append("one", upload, 0, Buffer.from("ab"))).rejects.toThrow("file_gone");
  await expect(store.cancel("one", upload)).rejects.toThrow("file_gone");
});
test("a linked folder above the cache keeps it usable", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "aos-files-")));
  roots.push(base);
  mkdirSync(join(base, "real"));
  symlinkSync(join(base, "real"), join(base, "link"));
  const store = new AttachmentStore(join(base, "link", "cache"));
  const { upload } = await store.start("one", "a.txt", 1);
  const done = await store.append("one", upload, 0, Buffer.from("a"));
  expect(await store.resolve("one", done.id ?? "")).toStartWith(join(base, "link", "cache"));
});
test("only portable basenames with safe endings", () => {
  for (const name of [
    "NUL.tar.gz",
    "COM1.txt",
    "...",
    "../x$()\n",
    "'a b'",
    "a.".repeat(80),
    "a\u202eb",
  ]) {
    const leaf = safeName(name);
    expect(leaf).toMatch(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,79}$/);
    expect(leaf).not.toMatch(/^(nul|com1)\.|\.$/i);
  }
  for (const name of [
    "script.exe",
    "big.PNG",
    "s.ps1",
    "a.hta",
    "b.WSF",
    "c.msc",
    "d.reg",
    "e.terminal",
  ])
    expect(safeName(name)).toEndWith(".bin");
  for (const name of ["notes.md", "data.csv", "report.pdf"]) expect(safeName(name)).toBe(name);
});
