import { cn } from "cn";
import { useRef, useState } from "react";
import { z } from "zod";
import {
  FILE_ID,
  IMAGE_ID,
  MAX_BRING_IMAGES,
  PASTE_IMAGE_TYPES,
} from "../../../shared/terminals.ts";
import { byteSize } from "../../format.ts";
import { plural, t } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { machineUrl } from "../../machine.ts";
import { storageFamily } from "../../storage.ts";
import { createStore, useStore } from "../../store.ts";
import { Modal } from "../../ui.tsx";
import {
  bringErrorText,
  checkSelection,
  discardSelection,
  fileLabel,
  fileLimits,
  imagesIn,
  retryable,
  terminalFiles,
  uploadImage,
  uploadSelection,
} from "./bring.ts";

// Images waiting in a box until its message goes: the reader's box (keyed by its terminal) and
// a crew room's box (`room:<crew>`). They are ids of the image history, kept across reloads like
// the box's text; the bytes stay where the history keeps them. Anyone may add to a box: its own
// paste and drop, its button, the terminal's history (Attach) and the tile's drop.

const saved = storageFamily("aos.attach:", {
  schema: z
    .array(
      z
        .string()
        .max(400)
        .refine((id) => FILE_ID.test(id) || IMAGE_ID.test(id)),
    )
    .max(MAX_BRING_IMAGES),
  fallback: [],
  codec: "json",
});
const metadata = storageFamily("aos.attach-meta:", {
  schema: z.object({
    pending: z.boolean(),
    labels: z.record(
      z.string().regex(FILE_ID),
      z.object({ name: z.string().max(255), size: z.number() }),
    ),
  }),
  codec: "json",
  fallback: { pending: false, labels: {} },
});
// `busy`: an upload's progress, which a screen reader hears once, not at every piece.
type Selection = { message: string; cancel: () => void; retry?: () => void; busy?: boolean };
const selections = createStore<Readonly<Record<string, Selection>>>({});
const changed = createStore(0);
// Per box: why the last images were not attached, and how many are still uploading.
const notices = createStore<Readonly<Record<string, string>>>({});
const saving = createStore<Readonly<Record<string, number>>>({});
// Per box: what a screen reader hears once a selection's files are in the box.
const attached = createStore<Readonly<Record<string, string>>>({});

const put = <T,>(all: Readonly<Record<string, T>>, key: string, value: T | undefined) => {
  const { [key]: _, ...rest } = all;
  return value === undefined ? rest : { ...rest, [key]: value };
};
const setNotice = (key: string, text: string | null) =>
  notices.update((all) => put(all, key, text ?? undefined));
const addSaving = (key: string, n: number) =>
  saving.update((all) => {
    const left = (all[key] ?? 0) + n;
    return put(all, key, left > 0 ? left : undefined);
  });

export const attachedTo = (key: string) => saved.get(key);

function store(key: string, ids: string[]) {
  const meta = metadata.get(key);
  for (const id of Object.keys(meta.labels)) if (!ids.includes(id)) delete meta.labels[id];
  if (meta.pending || Object.keys(meta.labels).length) metadata.set(key, meta);
  else metadata.remove(key);
  const kept = ids.length ? saved.set(key, ids) : saved.remove(key);
  changed.update((n) => n + 1);
  if (!kept) setNotice(key, t("The browser cannot keep the images."));
}

// One wording for every image a box does not take: wrong type, too big, too many, gone.
export function attachProblem({
  failed = [],
  others = 0,
  over = 0,
}: {
  failed?: string[];
  others?: number;
  over?: number;
}): string | null {
  const parts: string[] = [];
  if (others) parts.push(t("Only PNG, JPEG, GIF or WebP images can be attached."));
  if (failed.length)
    parts.push(
      plural(
        failed.length,
        {
          one: "Could not attach an image: {error}.",
          other: "Could not attach {n} images: {error}.",
        },
        { error: failed[0] ?? "" },
      ),
    );
  if (over)
    parts.push(
      plural(
        over,
        {
          one: "At most {max} images go with one message; one was left out.",
          other: "At most {max} images go with one message; {n} were left out.",
        },
        { max: MAX_BRING_IMAGES },
      ),
    );
  return parts.length ? parts.join(" ") : null;
}

// Files still uploading into the box hold their places: nothing else joins it meanwhile.
function uploading(key: string) {
  if (!selections.get()[key] && !metadata.get(key).pending) return false;
  setNotice(key, t("Finish or remove the current upload first."));
  return true;
}

// History ids into the box, after what it holds, each once, up to the cap.
export function attachIds(
  key: string,
  ids: string[],
  problem: Parameters<typeof attachProblem>[0] = {},
) {
  if (uploading(key)) return;
  const now = attachedTo(key);
  const all = [...now, ...ids.filter((id, i) => !now.includes(id) && ids.indexOf(id) === i)];
  store(key, all.slice(0, MAX_BRING_IMAGES));
  setNotice(key, attachProblem({ ...problem, over: Math.max(0, all.length - MAX_BRING_IMAGES) }));
}

// A room's images live with its posts (server/app.ts keeps them while a post shows them), so
// they are kept as note images; an image picked from the history is copied there.
export type AttachSource = "note" | undefined;

async function keepAs(id: string, source: AttachSource) {
  if (source !== "note" || id.startsWith("note:")) return id;
  const res = await fetch(machineUrl(`/api/images/${encodeURIComponent(id)}`));
  if (!res.ok)
    throw new Error(res.status === 410 ? t("it is gone from the history") : `HTTP ${res.status}`);
  const blob = await res.blob();
  return (await uploadImage(new File([blob], "image", { type: blob.type }), "note")).item.id;
}

async function adding(key: string, count: number, run: () => Promise<void>) {
  addSaving(key, count);
  try {
    await run();
  } finally {
    addSaving(key, -count);
  }
}

// Files pasted, dropped or chosen: each one kept in the history (one bad file does not stop
// the rest), then attached.
export function attachFiles(key: string, files: File[], others = 0, source?: AttachSource) {
  if (uploading(key)) return;
  if (!files.length) return void setNotice(key, attachProblem({ others }));
  return adding(key, files.length, async () => {
    const ids: string[] = [];
    const failed: string[] = [];
    for (const file of files) {
      try {
        ids.push((await uploadImage(file, source)).item.id);
      } catch (err) {
        failed.push(bringErrorText(err));
      }
    }
    attachIds(key, ids, { failed, others });
  });
}

// A mixed selection commits to the draft as one batch. Only completed IDs survive reload.
function finishSelection(key: string) {
  const meta = metadata.get(key);
  if (Object.keys(meta.labels).length) metadata.set(key, { ...meta, pending: false });
  else metadata.remove(key);
  selections.update((all) => put(all, key, undefined));
  changed.update((n) => n + 1);
}

export async function attachTerminalFiles(key: string, files: File[]) {
  if (!files.length) return;
  if (uploading(key)) return;
  // A selection over the limits holds no place in the box: it is said and nothing starts.
  try {
    checkSelection(files, attachedTo(key).length);
  } catch (err) {
    setNotice(key, bringErrorText(err));
    return;
  }
  const controller = new AbortController();
  const cancel = () => {
    controller.abort();
    discardSelection(files);
    finishSelection(key);
  };
  const show = (message: string, retry?: () => void, busy = false) =>
    selections.update((all) => put(all, key, { message, cancel, retry, busy }));
  setNotice(key, null);
  attached.update((all) => put(all, key, undefined));
  metadata.set(key, { ...metadata.get(key), pending: true });
  show(t("Preparing files…"), undefined, true);
  try {
    const batch = await uploadSelection(key, files, controller.signal, (message) =>
      show(message, undefined, true),
    );
    if (controller.signal.aborted) return;
    const meta = metadata.get(key);
    checkSelection(batch.files, attachedTo(key).length);
    batch.ids.forEach((id, i) => {
      const file = batch.files[i];
      if (file && FILE_ID.test(id)) meta.labels[id] = { name: fileLabel(file), size: file.size };
    });
    metadata.set(key, meta);
    finishSelection(key);
    attachIds(key, batch.ids);
    attached.update((all) =>
      put(
        all,
        key,
        plural(batch.ids.length, { one: "1 file attached", other: "{n} files attached" }),
      ),
    );
  } catch (err) {
    if (!controller.signal.aborted)
      show(
        bringErrorText(err),
        retryable(err)
          ? () => {
              finishSelection(key);
              void attachTerminalFiles(key, files);
            }
          : undefined,
      );
  }
}

function takeTransfer(key: string, data: DataTransfer) {
  try {
    void attachTerminalFiles(key, terminalFiles(data));
  } catch (err) {
    setNotice(key, bringErrorText(err));
  }
}

// Images picked in the history.
export function attachPicked(key: string, ids: string[], source?: AttachSource) {
  if (uploading(key)) return;
  if (source !== "note") return attachIds(key, ids);
  return adding(key, ids.length, async () => {
    const kept: string[] = [];
    const failed: string[] = [];
    for (const id of ids) {
      try {
        kept.push(await keepAs(id, source));
      } catch (err) {
        failed.push(bringErrorText(err));
      }
    }
    attachIds(key, kept, { failed });
  });
}

export const detach = (key: string, id: string) =>
  store(
    key,
    attachedTo(key).filter((other) => other !== id),
  );
export const clearAttached = (key: string) => store(key, []);

export function useAttached(key: string) {
  useStore(changed);
  const notice = useStore(notices)[key] ?? null;
  const uploading = useStore(saving)[key] ?? 0;
  const selection = useStore(selections)[key];
  const done = useStore(attached)[key] ?? "";
  const meta = metadata.get(key);
  return {
    ids: attachedTo(key),
    notice,
    uploading,
    selection,
    meta,
    blocked: !!selection || meta.pending,
    done,
  };
}

// A paste with images attaches them; text pastes as usual.
export function attachPaste(key: string, source?: AttachSource) {
  return (e: React.ClipboardEvent) => {
    if (!source) {
      if (
        e.clipboardData.files.length ||
        Array.from(e.clipboardData.items).some((item) => item.kind === "file")
      ) {
        e.preventDefault();
        e.stopPropagation();
        takeTransfer(key, e.clipboardData);
      }
      return;
    }
    const { images, others } = imagesIn(e.clipboardData);
    if (!images.length) return;
    e.preventDefault();
    void attachFiles(key, images, others, source);
  };
}

// Image files dropped from the system on the box: attached, and not passed on to the tile,
// which would type them into the terminal.
export function attachDrop(key: string, source?: AttachSource) {
  const files = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");
  return {
    onDragOver: (e: React.DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
    },
    onDrop: (e: React.DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!source) return takeTransfer(key, e.dataTransfer);
      const { images, others } = imagesIn(e.dataTransfer);
      void attachFiles(key, images, others, source);
    },
  };
}

const src = (id: string) => machineUrl(`/api/images/${encodeURIComponent(id)}`);

// A thumbnail that fails to draw leaves the box only when the history says its image is gone
// (404, 410); a blip or a restarting server keeps it, and Send says what went wrong.
export async function dropIfGone(key: string, id: string) {
  const res = await fetch(src(id), { cache: "no-store" }).catch(() => null);
  void res?.body?.cancel();
  if (res?.status !== 404 && res?.status !== 410) return;
  detach(key, id);
  setNotice(key, attachProblem({ failed: [t("it is gone from the history")] }));
}

// The images waiting in a box, above its text: ✕ takes one off, a click shows it large. One
// whose file is gone leaves the strip with a line saying so (dropIfGone), so it is never sent.
export function AttachStrip({
  attachKey,
  dense = false,
  className,
}: {
  attachKey: string;
  dense?: boolean;
  className?: string;
}) {
  const { ids, notice, uploading, selection, meta, blocked, done } = useAttached(attachKey);
  // Images are counted among themselves: "image 2" is the second image, whatever files sit
  // between them.
  const images = ids.filter((id) => !FILE_ID.test(id));
  // One live region, mounted while the strip shows: the phase of an upload, then its end.
  const heard = blocked
    ? selection?.busy
      ? t("Uploading files…")
      : (selection?.message ?? t("Upload interrupted. Choose the files again."))
    : done;
  const [open, setOpen] = useState<string | null>(null);
  if (!ids.length && !uploading && !notice && !blocked) return null;
  const size = dense ? "size-12" : "size-14";
  const px = dense ? 48 : 56;
  const large = open && ids.includes(open) ? open : null;
  return (
    <div className={cn("space-y-1", className)}>
      {(ids.length > 0 || uploading > 0) && (
        <ul
          aria-label={
            ids.some((id) => FILE_ID.test(id)) ? t("Attached files") : t("Attached images")
          }
          className="flex gap-1.5 overflow-x-auto px-1.5 py-1.5"
        >
          {ids.map((id) =>
            FILE_ID.test(id) ? (
              <FileChip
                key={id}
                label={meta.labels[id]}
                id={id}
                remove={() => detach(attachKey, id)}
              />
            ) : (
              <li key={id} className="relative shrink-0">
                <button
                  type="button"
                  aria-label={t("View attached image {n} larger", { n: images.indexOf(id) + 1 })}
                  onClick={() => setOpen(id)}
                  className="block cursor-zoom-in rounded-md hover:brightness-110 focus-visible:outline-2 focus-visible:outline-term-accent"
                >
                  <img
                    src={src(id)}
                    alt=""
                    width={px}
                    height={px}
                    draggable={false}
                    onError={() => void dropIfGone(attachKey, id)}
                    className={`${size} rounded-md border border-white/15 bg-term-bar object-cover`}
                  />
                </button>
                <button
                  type="button"
                  aria-label={t("Remove attached image {n}", { n: images.indexOf(id) + 1 })}
                  title={t("Remove")}
                  onClick={() => detach(attachKey, id)}
                  className="-top-1.5 -right-1.5 absolute grid size-5 place-items-center rounded-full border border-white/20 bg-term-header text-term-ink/80 shadow-[var(--shadow-1)] hover:text-term-ink focus-visible:outline-2 focus-visible:outline-term-accent pointer-coarse:size-7"
                >
                  <Icon name="close" size={10} />
                </button>
              </li>
            ),
          )}
          {/* Only the places left: an upload past the cap is named, not drawn. */}
          {Array.from({ length: Math.min(uploading, MAX_BRING_IMAGES - ids.length) }, (_, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: placeholders of equal standing
              key={i}
              className={`${size} rounded-md bg-white/5 motion-safe:animate-pulse`}
            >
              <span className="sr-only">{t("Attaching an image…")}</span>
            </li>
          ))}
        </ul>
      )}
      <span role="status" className="sr-only">
        {heard}
      </span>
      {blocked && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-ink-2">
          <span className="min-w-0 flex-1 break-words">
            {selection?.message ?? t("Upload interrupted. Choose the files again.")}
          </span>
          {/* The button keeps its place while its words change, so a press keeps the focus. */}
          <button
            type="button"
            className="btn-ghost"
            onClick={selection?.retry ?? selection?.cancel ?? (() => finishSelection(attachKey))}
          >
            {selection?.retry
              ? t("Retry upload")
              : selection?.busy
                ? t("Cancel upload")
                : t("Discard files")}
          </button>
          {selection?.retry && (
            <button type="button" className="btn-ghost" onClick={selection.cancel}>
              {t("Discard files")}
            </button>
          )}
        </div>
      )}
      {notice && (
        <p className="flex items-start gap-1.5 text-xs text-term-ink/80">
          <span role="status" className="min-w-0 flex-1">
            {notice}
          </span>
          <button
            type="button"
            className="shrink-0 text-ink-2 underline hover:text-term-ink"
            onClick={() => setNotice(attachKey, null)}
          >
            {t("Dismiss")}
          </button>
        </p>
      )}
      {large && (
        <Modal title={t("Attached image")} onClose={() => setOpen(null)}>
          <div className="grid place-items-center bg-bg p-2">
            <img
              src={src(large)}
              alt={t("Attached")}
              className="max-h-[70vh] max-w-full object-contain"
            />
          </div>
        </Modal>
      )}
    </div>
  );
}

function FileChip({
  label,
  id,
  remove,
}: {
  label?: { name: string; size: number };
  id: string;
  remove: () => void;
}) {
  const name = label?.name ?? id.slice(5, 13);
  const ext = name.match(/\.[a-z0-9]{1,12}$/i)?.[0] ?? "";
  return (
    <li
      className="flex h-12 w-48 max-w-full shrink-0 items-center gap-2 rounded-lg border border-white/10 bg-term-bar pl-2 text-xs text-term-ink"
      title={name}
    >
      <Icon name="logs" size={14} />
      <div className="min-w-0 flex-1">
        <bdi className="flex">
          <span className="truncate">{ext ? name.slice(0, -ext.length) : name}</span>
          <span className="shrink-0">{ext}</span>
        </bdi>
        {label && <span className="text-ink-2 tabular-nums">{byteSize(label.size)}</span>}
      </div>
      <button
        type="button"
        className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2"
        aria-label={t("Remove {filename}", { filename: name })}
        onClick={remove}
      >
        <Icon name="close" size={14} />
      </button>
    </li>
  );
}

// Choose files from the computer.
export function AttachButton({
  attachKey,
  source,
  disabled = false,
  className,
}: {
  attachKey: string;
  source?: AttachSource;
  disabled?: boolean;
  className: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={source ? t("Attach images") : t("Attach files")}
        title={
          !source
            ? fileLimits()
            : t("Attach images (or paste or drop them here; at most {max})", {
                max: MAX_BRING_IMAGES,
              })
        }
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Icon name="plus" size={16} />
      </button>
      <input
        ref={input}
        type="file"
        accept={source ? PASTE_IMAGE_TYPES.join(",") : undefined}
        multiple
        hidden
        tabIndex={-1}
        onChange={(e) => {
          const files = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = "";
          if (source) void attachFiles(attachKey, files, 0, source);
          else void attachTerminalFiles(attachKey, files);
        }}
      />
    </>
  );
}
