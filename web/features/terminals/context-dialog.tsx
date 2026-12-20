import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api.ts";
import { copyText } from "../../clipboard.ts";
import { t as tr } from "../../i18n.ts";
import { ErrorState, errorText, InlineError, Modal, SkeletonRows } from "../../ui.tsx";
import { bringLabel } from "./bring.ts";

// A ticket or a PR whose context can be copied.
export type ContextItem = { ticket: string } | { pr: { repo: string; number: number } };

const query = (item: ContextItem) =>
  "ticket" in item
    ? { ticket: item.ticket }
    : { repo: item.pr.repo, number: String(item.pr.number) };

// "Copy context": the text "Move to…" gives an agent (the item and its discussion, no
// instruction), shown to read and copied to paste anywhere, inside the Deck or out of it.
export function ContextDialog({ item, onClose }: { item: ContextItem; onClose: () => void }) {
  const label = bringLabel(item);
  const read = useQuery({
    queryKey: ["context", query(item)],
    queryFn: async () => unwrap(await api.api.terminals.context.$get({ query: query(item) })),
    // Read once per opening: Jira and GitHub change under it.
    gcTime: 0,
    retry: false,
  });
  const [copied, setCopied] = useState<{ ok: boolean; text: string } | null>(null);
  const copy = (text: string) =>
    copyText(text).then(
      () => setCopied({ ok: true, text: tr("Copied. Paste it anywhere.") }),
      (err) =>
        setCopied({ ok: false, text: tr("Could not copy: {error}.", { error: errorText(err) }) }),
    );
  return (
    <Modal title={tr("Context of {label}", { label })} onClose={onClose}>
      {read.isPending ? (
        <SkeletonRows count={4} />
      ) : read.isError ? (
        <ErrorState error={read.error} onRetry={() => read.refetch()} />
      ) : (
        <div className="flex min-h-0 flex-col gap-2 p-3">
          <textarea
            readOnly
            aria-label={tr("Context of {label}", { label })}
            value={read.data.text}
            className="h-80 w-full resize-none rounded-sm border border-line bg-[var(--hover)] p-2 font-mono text-2xs leading-snug"
          />
          <div className="flex items-center gap-2">
            {copied &&
              (copied.ok ? (
                <p role="status" className="text-xs text-ink-2">
                  {copied.text}
                </p>
              ) : (
                <InlineError className="text-xs">{copied.text}</InlineError>
              ))}
            <button
              type="button"
              className="btn ml-auto"
              data-autofocus
              onClick={() => void copy(read.data.text)}
            >
              {tr("Copy")}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
