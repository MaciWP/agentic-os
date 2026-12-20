import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rmdir,
  unlink,
  utimes,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { FILE_CHUNK, FILE_ID, MAX_FILE_BYTES } from "../../../shared/terminals.ts";
import { log } from "../../log.ts";

const IDLE = 15 * 60000;
const WEEK = 7 * 86400000;
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
export const attachmentRoot = (dataDir: string) =>
  join(homedir(), ".cache", "agentic-os", "attachments", hash(resolve(dataDir)));
export class FileProblem extends Error {
  constructor(
    readonly code: "file_gone" | "file_full" | "file_offset" | "file_invalid" | "file_storage",
  ) {
    super(code);
  }
}

export function safeName(input: string) {
  const name = input.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^\.+|\.+$/g, "");
  if (!name) return "file.bin";
  const dot = name.lastIndexOf(".");
  let stem = dot < 0 ? name : name.slice(0, dot);
  let ext = dot < 0 ? "" : name.slice(dot);
  if (/^((con|aux|nul|prn|com[1-9]|lpt[1-9]))(\.|$)/i.test(name)) stem = `_${stem}`;
  if (
    ext.length > 13 ||
    /^\.(png|jpe?g|gif|webp|bmp|heic|tiff?|avif|svg|ico)$/i.test(ext) ||
    // What runs, installs or changes settings when opened: Windows' PATHEXT and its handlers,
    // macOS bundles and scripts, desktop launchers.
    /^\.(exe|bat|cmd|com|ps1|psm1|psd1|msi|msp|mst|lnk|scr|pif|cpl|msc|hta|vbs|vbe|js|jse|wsf|wsh|ws|scf|url|reg|inf|appref-ms|library-ms|gadget|application|jar|sh|command|terminal|tool|app|workflow|action|pkg|mpkg|desktop)$/i.test(
      ext,
    )
  )
    ext = ".bin";
  return (stem.slice(0, 80 - ext.length) + ext).replace(/\.+$/, "") || "file.bin";
}

type Transfer = {
  owner: string;
  size: number;
  name: string;
  offset: number;
  last: number;
  at: number;
};
const code = (err: unknown) => (err as NodeJS.ErrnoException)?.code;
const missing = (err: unknown) => code(err) === "ENOENT";
// The errno code only: a filesystem error's message carries the path.
const warn = (what: string, err: unknown) =>
  log("attachments").warn(what, { code: code(err) ?? String(err) });
// What a filesystem failure means to the client: gone, full, or a storage failure worth a log.
const problem = (err: unknown): never => {
  if (err instanceof FileProblem) throw err;
  if (missing(err)) throw new FileProblem("file_gone");
  if (code(err) === "ENOSPC") throw new FileProblem("file_full");
  warn("attachment storage failed", err);
  throw new FileProblem("file_storage");
};
const ack = (upload: string, t: Transfer) => ({
  upload,
  offset: t.offset,
  id: t.offset === t.size ? `file:${upload}` : undefined,
});
const partial = ".upload";

// The only client input used as a path component is a validated server-issued UUID.
// Store the terminal namespace in the folder name so a restart needs no metadata database.
export class AttachmentStore {
  private readonly active = new Map<string, Transfer>();
  private pending = Promise.resolve();
  constructor(
    private readonly root: string,
    private readonly now = Date.now,
    private readonly limit = { count: 1024, bytes: 1 << 30 },
  ) {}
  // Network reads happen outside this queue. Only a short local critical section holds it.
  private serial<T>(work: () => Promise<T>) {
    const result = this.pending.then(work).catch(problem);
    this.pending = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  maintain() {
    const clean = () =>
      void this.sweep().catch((err) => warn("could not prune the attachment cache", err));
    clean();
    const timer = setInterval(clean, IDLE);
    return () => clearInterval(timer);
  }
  private folder(owner: string, upload: string) {
    if (!FILE_ID.test(`file:${upload}`)) throw new FileProblem("file_gone");
    return join(this.root, `${hash(owner)}-${upload}`);
  }
  // The folder itself is no link; a linked folder above the cache (a dotfiles manager's
  // ~/.cache) is fine.
  private async checkDir(dir: string) {
    const info = await lstat(dir);
    const real = join(await realpath(dirname(dir)), basename(dir));
    if (!info.isDirectory() || (await realpath(dir)) !== real)
      throw new FileProblem("file_storage");
  }
  private async leaf(dir: string) {
    await this.checkDir(dir);
    const names = await readdir(dir);
    const name = names[0];
    if (names.length !== 1 || !name || (name !== partial && safeName(name) !== name))
      throw new FileProblem("file_gone");
    const path = join(dir, name);
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_FILE_BYTES)
      throw new FileProblem("file_gone");
    return { path, name, info };
  }
  // What leaf() refused, or what it could not prune: a link, an emptied folder, a file an
  // agent wrote next to the attachment. Its files count until its newest entry is a week old
  // (an empty folder, IDLE); then only its files and links go, unlinked and never followed. A
  // folder inside keeps it.
  private async foreign(dir: string, now: number) {
    const top = await lstat(dir);
    const entries = top.isDirectory()
      ? await Promise.all(
          (await readdir(dir)).map(async (name) => ({
            path: join(dir, name),
            info: await lstat(join(dir, name)),
          })),
        )
      : [];
    const bytes = entries.reduce((sum, e) => sum + (e.info.isFile() ? e.info.size : 0), 0);
    const newest = Math.max(top.mtimeMs, ...entries.map((e) => e.info.mtimeMs));
    const age = top.isDirectory() && !entries.length ? IDLE : WEEK;
    if (now - newest < age || entries.some((e) => e.info.isDirectory())) return bytes;
    try {
      if (!top.isDirectory()) await unlink(dir);
      for (const e of entries) await unlink(e.path);
      if (top.isDirectory()) await rmdir(dir);
      return null;
    } catch (err) {
      if (missing(err)) return null;
      warn("could not prune an attachment", err);
      return bytes;
    }
  }
  private async scan() {
    let bytes = 0,
      count = 0;
    const now = this.now();
    for (const [id, t] of this.active) if (now - t.at >= IDLE) this.active.delete(id);
    let dirs: string[];
    try {
      await this.checkDir(this.root);
      dirs = await readdir(this.root);
    } catch (err) {
      if (missing(err)) return { bytes, count };
      throw err;
    }
    for (const name of dirs) {
      const id = name.slice(33);
      if (!/^[a-f0-9]{32}-/.test(name) || !FILE_ID.test(`file:${id}`)) continue;
      const dir = join(this.root, name);
      const t = this.active.get(id);
      if (t && t.offset < t.size) {
        bytes += t.size;
        count++;
        continue;
      }
      try {
        const file = await this.leaf(dir);
        if (now - file.info.mtimeMs >= (file.name === partial ? IDLE : WEEK)) {
          await unlink(file.path);
          await rmdir(dir);
          this.active.delete(id);
        } else {
          count++;
          bytes += file.info.size;
        }
      } catch {
        // One folder that cannot be read is counted and passed over, never the end of the scan.
        const left = await this.foreign(dir, now).catch((err) => {
          if (missing(err)) return null;
          warn("could not read an attachment", err);
          return 0;
        });
        if (left === null) this.active.delete(id);
        else {
          count++;
          bytes += left;
        }
      }
    }
    return { bytes, count };
  }
  sweep() {
    return this.serial(() => this.scan());
  }
  start(owner: string, label: string, size: number) {
    return this.serial(async () => {
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES)
        throw new FileProblem("file_invalid");
      const used = await this.scan();
      if (used.count >= this.limit.count || used.bytes + size > this.limit.bytes)
        throw new FileProblem("file_full");
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      await this.checkDir(this.root);
      if (process.platform !== "win32") await chmod(this.root, 0o700);
      const upload = randomUUID();
      const dir = this.folder(owner, upload);
      const t = { owner, name: safeName(label), size, offset: 0, last: -1, at: this.now() };
      await mkdir(dir, { mode: 0o700 });
      try {
        const file = await open(join(dir, partial), "wx", 0o600);
        await file.close();
        if (!size) await rename(join(dir, partial), join(dir, t.name));
      } catch (err) {
        await rmdir(dir).catch(() => {});
        throw err;
      }
      this.active.set(upload, t);
      return ack(upload, t);
    });
  }
  private transfer(owner: string, id: string) {
    const t = this.active.get(id);
    if (!t || owner !== t.owner || this.now() - t.at >= IDLE) throw new FileProblem("file_gone");
    return t;
  }
  append(owner: string, id: string, offset: number, data: Buffer) {
    return this.serial(async () => {
      const t = this.transfer(owner, id);
      const dir = this.folder(owner, id);
      const replay = offset === t.last && offset >= 0;
      if (
        (!replay && offset !== t.offset) ||
        !data.length ||
        data.length !== Math.min(FILE_CHUNK, t.size - offset)
      )
        throw new FileProblem("file_offset");
      const { path, name } = await this.leaf(dir);
      // Still `partial` once complete when its publishing rename failed: a replay retries it.
      if (name !== partial && (name !== t.name || t.offset !== t.size))
        throw new FileProblem("file_gone");
      const file = await open(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
      try {
        const info = await file.stat();
        if (!info.isFile() || info.nlink !== 1 || info.size !== t.offset)
          throw new FileProblem("file_gone");
        if (replay) {
          const prior = Buffer.alloc(data.length);
          const { bytesRead } = await file.read(prior, 0, prior.length, offset);
          if (bytesRead !== data.length || !prior.equals(data))
            throw new FileProblem("file_offset");
        } else {
          const { bytesWritten } = await file.write(data, 0, data.length, offset);
          if (bytesWritten !== data.length) throw new FileProblem("file_storage");
          t.last = offset;
          t.offset += data.length;
        }
      } finally {
        await file.close();
      }
      t.at = this.now();
      if (t.offset === t.size && name === partial) await rename(path, join(dir, t.name));
      return ack(id, t);
    });
  }
  cancel(owner: string, id: string) {
    return this.serial(async () => {
      // A finished copy goes too, while its upload is fresh: a selection given up frees its
      // place in the quota at once.
      const t = this.transfer(owner, id);
      const dir = this.folder(owner, id);
      const { path, name } = await this.leaf(dir);
      if (name !== (t.offset === t.size ? t.name : partial)) throw new FileProblem("file_gone");
      await unlink(path);
      this.active.delete(id);
      await rmdir(dir);
    });
  }
  resolve(owner: string, id: string) {
    return this.serial(async () => {
      if (!FILE_ID.test(id)) throw new FileProblem("file_gone");
      const file = await this.leaf(this.folder(owner, id.slice(5)));
      const now = this.now();
      if (file.name === partial || now - file.info.mtimeMs >= WEEK)
        throw new FileProblem("file_gone");
      const time = new Date(now);
      await utimes(file.path, time, time);
      return file.path;
    });
  }
}
