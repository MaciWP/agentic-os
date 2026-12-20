import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { z } from "zod";
import { useAccess } from "./access.ts";
import { ApiError } from "./api.ts";
import { Tip } from "./components/ui/tooltip.tsx";
import { t } from "./i18n.ts";
import { Icon } from "./icons.tsx";
import { storageKey } from "./storage.ts";

const PROVIDER_ERROR: Record<string, string> = {
  jira: t("Jira returned an error"),
  envs: t("The environments provider failed"),
};

const providerTitle = (error: unknown) =>
  error instanceof ApiError && error.code === "provider_error"
    ? (PROVIDER_ERROR[error.provider ?? ""] ?? t("An external service returned an error"))
    : null;

// Which provider failed (the app's words, or null) and the message as the server wrote it.
export function errorParts(error: unknown): { title: string | null; message: string } {
  return {
    title: providerTitle(error),
    message: error instanceof Error ? error.message : String(error),
  };
}

// An inline error line that, like ErrorState, says which provider failed.
export function errorText(error: unknown): string {
  const { title, message } = errorParts(error);
  return title ? `${title}: ${message}` : message;
}

// errorText as markup: only the server's message is marked as its data.
export function ErrorLine({ error }: { error: unknown }) {
  const { title, message } = errorParts(error);
  return (
    <>
      {title && `${title}: `}
      <span data-i18n="server">{message}</span>
    </>
  );
}

// `provider` names who failed when the error is a provider's message inside a good answer;
// `title` replaces the heading when the caller knows better (a view that crashed).
export function ErrorState({
  error,
  onRetry,
  provider,
  title: heading,
}: {
  error: unknown;
  onRetry?: () => void;
  provider?: string;
  title?: string;
}) {
  const reconnect = error instanceof ApiError && error.code === "reconnect_required";
  const google = error instanceof ApiError && error.provider === "google";
  const title =
    heading ??
    (reconnect
      ? google
        ? t("Google needs to be connected")
        : t("Jira needs to be reconnected")
      : ((provider && PROVIDER_ERROR[provider]) ??
        providerTitle(error) ??
        t("Could not load the data")));
  const detail = error instanceof Error ? error.message : String(error);
  return (
    <div role="alert" className="m-4 rounded-md border border-bad/40 bg-bad/5 px-4 py-3">
      <p className="font-medium text-bad">{title}</p>
      {/* The message as the server or the provider wrote it. */}
      <p data-i18n="server" className="mt-1 break-words font-mono text-xs text-ink-2">
        {detail}
      </p>
      {error instanceof ApiError && error.requestId && (
        <p className="mt-1 select-all font-mono text-2xs text-ink-2">
          {t("Request ID: {id}", { id: error.requestId })}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        {reconnect && (
          <Reconnect provider={google ? "google" : "atlassian"} className="btn btn-primary">
            {google ? t("Connect Google") : t("Reconnect Jira")}
          </Reconnect>
        )}
        {onRetry && (
          <button type="button" className="btn" onClick={onRetry}>
            {t("Retry")}
          </button>
        )}
      </div>
    </div>
  );
}

// OAuth runs on the Mac: the remote ingress refuses /auth/* (local_desktop_required), so a
// remote device gets where to do it instead of a link to a 409 page. A failed access read keeps
// the link: the Mac is the usual case, and the worst a remote device meets is that 409.
export function Reconnect({
  provider,
  className,
  children,
}: {
  provider: "atlassian" | "google";
  className: string;
  children: ReactNode;
}) {
  const access = useAccess();
  if (access.isPending) return null;
  if (access.data?.desktop === false)
    return <span className="text-xs text-ink-2">{t("Reconnect it from the Mac")}</span>;
  return (
    <a href={`/auth/${provider}/start`} className={className}>
      {children}
    </a>
  );
}

// An error said where it happened, read out at once. Spacing and size are the caller's.
export function InlineError({
  children,
  className = "",
  as: Tag = "p",
}: {
  children: ReactNode;
  className?: string;
  as?: "p" | "span" | "div";
}) {
  return (
    <Tag role="alert" className={className ? `text-bad ${className}` : "text-bad"}>
      {children}
    </Tag>
  );
}

// A later read failed while earlier data is still on screen: the data stays, with this above it,
// so nothing the user was doing there is unmounted.
export function StaleNotice({
  error,
  onRetry,
  children = t("Could not refresh; what you see may be out of date"),
  className = "",
}: {
  error: unknown;
  onRetry?: () => void;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <p
      role="alert"
      className={`rounded-md border border-warn/50 bg-warn/10 px-3 py-2 text-xs text-ink ${className}`}
    >
      {children}: <ErrorLine error={error} />
      {onRetry && (
        <>
          {" "}
          <button type="button" className="underline" onClick={onRetry}>
            {t("Retry")}
          </button>
        </>
      )}
    </p>
  );
}

// A provider turned off in data/config.json answers this instead of its data.
export type Off = { disabled: true };
export const isOff = <T extends object>(data: T | Off): data is Off => "disabled" in data;

export function DisabledState({ provider }: { provider: string }) {
  return (
    <p className="px-4 py-3 text-xs text-ink-2">
      {t("{provider} is turned off in this profile.", { provider })}
    </p>
  );
}

export function SkeletonRows({ count = 6 }: { count?: number }) {
  return (
    <div role="status" aria-busy="true" aria-label={t("Loading")} className="space-y-px p-2">
      {Array.from({ length: count }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
        <div key={i} className="h-9 rounded-sm bg-line/60" />
      ))}
    </div>
  );
}

// A note that would crowd the screen, behind an info icon: the text shows on hover and on
// focus, and is the button's name for readers.
export function InfoTip({ children }: { children: string }) {
  return (
    <Tip label={children} className="max-w-72">
      <button
        type="button"
        aria-label={children}
        className="inline-flex size-6 shrink-0 items-center justify-center self-center rounded-md text-ink-2 opacity-60 hover:bg-[var(--glass-hover)] hover:opacity-100 focus-visible:opacity-100"
      >
        <Icon name="info" size={13} />
      </button>
    </Tip>
  );
}

// The head of a group inside a list or a column: 28px, its title 12px semibold in --ink-2 and
// sentence case, an optional mark before it (a colour dot), a count after it and an action at
// the right. The same head as the Deck rail's groups.
export function GroupHead({
  title,
  count,
  mark,
  action,
  as: Title = "h3",
  id,
}: {
  title: ReactNode;
  count?: number;
  mark?: ReactNode;
  action?: ReactNode;
  as?: "h2" | "h3" | "h4";
  id?: string;
}) {
  return (
    <div className="flex h-7 min-w-0 shrink-0 items-center gap-2">
      {mark}
      {/* It truncates: a text title stays readable whole on hover. */}
      <Title
        id={id}
        title={typeof title === "string" ? title : undefined}
        className="truncate text-xs font-semibold text-ink-2"
      >
        {title}
      </Title>
      {count !== undefined && <span className="text-2xs text-ink-2 tabular-nums">{count}</span>}
      {action && <span className="ml-auto shrink-0">{action}</span>}
    </div>
  );
}

// One titled block inside a dashboard column; "soon" marks a panel whose data lands later.
// Which sections and tree nodes are open, kept on this browser under one key. Storage may be
// off or hold anything; then each starts at its default.
const openKey = storageKey("aos.tree.open", {
  schema: z.record(z.string(), z.unknown()),
  fallback: {},
  codec: "json",
});

// `reveal` opens it whatever was kept (a node a link points at): on the first render, and
// again each time it turns true, so the user can still fold it meanwhile. The setter keeps
// what it is given.
export function useOpen(
  id: string,
  fallback: boolean,
  reveal = false,
): [boolean, () => void, (next: boolean) => void] {
  const [open, setOpen] = useState(() => {
    if (reveal) return true;
    const v = openKey.get()[id];
    return typeof v === "boolean" ? v : fallback;
  });
  const set = (next: boolean) => {
    setOpen(next);
    openKey.set({ ...openKey.get(), [id]: next });
  };
  const was = useRef(reveal);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new mark unfolds it
  useEffect(() => {
    if (reveal && !was.current) set(true);
    was.current = reveal;
  }, [reveal]);
  return [open, () => set(!open), set];
}

// The chevron that folds a section or a tree node; `label` names what it folds.
export function Fold({
  open,
  onToggle,
  label,
  controls,
}: {
  open: boolean;
  onToggle: () => void;
  label: string;
  controls: string;
}) {
  return (
    <button
      type="button"
      className="grid size-6 shrink-0 place-items-center rounded-md text-ink-2 hover:bg-[var(--glass-hover)] hover:text-ink"
      aria-expanded={open}
      aria-controls={controls}
      aria-label={open ? t("Collapse {label}", { label }) : t("Expand {label}", { label })}
      onClick={onToggle}
    >
      <span
        className={`grid transition-transform duration-150 [transition-timing-function:var(--ease-out)] motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
      >
        <Icon name="chevron" size={14} />
      </span>
    </button>
  );
}

export function Block({
  title,
  count,
  action,
  soon,
  collapsible = false,
  reveal = false,
  nested = false,
  plain = false,
  mark,
  data = false,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  soon?: boolean;
  // A chevron in the header folds the section; its state is kept per browser.
  collapsible?: boolean;
  // Unfolds a folded section that holds what a link points at.
  reveal?: boolean;
  // A section inside another one: no rule of its own, its head indented and a size smaller.
  nested?: boolean;
  // A list's group rather than a page's section: no rule, 12px of air above, a 28px head with
  // its title in sentence case.
  plain?: boolean;
  // Before the title, such as a project's colour dot.
  mark?: ReactNode;
  // The title is data (a project's name), never translated.
  data?: boolean;
  children: ReactNode;
}) {
  const body = useId();
  const head = useId();
  const [open, toggle] = useOpen(`block:${title}`, true, reveal);
  const Title = nested ? "h4" : "h3";
  return (
    <section
      aria-labelledby={head}
      className={nested ? "" : plain ? "mt-3" : "border-b border-line last:border-b-0"}
    >
      <div
        className={`flex items-center gap-2 ${nested ? `${plain ? "h-7" : "h-8"} pr-4 pl-5` : `${plain ? "h-7" : "h-9"} ${collapsible ? "pr-4 pl-2" : "px-4"}`}`}
      >
        {collapsible && <Fold open={open} onToggle={toggle} label={title} controls={body} />}
        {mark}
        <Title
          id={head}
          data-i18n={data ? "server" : undefined}
          className={
            plain
              ? `font-semibold text-ink-2 ${nested ? "text-2xs" : "text-xs"}`
              : `section-title ${nested ? "text-2xs" : ""}`
          }
        >
          {title}
        </Title>
        {count !== undefined && <span className="text-2xs text-ink-2 tabular-nums">{count}</span>}
        {soon && <span className="pill">{t("soon")}</span>}
        {action && <span className="ml-auto">{action}</span>}
      </div>
      {collapsible ? (
        <div id={body} hidden={!open}>
          {open && children}
        </div>
      ) : (
        children
      )}
    </section>
  );
}

// One image at full size in a Modal, as large as the window lets it.
export function ImageModal({
  title,
  src,
  alt,
  onClose,
}: {
  title: string;
  src: string;
  alt: string;
  onClose: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="grid place-items-center bg-bg p-2">
        <img src={src} alt={alt} className="max-h-[70vh] max-w-full object-contain" />
      </div>
    </Modal>
  );
}

// A modal over the page: the browser's own dialog, so Esc, the focus trap and the inert page
// come with it. Mount it only while open; closing gives the focus back to what had it.
// Opening focuses the element marked `data-autofocus`, if any: React's autoFocus fires while
// the dialog is still closed, and `showModal` then moves the focus to its first control.
export function Modal({
  title,
  onClose,
  children,
  wide = false,
  actions,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  // A dashboard of cards (the Subscriptions and PC dialogs): up to 1040px and 90 % of the height.
  wide?: boolean;
  // Beside the title: the tabs of a dialog with views.
  actions?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const back = document.activeElement;
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      if (back instanceof HTMLElement) back.focus();
    };
  }, []);
  const modal = (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop closes; Esc is the dialog's own.
    <dialog
      ref={dialog}
      data-modal=""
      aria-label={title}
      className={`${wide ? "mx-auto mt-[5vh] mb-auto" : "m-auto"} overflow-hidden ${wide ? "max-h-[min(900px,90vh)] w-[min(1040px,calc(100vw-32px))]" : "max-h-[min(720px,85vh)] w-[min(560px,calc(100vw-32px))]"} float-glass rounded-xl border-glass-line p-0 text-ink backdrop:bg-[var(--backdrop)] open:flex open:flex-col`}
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && dialog.current?.close()}
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-glass-line pr-2 pl-4">
        <h2 className="font-semibold text-ui">{title}</h2>
        {actions && <div className="ml-3 min-w-0">{actions}</div>}
        <button
          type="button"
          className="btn-ghost ml-auto"
          aria-label={t("Close")}
          title={t("Close (Esc)")}
          onClick={() => dialog.current?.close()}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain">{children}</div>
    </dialog>
  );
  // On the body: inside a strip that hides (a row's hover actions), an open modal would hide
  // with it and leave the page inert. Server rendering (unit tests) has no body; it stays in place.
  return typeof document === "undefined" ? modal : createPortal(modal, document.body);
}

// Glass confirmation modal replacing native window.confirm() for destructive or disruptive actions.
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  danger = false,
  onConfirm,
  onClose,
}: {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4 p-4">
        <p className="text-sm text-ink-2">{body}</p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            data-autofocus={danger ? "" : undefined}
            className="btn"
            onClick={onClose}
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            data-autofocus={danger ? undefined : ""}
            className={`btn ${danger ? "btn-danger" : "btn-primary"}`}
            onClick={() => {
              onClose();
              onConfirm();
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// Micro-label + tabular hero figure + optional progress bar and one-line subtitle.
// Plain block with no outer card box so strips stay calm and scannable.
export function KpiStat({
  label,
  value,
  unit,
  sub,
  tone,
  progress,
  compact = false,
  tip,
  className = "",
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  sub?: ReactNode;
  tone?: "ok" | "warn" | "bad" | "muted";
  // 0-100 progress bar drawn cleanly under the figure (e.g. context fill).
  progress?: number;
  compact?: boolean;
  tip?: string;
  className?: string;
}) {
  const toneClass =
    tone === "ok"
      ? "text-ok"
      : tone === "warn"
        ? "text-warn"
        : tone === "bad"
          ? "text-bad"
          : tone === "muted"
            ? "text-ink-2"
            : "text-ink";
  const barTone =
    tone === "bad"
      ? "bg-bad"
      : tone === "warn"
        ? "bg-warn"
        : tone === "ok"
          ? "bg-ok"
          : "bg-[var(--agent,var(--block,var(--accent)))]";
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="flex items-center gap-1">
        <span className="truncate text-caps font-semibold uppercase tracking-[0.07em] text-ink-2">
          {label}
        </span>
        {tip && <InfoTip>{tip}</InfoTip>}
      </div>
      <div
        className={`mt-0.5 flex items-baseline gap-1 font-medium tabular-nums leading-tight ${compact ? "text-sm" : "text-[1.375rem]"} ${toneClass}`}
      >
        <span className="truncate">{value}</span>
        {unit && (
          <span className={`${compact ? "text-2xs" : "text-xs"} font-normal text-ink-2`}>
            {unit}
          </span>
        )}
      </div>
      {progress !== undefined && (
        <div
          aria-hidden="true"
          className="mt-1.5 h-[3px] w-full max-w-24 overflow-hidden rounded-full bg-white/10"
        >
          <div
            className={`h-full rounded-full ${barTone}`}
            style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
          />
        </div>
      )}
      {sub && <p className="mt-0.5 truncate text-xs text-ink-2">{sub}</p>}
    </div>
  );
}

// Unified segmented control matching the top bar's `.bar-seg`/`.bar-item` capsule grammar
// with a smooth sliding indicator pill measured on the client (B3, zero SSR mismatch).
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  className = "",
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; badge?: ReactNode }[];
  onChange: (next: T) => void;
  className?: string;
}) {
  const root = useRef<HTMLFieldSetElement>(null);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure the sliding pill when value or options change
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const sync = () => {
      const active = el.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
      if (!active || active.offsetWidth === 0) return;
      setPill({ x: active.offsetLeft, w: active.offsetWidth });
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value, options.length]);
  return (
    <fieldset
      ref={root}
      aria-label={label}
      data-pill={pill ? "" : undefined}
      className={`bar-seg relative ${className}`}
    >
      {pill && (
        <span
          aria-hidden
          className="pointer-events-none absolute top-[2px] bottom-[2px] left-0 rounded-[calc(var(--radius)-1px)] bg-white/[0.13] shadow-[inset_0_1px_0_rgb(255_255_255/0.14)] transition-[transform,width] duration-200 [transition-timing-function:var(--ease-out)] motion-reduce:transition-none"
          style={{ width: pill.w, transform: `translateX(${pill.x}px)` }}
        />
      )}
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className="bar-item relative z-[1] gap-1.5 text-xs font-medium"
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
          {opt.badge}
        </button>
      ))}
    </fieldset>
  );
}
