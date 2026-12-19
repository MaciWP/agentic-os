import { type DragEvent, useState } from "react";
import { z } from "zod";
import type { ImageItem } from "../../../server/features/images/store.ts";
import type { BringBody } from "../../../server/features/terminals/bodies.ts";
import { ISSUE_KEY } from "../../../shared/envs.ts";
import {
  FILE_CHUNK,
  FILE_ID,
  FileAck,
  IMAGE_ID,
  MAX_BRING_IMAGES,
  MAX_FILE_BYTES,
  MAX_PASTE_IMAGE_BYTES,
  PASTE_IMAGE_TYPES,
  type PasteImageType,
  sniffImage,
} from "../../../shared/terminals.ts";
import { PROMPT_REFUSAL_TEXT, promptRefusal } from "../../../shared/work-bar.ts";
import { ApiError, mutate, mutateBytes, unwrap } from "../../api.ts";
import { plural, t as tr } from "../../i18n.ts";
import { shortcut } from "../../keys.ts";
import { currentMachine, machineUrl } from "../../machine.ts";
import { storageKey } from "../../storage.ts";
import { createStore } from "../../store.ts";
import { errorText } from "../../ui.tsx";
import type { TerminalInfo } from "./queries.ts";
import { sendTo } from "./queries.ts";

// "Move to terminal": a ticket, a PR or images of the history typed into a running terminal,
// never followed by Enter. The server builds the text: a shell gets the key or the PR ref with
// its link, an agent the whole ticket or PR with its discussion and, only with a task, what to
// do with it; images become their paths. A ritual (its saved prompt's id) is the one sent with
// Enter, filled with the terminal's context.
export type BringItem =
  | { ticket: string; task?: "work" | "review" }
  | { pr: { repo: string; number: number }; task?: "review" }
  | { images: string[] }
  | { prompt: string };

// What a card brings to an agent: its content alone, or with the task a launch would give.
export type BringMode = "content" | "task";
// Kept in this browser; read again by every rail and palette that mounts.
export const bringMode = storageKey("aos.bring-mode", {
  schema: z.enum(["content", "task"]),
  fallback: "content",
  legacy: "bring-mode",
});

export function useBringMode() {
  const [mode, setMode] = useState(bringMode.get);
  const keep = (next: BringMode) => {
    setMode(next);
    bringMode.set(next);
  };
  return [mode, keep] as const;
}

// The item as the mode asks: the task is Work for my tickets, Review for the rest.
export function withMode(item: BringItem, mode: BringMode, mine = true): BringItem {
  if ("images" in item || "prompt" in item) return item;
  if ("ticket" in item)
    return mode === "task"
      ? { ticket: item.ticket, task: mine ? "work" : "review" }
      : { ticket: item.ticket };
  return mode === "task" ? { pr: item.pr, task: "review" } : { pr: item.pr };
}

// Dragged only under this type. A text/plain copy would let the drop land on xterm's own
// textarea and go straight to the PTY, past the server's checks.
export const BRING_MIME = "application/x-aos-bring";
// Set beside BRING_MIME by a dragged ritual: a drag shows only its types until the drop, and
// a tile needs to know before then whether its agent can take a prompt now.
export const PROMPT_MIME = "application/x-aos-bring-prompt";

export const bringLabel = (item: BringItem) =>
  "prompt" in item
    ? `“${item.prompt.replace(/^prompts:/, "").replace(/\.md$/, "")}”`
    : "ticket" in item
      ? item.ticket
      : "images" in item
        ? item.images.length === 1
          ? "1 image"
          : `${item.images.length} images`
        : `${item.pr.repo}#${item.pr.number}`;

export const encodeBring = (item: BringItem) => JSON.stringify(item);

// What a drop carries, or null for anything this app did not put there.
export function decodeBring(raw: string): BringItem | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  // One item key, and a task only beside a ticket or a PR.
  const tasked = "task" in o;
  if (Object.keys(v).length !== (tasked ? 2 : 1)) return null;
  if (typeof o.ticket === "string") {
    if (!ISSUE_KEY.test(o.ticket)) return null;
    if (!tasked) return { ticket: o.ticket };
    return o.task === "work" || o.task === "review" ? { ticket: o.ticket, task: o.task } : null;
  }
  if (typeof o.prompt === "string")
    return tasked || !o.prompt || o.prompt.length > 1024 ? null : { prompt: o.prompt };
  if (Array.isArray(o.images)) {
    if (tasked) return null;
    const ids = o.images;
    const ok =
      ids.length > 0 &&
      ids.length <= MAX_BRING_IMAGES &&
      ids.every((x) => typeof x === "string" && IMAGE_ID.test(x));
    return ok ? { images: ids as string[] } : null;
  }
  const pr = o.pr as Record<string, unknown> | null | undefined;
  if (
    pr &&
    typeof pr === "object" &&
    typeof pr.repo === "string" &&
    pr.repo.length > 0 &&
    Number.isInteger(pr.number) &&
    (pr.number as number) > 0 &&
    (!tasked || o.task === "review")
  ) {
    const ref = { repo: pr.repo, number: pr.number as number };
    return tasked ? { pr: ref, task: "review" } : { pr: ref };
  }
  return null;
}

// Why a terminal cannot take it, or null when it can. The server refuses the same cases. A
// bar prompt also needs an agent waiting for its next message.
export function bringBlocked(t: TerminalInfo | undefined, prompt = false): string | null {
  if (!t) return tr("the terminal no longer exists");
  if (t.harness === "env") return tr("an environment command takes no text");
  if (t.state !== "running") return tr("the terminal is not running");
  const refusal = prompt ? promptRefusal(t) : null;
  return refusal && PROMPT_REFUSAL_TEXT[refusal];
}

// Anything the server's /bring takes: a card's item, files, notes or a prompt.
export const bringTo = (id: string, body: z.input<typeof BringBody>) =>
  mutate<{ sent: boolean }>(`/api/terminals/${encodeURIComponent(id)}/bring`, "POST", body);

// The images a paste or a drop carries, in order, and how many other files came with them. A
// screenshot tool puts text beside its image; the image wins, and text alone is no image.
export function imagesIn(data: DataTransfer | null): { images: File[]; others: number } {
  const images: File[] = [];
  let others = 0;
  for (const item of data?.items ?? []) {
    if (item.kind !== "file") continue;
    const file = PASTE_IMAGE_TYPES.includes(item.type as PasteImageType) ? item.getAsFile() : null;
    if (file) images.push(file);
    else others += 1;
  }
  return { images, others };
}

// A drag that carries files from the system (Finder, the desktop), not one of the app's own.
export const carriesFiles = (data: DataTransfer) =>
  data.types.includes("Files") && !data.types.includes(BRING_MIME);

const base64 = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

// A pasted image goes into the history; the picker then offers it, marked. A capture this
// browser took goes with the captures.
export async function uploadImage(file: File, source?: "captured" | "note") {
  if (file.size > MAX_PASTE_IMAGE_BYTES) throw new Error("the image is over 10 MB");
  return mutate<{ item: ImageItem }>("/api/images", "POST", {
    ...(source && { source }),
    image: { mime: file.type, data: await base64(file) },
  });
}

// Several images into the history, one after another: the ids kept, in order, and why each
// of the others failed. One bad image does not stop the rest.
export async function uploadAll(files: File[]) {
  const kept: string[] = [];
  const failed: string[] = [];
  for (const file of files) {
    try {
      kept.push((await uploadImage(file)).item.id);
    } catch (err) {
      failed.push(bringErrorText(err));
    }
  }
  return { kept, failed };
}

// Only a pasted or captured image goes; the server refuses a folder's.
export const deleteImage = (id: string) =>
  mutate<{ removed: true }>(`/api/images/${encodeURIComponent(id)}`, "DELETE");

export type Pasted = {
  // Every image kept in the history, in order.
  kept: string[];
  // How many of them were typed: none when the terminal refused, at most the cap.
  typed: number;
  // Why each image that was not kept failed.
  failed: string[];
  // Why the terminal did not take them.
  refused: string | null;
  uncertain?: boolean;
};

// Snapshot while the paste/drop event still owns the file handles.
export function terminalFiles(data: DataTransfer): File[] {
  const items = Array.from(data.items ?? []).filter((item) => item.kind === "file");
  return items.length
    ? items.map((item) => {
        if (item.webkitGetAsEntry?.()?.isDirectory)
          throw new Error(tr("Folders cannot be attached."));
        const file = item.getAsFile();
        if (!file) throw new Error(tr("Could not read one of the pasted files."));
        return file;
      })
    : Array.from(data.files ?? []);
}

const TargetState = z.object({
  id: z.string(),
  startedAt: z.iso.datetime(),
  lastInputAt: z.iso.datetime().nullish(),
  state: z.string(),
});
type Destination = z.infer<typeof TargetState>;
export async function fileTarget(id: string) {
  const response = await unwrap(await fetch(machineUrl("/api/terminals"), { cache: "no-store" }));
  const t = z
    .object({ terminals: z.array(TargetState) })
    .parse(response)
    .terminals.find((t) => t.id === id);
  if (t?.state !== "running")
    throw new Error(tr("The terminal has changed. Check it before inserting paths."));
  return t;
}

export type Batch = { ids: string[]; target: Destination; files: File[] };
// A selection the limits refuse: picking it again gets the same answer.
class SelectionError extends Error {}
export function checkSelection(files: File[], taken = 0) {
  if (files.length + taken > MAX_BRING_IMAGES)
    throw new SelectionError(
      plural(MAX_BRING_IMAGES - taken, {
        one: "Space for 1 more file.",
        other: "Space for {n} more files.",
      }),
    );
  if (files.some((f) => f.size > MAX_FILE_BYTES))
    throw new SelectionError(tr("Each file must be 50\u00A0MiB or smaller."));
}

// The limits of a file selection, said the same wherever files are picked.
export const fileLimits = () =>
  tr(
    "Up to 5 files, 50\u00A0MiB each. Names keep only letters, digits, dots and dashes. Copies expire after 7 days.",
  );

// Whether trying the same upload again can go otherwise: not after a refusal of the files
// themselves, of a full cache or of a terminal that takes no file.
const FINAL = new Set(["file_large", "file_full", "file_invalid", "file_sandbox", "not_an_input"]);
export const retryable = (err: unknown) =>
  !(err instanceof SelectionError) &&
  !(err instanceof ApiError && (FINAL.has(err.code) || err.status === 400 || err.status === 413));

export const fileLabel = (file: File) =>
  file.name.replace(/[\p{Cc}\p{Bidi_Control}]/gu, "-").slice(0, 255) || "file.bin";

async function uploadFile(
  t: Destination,
  file: File,
  signal: AbortSignal,
  progress: (bytes: number) => void,
) {
  const path = `/api/terminals/${encodeURIComponent(t.id)}/files`;
  const post = async (body: unknown) => FileAck.parse(await mutate(path, "POST", body));
  let ack = await post({
    op: "start",
    name: fileLabel(file),
    startedAt: t.startedAt,
    size: file.size,
  });
  const upload = ack.upload;
  try {
    if (ack.offset !== 0) throw new Error(tr("Invalid upload response."));
    while (ack.offset < file.size) {
      signal.throwIfAborted();
      const offset: number = ack.offset;
      const slice = file.slice(offset, offset + FILE_CHUNK);
      const piece = `${path}?${new URLSearchParams({ upload, offset: String(offset) })}`;
      const append = async () => FileAck.parse(await mutateBytes(piece, slice));
      try {
        ack = await append();
      } catch (err) {
        if (signal.aborted || (err instanceof ApiError && err.status < 500)) throw err;
        // Only an append can be replayed safely. The store compares the last range.
        ack = await append();
      }
      if (ack.upload !== upload || ack.offset !== offset + slice.size)
        throw new Error(tr("Invalid upload response."));
      // A piece in flight when Cancel was pressed still answers: it shows no progress.
      signal.throwIfAborted();
      progress(ack.offset);
    }
    if (ack.id !== `file:${upload}`) throw new Error(tr("Invalid upload response."));
    return ack.id;
  } catch (err) {
    if (!ack.id) void mutate(path, "POST", { op: "cancel", upload }).catch(() => {});
    throw err;
  }
}

// Each file's finished copy, per destination terminal: a Retry after a later file failed
// uploads only what is missing, so the machine's quota is not spent twice on one file.
const finished = new WeakMap<File, { terminal: string; ref: string }>();

export async function uploadSelection(
  id: string,
  files: File[],
  signal: AbortSignal,
  report: (message: string) => void,
): Promise<Batch> {
  checkSelection(files);
  const target = await fileTarget(id);
  const total = files.reduce((sum, f) => sum + f.size, 0);
  let done = 0;
  // Each file's kind first: the files go up before the images, so a terminal that takes no
  // file refuses before any image is kept in the history.
  const kinds = await Promise.all(
    files.map(async (file) => {
      const known = finished.get(file);
      if (known?.terminal === target.id) return { file, known: known.ref, mime: null };
      const mime =
        file.size <= MAX_PASTE_IMAGE_BYTES
          ? sniffImage(new Uint8Array(await file.slice(0, 12).arrayBuffer()))
          : null;
      return { file, known: undefined, mime };
    }),
  );
  const refs = new Map<File, string>();
  for (const { file, known, mime } of [
    ...kinds.filter((k) => !k.mime),
    ...kinds.filter((k) => k.mime),
  ]) {
    signal.throwIfAborted();
    const show = (bytes: number) =>
      report(
        tr("Uploading {name} to {machine} · {percent}%", {
          name: fileLabel(file),
          machine: currentMachine || tr("this computer"),
          percent: Math.floor((100 * (done + bytes)) / Math.max(total, 1)),
        }),
      );
    show(0);
    const ref =
      known ??
      (mime
        ? (
            await uploadImage(
              file.type === mime ? file : new File([file], file.name, { type: mime }),
            )
          ).item.id
        : await uploadFile(target, file, signal, show));
    finished.set(file, { terminal: target.id, ref });
    refs.set(file, ref);
    done += file.size;
  }
  signal.throwIfAborted();
  const ids: string[] = [];
  const kept: File[] = [];
  for (const file of files) {
    const ref = refs.get(file);
    if (ref && !ids.includes(ref)) {
      ids.push(ref);
      kept.push(file);
    }
  }
  return { ids, target, files: kept };
}

// A selection given up: its finished file copies leave the machine's cache now, not in a
// week, and a later pick of the same files uploads them again.
export function discardSelection(files: File[]) {
  for (const file of files) {
    const known = finished.get(file);
    finished.delete(file);
    if (!known || !FILE_ID.test(known.ref)) continue;
    const path = `/api/terminals/${encodeURIComponent(known.terminal)}/files`;
    void mutate(path, "POST", { op: "cancel", upload: known.ref.slice(5) }).catch(() => {});
  }
}

const uncertain = () => tr("Check the terminal before sending again.");
const unknownWrite = (err: unknown) =>
  !(err instanceof ApiError) ||
  err.status >= 500 ||
  err.code === "partial_send" ||
  err.code === "http_error";
async function confirmed(request: Promise<unknown>) {
  try {
    if (!z.object({ sent: z.literal(true) }).safeParse(await request).success) throw new Error();
  } catch (err) {
    if (unknownWrite(err)) throw new Error(uncertain());
    throw err;
  }
}
export async function insertFiles(t: Destination, attachments: string[]) {
  await confirmed(
    bringTo(t.id, {
      attachments,
      startedAt: t.startedAt,
      lastInputAt: t.lastInputAt ?? null,
    }),
  );
}

// Images already in the history typed into a terminal: the paths of the first MAX_BRING_IMAGES
// on one line, never followed by Enter.
export async function typeKept(id: string, kept: string[], failed: string[] = []): Promise<Pasted> {
  const typed = kept.slice(0, MAX_BRING_IMAGES);
  if (typed.length === 0) return { kept, typed: 0, failed, refused: null };
  try {
    await confirmed(bringTo(id, { images: typed }));
    return { kept, typed: typed.length, failed, refused: null };
  } catch (err) {
    return { kept, typed: 0, failed, refused: bringErrorText(err), uncertain: unknownWrite(err) };
  }
}

// Terminals whose prompt holds paths a Send typed before its words failed: what is typed next
// goes after a space, or it glues onto the last path. Kept outside the boxes, which remount on a
// Deck switch, and shared by them (the reader of a member and the room's /dm).
const typedPaths = createStore<ReadonlyMap<string, string | undefined>>(new Map());
// Paths inserted while the tile reads: the composer's next words go after a space.
export const pathsTyped = (id: string, start: string) => markTyped(id, start, true);
function markTyped(id: string, start: string | undefined, typed: boolean) {
  const next = new Map(typedPaths.get());
  if (typed) next.set(id, start);
  else next.delete(id);
  typedPaths.set(next);
}

export async function sendWithImages(
  id: string,
  images: string[],
  text: string,
  onTyped: () => void,
): Promise<string | null> {
  const mixed = images.some((ref) => FILE_ID.test(ref));
  const previous = typedPaths.get().get(id);
  // Any paths, or words after paths, go only to the process the box was written for.
  const target = images.length || previous ? await fileTarget(id) : undefined;
  if (previous && target?.startedAt !== previous) {
    markTyped(id, undefined, false);
    return tr("The terminal has changed. Check it before inserting paths.");
  }
  const send = (body: { text?: string; enter?: boolean }) =>
    confirmed(
      sendTo(id, {
        ...body,
        expectedStartedAt: target?.startedAt,
      }),
    );
  if (images.length) {
    const space = typedPaths.get().has(id);
    if (space) await send({ text: " " });
    if (mixed && target) {
      const fresh = space ? await fileTarget(id) : target;
      if (fresh.startedAt !== target.startedAt)
        return tr("The terminal has changed. Check it before inserting paths.");
      // Marked first: a lost reply may still have typed them, and a resend needs the space. A
      // clean refusal typed nothing.
      markTyped(id, fresh.startedAt, true);
      try {
        await insertFiles(fresh, images);
      } catch (err) {
        if (!space && !unknownWrite(err)) markTyped(id, undefined, false);
        throw err;
      }
    } else {
      const result = await typeKept(id, images);
      if (result.refused || result.typed < images.length)
        return pasteProblem(result) ?? tr("Could not attach the images.");
    }
    markTyped(id, target?.startedAt, true);
    onTyped();
  }
  const words = typedPaths.get().has(id) && text ? ` ${text}` : text;
  await send(words ? { text: words, enter: true } : { enter: true });
  markTyped(id, undefined, false);
  return null;
}

// What went wrong with a paste, in words, or null when every image was typed.
export function pasteProblem({
  kept,
  typed,
  failed,
  refused,
  uncertain: unknown,
}: Pasted): string | null {
  if (unknown) return uncertain();
  const parts: string[] = [];
  if (refused)
    parts.push(
      kept.length === 1
        ? tr("Could not paste the image: {why}. It is in the history ({keys}).", {
            why: refused,
            keys: shortcut("V", { shift: true }),
          })
        : tr("Could not paste any of the {n} images: {why}. They are in the history ({keys}).", {
            n: kept.length,
            why: refused,
            keys: shortcut("V", { shift: true }),
          }),
    );
  else if (typed < kept.length)
    parts.push(
      tr("Pasted {typed} of {n} images: at most {max} at a time; the rest are in the history.", {
        typed,
        n: kept.length,
        max: MAX_BRING_IMAGES,
      }),
    );
  if (failed.length === 1)
    parts.push(tr("Could not save an image: {why}.", { why: failed[0] ?? "" }));
  else if (failed.length > 1)
    parts.push(tr("Could not save {n} images: {why}.", { n: failed.length, why: failed[0] ?? "" }));
  return parts.length ? parts.join(" ") : null;
}

// "Capture" on the Mac: its own selection, kept as a capture. A Windows server leaves the cut
// on the clipboard.
export const captureImage = () =>
  mutate<{ item: ImageItem } | { cancelled: true } | { clipboard: true }>(
    "/api/images/capture",
    "POST",
    {},
  );

// The browser can show its screen picker here (a desktop browser; Android has none).
export const canCaptureHere = () =>
  typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";

const frameOf = (video: HTMLVideoElement) =>
  new Promise<void>((resolve) =>
    "requestVideoFrameCallback" in video
      ? video.requestVideoFrameCallback(() => resolve())
      : resolve(),
  );
const encoded = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

// "Capture" on a remote device: one frame of the screen or window the user picks on that
// device, kept as a capture. The Mac's capture would shoot the Mac's screen.
export async function captureClientScreen(): Promise<{ item: ImageItem } | { cancelled: true }> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotAllowedError") return { cancelled: true };
    throw err;
  }
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    await frameOf(video);
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    // A busy 4K screen can pass the upload limit as PNG; JPEG keeps it readable and small.
    let blob = await encoded(canvas, "image/png");
    if (blob && blob.size > MAX_PASTE_IMAGE_BYTES) blob = await encoded(canvas, "image/jpeg", 0.9);
    if (!blob) throw new Error("the browser could not encode the capture");
    return await uploadImage(new File([blob], "capture", { type: blob.type }), "captured");
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}

// The way a capture starts here: the Mac's selection on the Mac itself, the browser's screen
// picker on any other device.
export const captureHere = (desktop: boolean | undefined) =>
  desktop ? captureImage() : captureClientScreen();

// "Grant permission": macOS's request for Screen Recording, or System Settings after a no.
export const grantCapture = () => mutate<{ granted: boolean }>("/api/images/capture/grant", "POST");

// Where a ⌃⌘4 capture goes: the hub's terminal focused last, with the name the notice shows.
// A worker's terminal is none, since a path on the Mac means nothing on the PC; so this always
// goes to the hub. Sent on every focus, so a restarted hub learns it again on the next one; a
// failed send changes nothing but where a capture lands.
export function reportTarget(id: string, label: string) {
  const target = currentMachine ? { terminal: null } : { terminal: id, label: label.slice(0, 80) };
  void fetch(machineUrl("/api/images/target", ""), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(target),
  }).catch(() => {});
}

const BRING_ERROR: Record<string, string> = {
  file_large: tr("Each file must be 50\u00A0MiB or smaller."),
  file_full: tr("The file cache is full. Try again after older copies expire."),
  file_gone: tr("This file has expired. Attach it again."),
  file_prompt: tr("Answer the terminal prompt before inserting paths."),
  file_stale: tr("The terminal has changed. Check it before inserting paths."),
  file_changed: tr("The terminal has changed. Check it before inserting paths."),
  file_sandbox: tr("This isolated terminal only accepts images."),
  file_invalid: tr("Invalid upload response."),
  file_storage: tr("Could not save this file."),
  file_offset: tr("The upload was interrupted. Attach the file again."),
  capture_busy: tr("a capture is already open"),
  capture_failed: tr("the system could not capture the screen"),
  capture_denied: tr("AgenticCapture lacks the Screen Recording permission"),
  capture_unavailable: tr(
    'AgenticCapture.app is missing; build it with "bun run mac:build AgenticCapture"',
  ),
  bad_image: tr("not a valid PNG, JPEG, GIF or WebP image"),
  unknown_image: tr("that image is not in the history"),
  image_gone: tr("the image is no longer in its folder"),
  not_pasted: tr("only pasted or captured images are deleted; the folder's images are yours"),
  too_large: tr("the image is over 10 MB"),
  no_paste: tr("the terminal does not accept pasted text yet (it may be starting)"),
  not_an_input: tr("an environment command takes no text"),
  not_running: tr("the terminal is not running"),
  waking: tr("the agent was hibernated and is waking: send again in a moment"),
  not_found: tr("the terminal no longer exists"),
  jira_not_configured: tr("Jira is not configured"),
  ...PROMPT_REFUSAL_TEXT,
};

export function bringErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    const known = BRING_ERROR[err.code];
    if (err.code === "missing") return `${known} ${err.detail}`;
    if (known) return known;
    if (err.code === "launch_rejected" && err.detail) return err.detail;
  }
  return errorText(err);
}

// A tile of the Deck as a target: its number on screen, its name, and why it cannot take
// text, if it cannot.
export type Target = { id: string; n: number; name: string; blocked: string | null };

// Only the card pressed travels, and its image is that card. Chrome drags a text selection
// left across cards instead of the card (its image shows every card in it, with a text/plain
// copy), so the card drops any selection when pressed and replaces whatever data was set.
export const startBring = (item: BringItem) => (e: DragEvent<HTMLElement>) => {
  e.dataTransfer.clearData();
  e.dataTransfer.setData(BRING_MIME, encodeBring(item));
  if ("prompt" in item) e.dataTransfer.setData(PROMPT_MIME, "1");
  e.dataTransfer.effectAllowed = "copy";
  const r = e.currentTarget.getBoundingClientRect();
  e.dataTransfer.setDragImage(e.currentTarget, e.clientX - r.left, e.clientY - r.top);
};
