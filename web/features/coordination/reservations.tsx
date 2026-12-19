import { useState } from "react";
import { relativeTime } from "../../format.ts";
import { t } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { LOCALE } from "../../locale.ts";
import { ConfirmDialog, ErrorState, GroupHead, InfoTip } from "../../ui.tsx";
import { shortPath } from "../terminals/panel.tsx";
import { useTerminals } from "../terminals/queries.ts";
import { Party, partyName } from "./parts.tsx";
import {
  field,
  type PathNode,
  pathTree,
  relPath,
  type Summary,
  useCoordAction,
} from "./queries.ts";

// File reservations by project, each project's paths as a folder tree; who holds each, since
// when, and the orphaned ones marked. The releases so far fold under the list.

type Held = Summary["reservations"][number];
type Row =
  | { kind: "dir"; name: string; depth: number; key: string }
  | { kind: "file"; name: string; depth: number; r: Held };

// The tree as rows in reading order, so one flat list carries folders and files alike.
function rowsOf(node: PathNode<Held>, depth = 0, under = ""): Row[] {
  return [
    ...node.dirs.flatMap((d): Row[] => [
      { kind: "dir", name: `${d.name}/`, depth, key: `${under}${d.name}/` },
      ...rowsOf(d, depth + 1, `${under}${d.name}/`),
    ]),
    ...node.files.map((f): Row => ({ kind: "file", name: f.name, depth, r: f.item })),
  ];
}

const indent = (depth: number) => ({ paddingLeft: `${0.5 + depth}rem` });

export function Reservations({ data, agent }: { data: Summary; agent?: string }) {
  const action = useCoordAction(),
    terminals = useTerminals();
  const [releasing, setReleasing] = useState<Held | null>(null);
  const list = data.reservations.filter((r) => !agent || r.owner === agent);
  const audit = data.audit.filter((e) => !agent || e.owner === agent || e.actor === agent);
  const label = (root: string) =>
    terminals.data?.locations.find((l) => l.cwd === root)?.label ?? shortPath(root);
  const roots = [...Map.groupBy(list, (r) => r.root).entries()].sort((a, b) =>
    label(a[0]).localeCompare(label(b[0])),
  );
  const now = Date.now();
  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <div className="flex items-center gap-1">
        <GroupHead as="h2" title={t("File reservations")} count={list.length} />
        <InfoTip>
          {t(
            "Reservations are cooperative: they warn and stop another harness from reserving the same file. They do not stop an editor from changing it. An orphaned reservation is kept until you release it.",
          )}
        </InfoTip>
      </div>
      {list.length === 0 && <p className="text-[12px] text-ink-2">{t("No reserved files.")}</p>}
      {roots.map(([root, held]) => (
        <section key={root} aria-label={label(root)} className="flex flex-col">
          <GroupHead
            title={<span title={root}>{label(root)}</span>}
            count={held.length}
            mark={<Icon name="folder" size={13} />}
          />
          <ul className="flex flex-col">
            {rowsOf(pathTree(held)).map((row) =>
              row.kind === "dir" ? (
                <li
                  key={row.key}
                  className="flex h-7 items-center truncate font-mono text-[12px] text-ink-2"
                  style={indent(row.depth)}
                >
                  {row.name}
                </li>
              ) : (
                <li
                  key={row.r.id}
                  className={cn(
                    "flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 rounded-md py-1 pr-1 sm:flex-nowrap",
                    row.r.status === "orphaned" &&
                      "bg-[color-mix(in_oklab,var(--warn)_10%,transparent)]",
                  )}
                  style={indent(row.depth)}
                >
                  <span className="flex min-w-0 flex-1 basis-full flex-col sm:basis-0">
                    <span className="truncate font-mono text-[12px]" title={row.r.path}>
                      {row.name}
                    </span>
                    <span className="truncate text-[12px] text-ink-2" title={row.r.reason}>
                      {row.r.reason}
                    </span>
                  </span>
                  {row.r.status === "orphaned" && (
                    <span className="flex shrink-0 items-center gap-1 text-[12px] text-warn">
                      <Icon name="warning" size={13} />
                      {t("Orphaned")}
                    </span>
                  )}
                  <span className="flex max-w-[180px] min-w-0 shrink-0 text-[12px]">
                    <Party agents={data.agents} id={row.r.owner} />
                  </span>
                  <time
                    dateTime={row.r.createdAt}
                    title={new Date(row.r.createdAt).toLocaleString(LOCALE)}
                    className="shrink-0 text-[11px] text-ink-2 tabular-nums sm:w-24 sm:text-right"
                  >
                    {relativeTime(row.r.createdAt, now)}
                  </time>
                  <button
                    type="button"
                    className="btn-ghost shrink-0"
                    aria-label={t("Release {path} in {project}", {
                      path: relPath(row.r),
                      project: label(root),
                    })}
                    disabled={action.isPending}
                    onClick={() => setReleasing(row.r)}
                  >
                    {t("Release")}
                  </button>
                </li>
              ),
            )}
          </ul>
        </section>
      ))}
      {action.isError && <ErrorState error={action.error} />}
      {audit.length > 0 && (
        <details className="group">
          <summary className="flex h-7 cursor-pointer list-none items-center gap-1.5 text-[12px] font-semibold text-ink-2">
            <span className="grid transition-transform group-open:rotate-90">
              <Icon name="chevron" size={14} />
            </span>
            {t("History")}
            <span className="font-normal text-[11px] tabular-nums">{audit.length}</span>
          </summary>
          <ul aria-label={t("Release history")} className="flex flex-col pl-5">
            {audit.map((e) => (
              <li
                key={`${e.at}:${e.path}`}
                className="flex h-7 min-w-0 items-center gap-2 text-[12px] text-ink-2"
              >
                <time
                  dateTime={e.at}
                  title={new Date(e.at).toLocaleString(LOCALE)}
                  className="w-24 shrink-0 text-[11px] tabular-nums"
                >
                  {relativeTime(e.at, now)}
                </time>
                <span className="shrink-0 text-ink">{partyName(data.agents, e.actor)}</span>
                {t("released")}
                <span className="min-w-0 truncate font-mono" title={e.path}>
                  {shortPath(e.path)}
                </span>
                {e.owner !== e.actor && (
                  <span className="shrink-0">
                    {t("held by {name}", { name: partyName(data.agents, e.owner) })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      <details className="rounded-md border border-line p-4">
        <summary className="cursor-pointer font-medium">{t("Reserve files for myself")}</summary>
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            action.mutate({
              path: "/reservations",
              body: {
                location: f.get("location"),
                paths: String(f.get("paths"))
                  .split("\n")
                  .map((p) => p.trim())
                  .filter(Boolean),
                reason: f.get("reason"),
              },
            });
          }}
        >
          <label className="block">
            {t("Project")}
            <select name="location" required className={`${field} mt-1`}>
              {terminals.data?.locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            {t("Relative paths · one per line")}
            <textarea
              name="paths"
              required
              rows={3}
              className={`${field} mt-1`}
              placeholder="src/example.ts"
            />
          </label>
          <label className="block">
            {t("Reason")}
            <input name="reason" required maxLength={500} className={`${field} mt-1`} />
          </label>
          <button type="submit" className="btn" disabled={action.isPending}>
            {t("Reserve files")}
          </button>
        </form>
      </details>
      {releasing && (
        <ConfirmDialog
          title={t("Release")}
          body={t("Release the reservation on {path}?", { path: releasing.path })}
          confirmLabel={t("Release")}
          danger
          onConfirm={() =>
            action.mutate({ path: `/reservations/${releasing.id}`, method: "DELETE" })
          }
          onClose={() => setReleasing(null)}
        />
      )}
    </div>
  );
}
