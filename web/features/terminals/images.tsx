import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MAX_BRING_IMAGES } from "../../../shared/terminals.ts";
import { useAccess } from "../../access.ts";
import { ApiError } from "../../api.ts";
import { plural, t } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { shortcut } from "../../keys.ts";
import { createStore, useStore } from "../../store.ts";
import { errorText } from "../../ui.tsx";
import {
  type Batch,
  bringErrorText,
  captureHere,
  discardSelection,
  fileTarget,
  imagesIn,
  insertFiles,
  type Pasted,
  pasteProblem,
  pathsTyped,
  retryable,
  typeKept,
  uploadAll,
  uploadSelection,
} from "./bring.ts";
import { ImageGrid } from "./image-grid.tsx";
import { TERM_ICON } from "./panel.tsx";

// The image history: the images pasted into the app, its captures and the screenshots folder.
// It never blocks the page: it closes only with Esc inside it or its own button, so the user can
// go on typing, and drag a thumbnail to any terminal. A terminal has its own, which also pastes
// into it; the app header has one for the rest of the app, which only drags.

// Owned by whoever shows it: it opens with `marks` marked first (images just kept), and says
// it is saving while an upload for it runs.
export type Picker = { open: boolean; marks: string[] | null; uploading: boolean };
export const CLOSED: Picker = { open: false, marks: null, uploading: false };

// Keeps images pasted outside a terminal: the history opens at once and marks them once they
// are saved. Why any was not kept reaches the caller, after the history stops waiting.
export async function keepPasted(
  images: File[],
  client: QueryClient,
  set: (next: (picker: Picker) => Picker) => void,
) {
  set(() => ({ open: true, marks: null, uploading: true }));
  const { kept, failed } = await uploadAll(images);
  void client.invalidateQueries({ queryKey: ["images"] });
  set((p) => (p.open ? { ...p, marks: kept, uploading: false } : p));
  return pasteProblem({ kept, typed: kept.length, failed, refused: null });
}

// What a paste, a drop or a capture on a terminal shows over its screen: what to do while the
// selection is open, the images on their way, then, for a moment, how many were typed and a
// way to the history with them marked.
export type Pasting =
  // `busy`: an upload's progress, which a screen reader hears once, not at every piece.
  | {
      message: string;
      cancel?: () => void;
      action?: () => void;
      insert?: boolean;
      busy?: boolean;
    }
  | { capturing: string }
  | { busy: number }
  | { done: number; marks: string[] }
  | null;
const DONE_MS = 4000;
const pendingPastes = createStore<Readonly<Record<string, Pasting>>>({});
function showTransfer(id: string, value: Pasting) {
  pendingPastes.update((all) => {
    const next = { ...all };
    if (value) next[id] = value;
    else delete next[id];
    return next;
  });
}

const SELECT = t("Drag an area · Space: window · Esc: cancel");
const PICK = t("Choose the screen or window you want to capture");

// Cmd+V or a drop of images on a terminal: kept in the history and typed at once, as Claude
// Code's own paste does. A capture goes the same way once the selection is made. One at a
// time and in order: a second Cmd+V waits for the first instead of being lost. What went wrong
// goes to `report`, the view's notice.
export function useImagePaste(
  id: string,
  report: (problem: string | null) => void,
  screen?: RefObject<boolean>,
) {
  const transfers = useStore(pendingPastes);
  const client = useQueryClient();
  const desktop = useAccess().data?.desktop;
  const [pasting, setPasting] = useState<Pasting>(null);
  const queue = useRef(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const typed = useCallback(
    (result: Pasted) => {
      void client.invalidateQueries({ queryKey: ["images"] });
      report(pasteProblem(result) || null);
      if (result.typed === 0) return setPasting(null);
      setPasting({ done: result.typed, marks: result.kept.slice(0, MAX_BRING_IMAGES) });
      timer.current = setTimeout(() => setPasting(null), DONE_MS);
    },
    [client, report],
  );
  useEffect(
    () => () => {
      if (screen) screen.current = false;
    },
    [screen],
  );
  // `notice`: what the paste left out (a folder, an unreadable item), said with what it took.
  const paste = (files: File[], notice: string | null = null) => {
    if (!files.length) return;
    const run = async () => {
      if (pendingPastes.get()[id]) {
        report(t("Finish or remove the current upload first."));
        return;
      }
      clearTimeout(timer.current);
      report(notice);
      setPasting(null);
      const controller = new AbortController();
      const cancel = () => {
        controller.abort();
        discardSelection(files);
        showTransfer(id, null);
      };
      const progress = (message: string) => showTransfer(id, { message, cancel, busy: true });
      progress(t("Preparing files…"));
      let batch: Batch;
      try {
        batch = await uploadSelection(id, files, controller.signal, progress);
      } catch (err) {
        if (!controller.signal.aborted)
          showTransfer(id, {
            message: bringErrorText(err),
            cancel,
            action: retryable(err)
              ? () => {
                  showTransfer(id, null);
                  paste(files);
                }
              : undefined,
          });
        return;
      }
      const { ids, target } = batch;
      const onlyImages = ids.every((ref) => !ref.startsWith("file:"));
      void client.invalidateQueries({ queryKey: ["images"] });
      const hold = (message: string) =>
        showTransfer(id, { message, insert: true, cancel, action: () => void insert(true) });
      const insert = async (manual: boolean) => {
        showTransfer(id, { message: t("Inserting paths…") });
        try {
          const at = manual ? await fileTarget(id) : target;
          if (!manual && !screen?.current)
            return hold(t("Check the terminal before inserting paths."));
          // Pressed while the tile reads: the composer's words follow these paths after a space.
          if (!screen?.current) pathsTyped(id, at.startedAt);
          if (onlyImages) {
            const result = await typeKept(id, ids);
            showTransfer(id, null);
            typed(result);
            return;
          }
          await insertFiles(at, ids);
          showTransfer(id, null);
          setPasting({ message: t("Paths inserted") });
          timer.current = setTimeout(() => setPasting(null), DONE_MS);
        } catch (err) {
          // A press on the held notice may come after the tile left (another Deck): its failure
          // stays in the notice, which outlives the tile, with the same two ways on.
          if (manual || (err instanceof ApiError && err.status === 409))
            return hold(bringErrorText(err));
          showTransfer(id, null);
          report(bringErrorText(err));
        }
      };
      await insert(false);
    };
    queue.current = queue.current.then(run);
  };
  // Capture or its keys: a selection on screen, kept as a capture and typed here. A cancel
  // leaves nothing.
  // The selection starts at once, also behind an upload; only its typing waits its turn.
  const capture = useCallback(() => {
    const failed = (err: unknown) => {
      setPasting(null);
      report(t("Could not capture: {error}.", { error: bringErrorText(err) }));
    };
    void (async () => {
      clearTimeout(timer.current);
      report(null);
      setPasting({ capturing: desktop ? SELECT : PICK });
      let shot: Awaited<ReturnType<typeof captureHere>>;
      try {
        shot = await captureHere(desktop);
      } catch (err) {
        return failed(err);
      }
      if (!("item" in shot)) {
        setPasting(null);
        if ("clipboard" in shot) report(t("Crop the area and press Ctrl+V in the terminal."));
        return;
      }
      const item = shot.item.id;
      setPasting({ busy: 1 });
      queue.current = queue.current.then(async () => {
        try {
          typed(await typeKept(id, [item]));
        } catch (err) {
          failed(err);
        }
      });
    })();
  }, [id, desktop, report, typed]);
  return { pasting: transfers[id] ?? pasting, paste, capture };
}

// Over the terminal's screen, not above it: the terminal keeps its size while it shows.
export function PasteStatus({
  pasting,
  onHistory,
}: {
  pasting: Pasting;
  onHistory: (marks: string[]) => void;
}) {
  if (!pasting) return null;
  // What a screen reader hears: an upload's phase once, not each percent, and no button names.
  const heard =
    "message" in pasting
      ? pasting.busy
        ? t("Uploading files…")
        : pasting.message
      : "capturing" in pasting
        ? pasting.capturing
        : "busy" in pasting
          ? plural(pasting.busy, { one: "Pasting the image…", other: "Pasting {n} images…" })
          : plural(pasting.done, { one: "Image pasted", other: "{n} images pasted" });
  // A button that takes the whole status away gives the focus back to the terminal.
  const toTerminal = (run: () => void) => (e: React.MouseEvent<HTMLElement>) => {
    const screen = e.currentTarget
      .closest("[data-terminal-id]")
      ?.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
    run();
    screen?.focus();
  };
  return (
    <div className="pointer-events-none absolute top-2 right-3 z-10 flex max-w-[calc(100%-1.5rem)] justify-end">
      <span role="status" className="sr-only">
        {heard}
      </span>
      <div className="float-glass pointer-events-auto flex min-w-0 flex-wrap items-center gap-2 rounded-xl px-3 py-1 text-xs text-term-ink">
        {"message" in pasting ? (
          <>
            <span className="min-w-0 break-words" aria-hidden={pasting.busy}>
              {pasting.message}
            </span>
            {/* The first button keeps its place while its words change: a press keeps the focus. */}
            {(pasting.action ?? pasting.cancel) && (
              <button
                type="button"
                className="btn-ghost shrink-0"
                onClick={pasting.action ? pasting.action : toTerminal(() => pasting.cancel?.())}
              >
                {pasting.insert
                  ? t("Insert paths")
                  : pasting.action
                    ? t("Retry upload")
                    : pasting.busy
                      ? t("Cancel upload")
                      : t("Discard files")}
              </button>
            )}
            {pasting.action && pasting.cancel && (
              <button
                type="button"
                className="btn-ghost shrink-0"
                onClick={toTerminal(() => pasting.cancel?.())}
              >
                {pasting.insert ? t("Don't insert") : t("Discard files")}
              </button>
            )}
          </>
        ) : "capturing" in pasting ? (
          <span className="truncate">{pasting.capturing}</span>
        ) : "busy" in pasting ? (
          <span className="truncate">
            {plural(pasting.busy, {
              one: "Pasting the image…",
              other: "Pasting {n} images…",
            })}
          </span>
        ) : (
          <>
            <Icon name="check" size={12} />
            <span className="truncate">
              {plural(pasting.done, { one: "Image pasted", other: "{n} images pasted" })}
            </span>
            <button
              type="button"
              className="shrink-0 text-white/70 underline hover:text-white"
              onClick={() => onHistory(pasting.marks)}
            >
              {t("View in the history")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function ImagePicker({
  id,
  blocked,
  picker,
  onChange,
  onClosed,
  onCapture,
  onPick,
  onFiles,
  trigger = TERM_ICON,
  notice = null,
  children,
}: {
  // The terminal that Paste and Enter paste into; null for the app's, which only drags.
  id: string | null;
  blocked: string | null;
  picker: Picker;
  onChange: (picker: Picker) => void;
  // The terminal takes the focus back; without it, the button does.
  onClosed?: () => void;
  // A terminal's Capture: the history closes and the capture is typed into the terminal.
  onCapture?: () => void;
  // A box's history: Attach hands the marked images to the box (attachments.tsx).
  onPick?: (ids: string[]) => void;
  onFiles?: (files: File[]) => void;
  trigger?: string;
  // Why the last Cmd+V image was not kept, from the owner.
  notice?: string | null;
  // Shown beside the button; the panel hangs from both, so it has a place when the button is
  // hidden.
  children?: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLFieldSetElement>(null);
  // The image shown large, in place of the grid; Esc goes back to the grid first.
  const [preview, setPreview] = useState<string | null>(null);
  const button = (
    <PopoverTrigger asChild>
      <button
        type="button"
        className={trigger}
        aria-label={t("Recent images")}
        title={
          onPick
            ? t("Recent images ({keys}): mark the ones to attach", {
                keys: shortcut("V", { shift: true }),
              })
            : id
              ? t("Recent images ({keys}): mark the ones you want or drag them to a terminal", {
                  keys: shortcut("V", { shift: true }),
                })
              : t("Recent images ({keys}): drag them to a terminal", {
                  keys: shortcut("V", { shift: true }),
                })
        }
      >
        <Icon name="images" size={14} />
      </button>
    </PopoverTrigger>
  );
  return (
    <Popover
      modal={false}
      open={picker.open}
      onOpenChange={(open) => {
        setPreview(null);
        onChange(open ? { ...CLOSED, open } : CLOSED);
      }}
    >
      {children ? (
        <PopoverAnchor asChild>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {button}
            {children}
          </div>
        </PopoverAnchor>
      ) : (
        button
      )}
      <PopoverContent
        ref={content}
        align="end"
        aria-label={t("Recent images")}
        data-picker={id ? "terminal" : "app"}
        className="w-[min(34rem,calc(100vw-1rem))] gap-2 bg-term-header p-2 text-xs text-term-ink ring-white/15"
        // Focus goes to the grid, never to the terminal: Enter there pastes, not submits.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          grid.current?.focus();
        }}
        onInteractOutside={(e) => e.preventDefault()}
        onFocusOutside={(e) => e.preventDefault()}
        // Esc in the terminal belongs to the program running there; in the preview it goes back
        // to the grid.
        onEscapeKeyDown={(e) => {
          if (!content.current?.contains(document.activeElement)) e.preventDefault();
          else if (preview) {
            e.preventDefault();
            setPreview(null);
          }
        }}
        onCloseAutoFocus={(e) => {
          if (!onClosed) return;
          e.preventDefault();
          onClosed();
        }}
      >
        <ImageGrid
          id={id}
          blocked={blocked}
          picker={picker}
          grid={grid}
          notice={notice}
          preview={preview}
          onPreview={setPreview}
          onCapture={onCapture}
          onPick={onPick}
          onFiles={onFiles}
          close={() => {
            setPreview(null);
            onChange(CLOSED);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

// Where Cmd+V and Cmd+Shift+V keep their usual meaning: text fields (the code editor among
// them), and a terminal or its own history, which handle images themselves.
function ownTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  if (target.closest('.xterm, [data-picker="terminal"], .monaco-editor')) return true;
  return target.closest("input, textarea, select, [contenteditable='true']") !== null;
}

// The history for the rest of the app, in its header: Cmd+Shift+V opens it, and Cmd+V with
// images keeps them and marks them there. Thumbnails reach a terminal by dragging. Below 1440 px
// the header has no room for its button (Usage's bar fills it), so only the keys open it
// there.
export function AppImages({ children }: { children: ReactNode }) {
  const [picker, setPicker] = useState<Picker>(CLOSED);
  const [notice, setNotice] = useState<string | null>(null);
  const client = useQueryClient();
  useFileDropGuard();
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || ownTarget(e.target)) return;
      if (e.key.toLowerCase() !== "v" || !e.shiftKey || !(e.metaKey || e.ctrlKey) || e.altKey)
        return;
      e.preventDefault();
      setPicker((p) => (p.open ? p : { ...CLOSED, open: true }));
    };
    // One paste at a time, in order, as in a terminal.
    let queue = Promise.resolve();
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || ownTarget(e.target)) return;
      const { images } = imagesIn(e.clipboardData);
      if (images.length === 0) return;
      e.preventDefault();
      queue = queue
        .then(async () => {
          setNotice(null);
          setNotice(await keepPasted(images, client, setPicker));
        })
        .catch((err) =>
          setNotice(t("Could not save the image: {error}.", { error: errorText(err) })),
        );
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
    };
  }, [client]);
  return (
    <ImagePicker
      id={null}
      blocked={null}
      picker={picker}
      onChange={(next) => {
        if (!next.open) setNotice(null);
        setPicker(next);
      }}
      trigger="bar-item bar-icon hidden min-[1440px]:inline-flex"
      notice={notice}
    >
      {children}
    </ImagePicker>
  );
}

// A file dropped where nothing takes it would make the browser open it in place of the app.
// Whatever takes files (a terminal, the history) prevents the default itself, first.
export function useFileDropGuard() {
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      if (e.type === "dragover") e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);
}
