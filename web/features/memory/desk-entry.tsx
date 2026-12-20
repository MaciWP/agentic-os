import type { ReactNode } from "react";
import { cn } from "../../lib/utils.ts";
import { StatusIcon } from "../tickets/icons.tsx";
import { WRITABLE } from "./desk-model.ts";
import type { Tk } from "./desk-tickets.ts";
import { SOURCE_LABEL } from "./panel.tsx";
import type { DocSummary } from "./queries.ts";

// One note as a dense row: its title, then its other tickets, where it lives and its summary on a
// single line. `group` is the ticket whose group it is listed in, already named in the head.
export function Entry({
  open,
  onOpen,
  d,
  when,
  detail,
  tk,
  group,
}: {
  open: string | undefined;
  onOpen: (id: string) => void;
  d: DocSummary;
  when: string;
  detail?: ReactNode;
  tk: Tk;
  group?: string;
}) {
  const keys = tk.in(d).filter((k) => k !== group);
  const harness = !WRITABLE.includes(d.source);
  const source = d.source === "notes" ? null : SOURCE_LABEL[d.source];
  const sub = d.description ?? (harness ? d.rel : null);
  return (
    <li>
      <button
        type="button"
        data-doc={d.id}
        aria-current={open === d.id ? "true" : undefined}
        onClick={() => onOpen(d.id)}
        className={cn(
          "grid w-full scroll-my-10 grid-cols-[60px_minmax(0,1fr)] gap-2 rounded-md px-2 py-1.5 text-left",
          open === d.id ? "bg-[var(--glass-selected)]" : "hover:bg-[var(--glass-hover)]",
        )}
      >
        <span className="text-xs leading-[18px] whitespace-nowrap text-ink-2 tabular-nums">
          {when}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span
            data-i18n="server"
            className="truncate text-ui leading-[18px] font-medium"
            title={d.title}
          >
            {d.title}
          </span>
          {(keys.length > 0 || source || sub) && (
            <span className="flex min-w-0 items-center gap-1.5 text-2xs leading-4 text-ink-2">
              {keys.slice(0, 3).map((k) => {
                const t = tk.of(k);
                return (
                  <span
                    key={k}
                    data-i18n="server"
                    className="pill inline-flex shrink-0 items-center gap-1 font-mono"
                  >
                    {t && <StatusIcon status={t.status.name} category={t.status.category} />}
                    {k}
                  </span>
                );
              })}
              {keys.length > 3 && <span className="tabular-nums">+{keys.length - 3}</span>}
              {source && <span className="shrink-0">{source}</span>}
              {source && sub && <span aria-hidden>·</span>}
              {sub && (
                <span
                  data-i18n="server"
                  className={cn("truncate", harness && !d.description && "font-mono")}
                  title={sub}
                >
                  {sub}
                </span>
              )}
            </span>
          )}
          {detail && (
            <span data-i18n="server" className="line-clamp-2 text-xs leading-snug text-ink-2">
              {detail}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}
