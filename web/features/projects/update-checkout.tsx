import { type ReactNode, useState } from "react";
import type { TerminalInside } from "../../../shared/contracts.ts";
import { isOpen } from "../../../shared/host-contract.ts";
import { ApiError } from "../../api.ts";
import { Tip } from "../../components/ui/tooltip.tsx";
import { plural } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { InlineError, Modal } from "../../ui.tsx";
import {
  gitErrorText,
  submoduleText,
  useGitStatus,
  usePullAnyway,
  useUnlock,
} from "../git/queries.ts";
import { insideOf, TerminalList } from "../git/terminals-inside.tsx";
import { useTerminals } from "../terminals/queries.ts";

// "Update" in a checkout's hover strip: a modal that says what the fast-forward will do and
// what is open there, then does it. The same fast-forward as the Git tile's "Advance".
export function UpdateCheckout({
  location,
  branch,
  label,
}: {
  location: string;
  branch: string | null;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tip
        label={tx("Brings {branch} to the latest of its upstream", {
          branch: branch ?? tx("this checkout"),
        })}
      >
        <button
          type="button"
          className="btn-ghost gap-1 text-[11px]"
          // Keeps the row's hover strip shown while the modal is open (tree-node.tsx).
          data-open={open || undefined}
          aria-label={tx("Update {label}", { label })}
          onClick={() => setOpen(true)}
        >
          <Icon name="down" size={10} />
          {branch ? tx("Update {label}", { label: branch }) : tx("Update")}
        </button>
      </Tip>
      {open && <UpdateDialog location={location} label={label} onClose={() => setOpen(false)} />}
    </>
  );
}

const short = (oid: string | null) => oid?.slice(0, 7) ?? "?";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-1">
      <h4 className="font-medium">{title}</h4>
      <div className="text-ink-2">{children}</div>
    </section>
  );
}

export function UpdateDialog({
  location,
  label,
  onClose,
}: {
  location: string;
  label: string;
  onClose: () => void;
}) {
  const status = useGitStatus(location);
  const s = status.data?.repo ? status.data : null;
  const live = useTerminals().data?.terminals ?? [];
  const pull = usePullAnyway(location);
  const unlock = useUnlock(location);
  const err = pull.error;
  const refusal = err instanceof ApiError ? err.reason : null;
  // The ones open here now, plus any the server named since: confirming covers them all.
  const here = live.filter((t) => isOpen(t.state) && t.location === location).map(insideOf);
  const named = err instanceof ApiError ? err.terminals : [];
  const terminals: TerminalInside[] = [
    ...here,
    ...named.filter((n) => !here.some((t) => t.id === n.id)),
  ];
  const run = () => pull.mutate(terminals.map((t) => t.id));
  const busy = pull.isPending || unlock.isPending;
  const done = pull.data;

  if (done) {
    return (
      <Modal title={tx("Update {label}", { label })} onClose={onClose}>
        <div className="space-y-3 px-4 py-3 text-[12px]">
          <p role="status" className="font-medium">
            {done.result === "updated"
              ? tx("{branch} advanced {commits}: {from} → {to}.", {
                  branch: done.branch,
                  commits: plural(done.commits, "commit", "commits"),
                  from: short(done.from),
                  to: short(done.to),
                })
              : tx("{branch} was already up to date with its upstream.", { branch: done.branch })}
          </p>
          {submoduleText(done.submodules) && (
            <p className={done.submodules?.error ? "text-bad" : "text-ink-2"}>
              {tx("Submodules: {text}", { text: submoduleText(done.submodules) ?? "" })}
            </p>
          )}
          <div className="flex justify-end border-t border-line pt-3">
            <button type="button" className="btn btn-primary" data-autofocus onClick={onClose}>
              {tx("Close")}
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={tx("Update {label}", { label })} onClose={onClose}>
      <div className="space-y-3 px-4 py-3 text-[12px]">
        <Section title={tx("What it does")}>
          {status.isPending ? (
            <p>{tx("Reading the checkout…")}</p>
          ) : status.isError ? (
            <InlineError>
              {tx("Could not read the checkout: {error}", { error: gitErrorText(status.error) })}
            </InlineError>
          ) : s?.upstream ? (
            <>
              <p>
                <span className="font-mono text-ink">{s.branch}</span> →{" "}
                <span className="font-mono text-ink">{s.upstream}</span>
                {s.behind
                  ? tx(" · {commits} behind", { commits: plural(s.behind, "commit", "commits") })
                  : ""}
                {s.ahead
                  ? tx(" · {commits} of yours not pushed", {
                      commits: plural(s.ahead, "commit", "commits"),
                    })
                  : ""}
              </p>
              <p>
                {tx(
                  "It fetches first, so the count may grow. Fast-forward only: it never merges or rebases",
                )}
                {s.ahead ? tx(", so with commits of yours it stops") : ""}
                {tx(". Submodules follow.")}
              </p>
            </>
          ) : (
            <p>
              {s?.branch
                ? tx("{branch} does not track a remote branch: there is nothing to update.", {
                    branch: s.branch,
                  })
                : tx("Detached HEAD: there is no branch to update.")}
            </p>
          )}
        </Section>
        {s && s.files.length > 0 && (
          <Section
            title={tx("Your changes · {n}", {
              n: `${s.files.length}${s.truncated ? "+" : ""}`,
            })}
          >
            <p>
              {tx("They stay. If the update touches one of these files, git stops and says which.")}
            </p>
            <ul className="max-h-32 overflow-auto font-mono text-[11px]">
              {s.files.map((f) => (
                <li key={f.path} className="truncate">
                  {f.path}
                </li>
              ))}
            </ul>
          </Section>
        )}
        {terminals.length > 0 && (
          <Section title={tx("Open here · {n}", { n: terminals.length })}>
            <p>{tx("They keep running; the files under them change.")}</p>
            <TerminalList terminals={terminals} />
          </Section>
        )}
        {err && (
          <div role="alert" className="space-y-2 rounded-md border border-bad/40 bg-bad/5 p-2">
            <p className="text-bad">
              {refusal === "terminal_inside"
                ? tx(
                    "The server found another terminal in this checkout: it is in the list now. Confirm again.",
                  )
                : tx("Not updated: {error}", { error: gitErrorText(err) })}
            </p>
            {refusal === "stale_lock" && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => unlock.mutate(undefined, { onSuccess: run })}
              >
                {tx("Remove the stale lock and try again")}
              </button>
            )}
            {unlock.error && (
              <p className="text-bad">
                {tx("Lock not removed: {error}", { error: gitErrorText(unlock.error) })}
              </p>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <button type="button" className="btn" onClick={onClose}>
            {tx("Cancel")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-autofocus
            disabled={busy || (s !== null && !s.upstream)}
            onClick={run}
          >
            {busy ? tx("Updating…") : terminals.length > 0 ? tx("Update anyway") : tx("Update")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
