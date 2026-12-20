import { type ReactNode, useState } from "react";
import { ApiError } from "../../api.ts";
import { relativeTime } from "../../format.ts";
import { plural, t } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { LOCALE } from "../../locale.ts";
import { Quiet, Section } from "../today/parts.tsx";
import { MAIL_DRAG, type MailItem } from "./today-model.ts";

// One inbox in Home's Mail group: Work (Outlook through the Mac) and Personal (Gmail). Folded,
// it lists the unread mails only, in a list that scrolls on its own from lg; "All work mail"
// unfolds the whole inbox in place and stays under the list, in view. A row opens the mail in
// the main column; dragged to "Today", or with "Task", it becomes a task linked to it. Nothing
// here changes the mail.

// What AgenticMac's reasons mean to the user (server/features/mac/run.ts): a closed Mail or a
// missing grant is something to fix, never an empty inbox.
const MAC_TITLE: Record<string, string> = {
  mail_closed: t("Open Mail to read Outlook"),
  not_granted: t("AgenticMac needs permission in Privacy and Security"),
  denied: t("macOS has denied AgenticMac access"),
  no_exchange: t("There is no Exchange account in Internet Accounts"),
  no_inbox: t("Mail cannot find the Exchange inbox"),
  not_installed: t("AgenticMac is missing: run bun run mac:build"),
  timeout: t("Mail did not respond in time"),
  not_found: t("That mail is no longer in the inbox"),
};
export const macTitle = (error: unknown) =>
  error instanceof ApiError ? MAC_TITLE[error.code] : undefined;

type Read<T> = {
  isPending: boolean;
  isFetching: boolean;
  isError: boolean;
  error: unknown;
  data?: T | { disabled: true };
  refetch: () => unknown;
};

export function MailColumn<T>({
  label,
  provider,
  q,
  read,
  open,
  linked,
  onOpen,
  onTask,
  errorTitle,
  footer,
}: {
  label: string;
  provider: string;
  q: Read<T>;
  read: (data: T) => { items: MailItem[]; total: number };
  open: string | null;
  // The mails already behind a task, by their key.
  linked: ReadonlySet<string>;
  onOpen: (m: MailItem) => void;
  onTask: (m: MailItem) => void;
  errorTitle?: (error: unknown) => string | undefined;
  footer?: ReactNode;
}) {
  const now = Date.now();
  const [all, setAll] = useState(false);
  return (
    <div className="flex flex-col gap-2 lg:min-h-0">
      <Section
        className="lg:min-h-0"
        title={label}
        q={q}
        provider={provider}
        errorTitle={errorTitle}
        action={
          <button
            type="button"
            className="btn-ghost"
            aria-label={
              q.isFetching ? t("Reading {label}…", { label }) : t("Read {label} again", { label })
            }
            title={q.isFetching ? t("Reading…") : t("Read the inbox again")}
            disabled={q.isFetching}
            onClick={() => q.refetch()}
          >
            <span className={cn("grid", q.isFetching && "motion-safe:animate-spin")}>
              <Icon name="refresh" size={14} />
            </span>
          </button>
        }
        count={(d) => {
          const { items, total } = read(d);
          if (!all)
            return t("{unread} unread of {total}", {
              unread: items.filter((m) => m.unread).length,
              total,
            });
          return items.length < total
            ? t("{shown} of {total}", { shown: items.length, total })
            : plural(
                total,
                { one: "{n} mail", other: "{n} mails" },
                { n: total.toLocaleString(LOCALE) },
              );
        }}
      >
        {(d) => {
          const { items } = read(d);
          const shown = all ? items : items.filter((m) => m.unread);
          const more = (
            <button
              type="button"
              className="btn-ghost self-start text-xs"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all
                ? t("Unread {label} mail only", { label: label.toLowerCase() })
                : t("All {label} mail", { label: label.toLowerCase() })}
            </button>
          );
          if (items.length === 0) return <Quiet>{t("The inbox is empty.")}</Quiet>;
          // The list scrolls on its own; the toggle stays under it, always in view.
          return (
            <>
              <div className="relative flex flex-col lg:min-h-0 lg:overflow-y-auto">
                {shown.length === 0 ? (
                  <Quiet>{t("No unread mail.")}</Quiet>
                ) : (
                  <ol className="flex flex-col">
                    {shown.map((m) => (
                      <MailRow
                        key={m.id}
                        m={m}
                        now={now}
                        open={m.id === open}
                        linked={linked.has(m.key)}
                        onOpen={onOpen}
                        onTask={onTask}
                      />
                    ))}
                  </ol>
                )}
              </div>
              {more}
            </>
          );
        }}
      </Section>
      {footer}
    </div>
  );
}

function MailRow({
  m,
  now,
  open,
  linked,
  onOpen,
  onTask,
}: {
  m: MailItem;
  now: number;
  open: boolean;
  linked: boolean;
  onOpen: (m: MailItem) => void;
  onTask: (m: MailItem) => void;
}) {
  const subject = m.subject ?? t("(no subject)");
  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData(
          MAIL_DRAG,
          JSON.stringify({ account: m.account, key: m.key, subject: m.subject }),
        );
        e.dataTransfer.setData("text/plain", subject);
      }}
      className={cn(
        "group flex items-start gap-1 rounded-md hover:bg-[var(--glass-hover)]",
        open && "bg-[var(--glass-selected)]",
      )}
    >
      <button
        type="button"
        data-thread={m.id}
        aria-current={open ? "true" : undefined}
        onClick={() => onOpen(m)}
        className="flex min-w-0 flex-1 flex-col px-2 py-1 text-left"
      >
        <span className="flex w-full items-center gap-2 text-sm">
          {m.unread && <span className="size-1.5 shrink-0 rounded-full bg-primary" />}
          <span
            data-i18n={m.from ? "server" : undefined}
            className={cn("min-w-0 flex-1 truncate", m.unread && "font-semibold")}
          >
            {m.from || t("(no sender)")}
          </span>
          {m.flagged && (
            <span className="text-warn">
              <span aria-hidden>★</span>
              <span className="sr-only">{t("Flagged")}</span>
            </span>
          )}
          <span className="shrink-0 text-2xs text-ink-2 tabular-nums">
            {relativeTime(m.at, now)}
          </span>
        </span>
        <span
          data-i18n={m.subject ? "server" : undefined}
          className="w-full truncate text-xs"
          title={subject}
        >
          {subject}
        </span>
      </button>
      {linked ? (
        <span className="shrink-0 px-2 py-1.5 text-2xs text-ink-2">{t("In Today")}</span>
      ) : (
        <button
          type="button"
          className="btn-ghost mt-1 shrink-0 px-1.5 text-2xs group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0"
          aria-label={t("Create task: {subject}", { subject })}
          onClick={() => onTask(m)}
        >
          {t("Task")}
        </button>
      )}
    </li>
  );
}
