import type { Database } from "bun:sqlite";
import { z } from "zod";
import type {
  ItemResult,
  MailAccount,
  NewProposal,
  Proposal,
  ProposalItem,
} from "../../../shared/mail-sort.ts";
import type { FileCopy } from "../../json-file.ts";
import { log } from "../../log.ts";
import { ProviderError } from "../../provider-error.ts";
import { type FiledThread, mapLimit } from "../google/client.ts";
import { GoogleReconnect, grantedScopes, MODIFY_SCOPE } from "../google/oauth.ts";
import type { GoogleReads } from "../google/routes.ts";
import type { MacBatchItem } from "../mac/outlook.ts";
import type { MacReads } from "../mac/routes.ts";
import { MacError } from "../mac/run.ts";
import { MailSortError, type ProposalStore } from "./store.ts";

// The mail categorizer's write side (plan phase 6, ADR 0002). An agent proposes; the server
// checks every mail and folder against its own read of the account; only the user's click in
// AgenticMac's native dialog applies, for both accounts. Moves and trash only: never a send,
// never a delete for good. Each mail sorted is logged without its body.

// The labels on a mail read outside the inbox, so a move to the one it is under is refused.
const Seen = z.object({
  from: z.string(),
  subject: z.string().nullable(),
  labels: z.array(z.string()).optional(),
  // The user wrote in it: correspondence, never trashed.
  sent: z.boolean().optional(),
});
type Seen = z.infer<typeof Seen>;
// What the reads of all filed mail left, kept on disk: the proposals that sort it come hours
// later, often after a restart, and reading it again takes an hour of quota.
export const FiledSeen = z.record(z.string(), Seen);
export type OutsidePage = { threads: FiledThread[]; next: string | null; total: number };
export type MailSize = { threads: number; labels: { name: string; threads: number }[] };

// One account as the categorizer sees it.
export type Side = {
  // How the agent names a mail of this account, for its error messages.
  ids: string;
  inbox: (fresh: boolean) => Promise<Map<string, Seen>>;
  // Where a mail may be moved: the user's own folders or labels, by path or name.
  folders: () => Promise<string[]>;
  // It can archive under no folder (Gmail), and create the folders a proposal names as new.
  archive: boolean;
  newFolder: boolean;
  // Mail out of the inbox under no folder (or, `filed`, all of it), a page at a time, and all
  // it has read of each since its last first page: what a proposal may name besides the inbox.
  // Outlook has no mail under no folder: it reads all filed mail at once. `size` counts the
  // mailbox and each folder exactly (Gmail only).
  outside?: {
    read: (page?: string, filed?: boolean) => Promise<OutsidePage>;
    seen: () => Map<string, Seen>;
    size?: () => Promise<MailSize>;
  };
  // Shows the batch in the native dialog and applies it once the user clicks: a result per
  // mail. A "no" is MacError "cancelled", and nothing changed. A side that applies in batches
  // passes what it has done after each one to `saved`.
  apply: (
    items: ProposalItem[],
    saved?: (done: Map<string, ItemResult>) => void,
  ) => Promise<Map<string, ItemResult>>;
  // The inbox changed: the next read goes to the account.
  changed: () => void;
};

// An Outlook mail sits in one folder: the one a move or a trash leaves (`drop`) is where it is
// read.
const batch = (items: ProposalItem[]): MacBatchItem[] =>
  items.map((i) => ({
    messageId: i.id,
    op: i.op === "trash" ? "trash" : "move",
    folder: i.folder ?? "",
    ...(i.outside && i.drop[0] && { source: i.drop[0] }),
  }));

// What the dialog shows for Gmail, which only asks: an archive, a new label and a mail taken
// out of its other labels read as such.
const shown = (items: ProposalItem[]): MacBatchItem[] =>
  items.map((i) =>
    i.op === "trash"
      ? { messageId: i.id, op: "trash", folder: "" }
      : {
          messageId: i.id,
          op: "move",
          folder:
            i.op === "archive"
              ? "Archive (remove from inbox)"
              : `${i.folder}${i.newFolder ? " (new folder)" : ""}${i.drop.length > 0 ? " (out of its other labels)" : ""}`,
        },
  );

// "A/B/C" → ["A", "A/B"]: the labels Gmail nests it under.
export const ancestors = (path: string) =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, i, parts) => parts.slice(0, i + 1).join("/"));
const depth = (path: string) => path.split("/").length;

// How many Gmail moves run between two saves of a long apply.
export const APPLY_BATCH = 500;

const OUTLOOK_RESULTS = new Set<ItemResult>(["ok", "not_found", "no_folder"]);

export function outlookSide(reads: MacReads): Side {
  const inbox = async (fresh: boolean) =>
    new Map(
      (await reads.inbox.get({ fresh })).messages.map((m) => [
        m.messageId,
        { from: m.from, subject: m.subject },
      ]),
    );
  // ponytail: the last read of all filed mail lives in memory; a restart reads it again (about a
  // minute), keep it on disk like Gmail's if proposals start to outlive restarts.
  let filed = new Map<string, Seen>();
  return {
    ids: "Outlook mails are named by their messageId (from `aos mail inbox work` or `aos mail outside work`), never by id",
    inbox,
    archive: false,
    // A folder Mail creates in an Exchange account stays local, and Exchange puts back what
    // moves into it (tried 2026-11-04): the user creates folders in Outlook.
    newFolder: false,
    outside: {
      async read() {
        const [{ messages: all }, { folders }] = await Promise.all([
          reads.client.filed(),
          reads.folders.get(),
        ]);
        // The helper skips the special folders but not what Outlook nests under them: a folder
        // the user deleted sits under Deleted Items, and junk is not filed mail. Folders under
        // the inbox are the user's own and stay. A mail with no Message-ID cannot be named.
        const under = folders
          .filter((f) => f.role === "trash" || f.role === "junk")
          .map((f) => `${f.path}/`);
        const messages = all.filter(
          (m) => m.messageId !== "" && !under.some((p) => m.folder.startsWith(p)),
        );
        filed = new Map(
          messages.map((m) => [
            m.messageId,
            { from: m.from, subject: m.subject, labels: [m.folder] },
          ]),
        );
        const threads = messages.map((m) => ({
          id: m.messageId,
          subject: m.subject,
          from: m.from,
          at: m.at,
          snippet: "",
          messages: 1,
          unread: m.unread,
          starred: m.flagged,
          link: "",
          labels: [m.folder],
          // Unknown for Outlook: the helper reads no recipients, so "a reply of the user's,
          // never trash" rests on the prompt alone here.
          sent: false,
        }));
        return { threads, next: null, total: threads.length };
      },
      seen: () => filed,
    },
    folders: async () =>
      (await reads.folders.get()).folders.filter((f) => f.role === null).map((f) => f.path),
    async apply(items) {
      try {
        const results = new Map(
          (await reads.client.apply(batch(items))).map((r) => [
            r.messageId,
            OUTLOOK_RESULTS.has(r.result as ItemResult) ? (r.result as ItemResult) : "error",
          ]),
        );
        // The filed read follows what moved, so the next proposal finds each mail where it is.
        for (const i of items) {
          const seen = filed.get(i.id);
          if (!seen || results.get(i.id) !== "ok") continue;
          if (i.op === "trash" || i.folder === null) filed.delete(i.id);
          else filed.set(i.id, { ...seen, labels: [i.folder] });
        }
        return results;
      } catch (err) {
        if (!(err instanceof MacError && err.code === "timeout")) throw err;
        // The server's deadline (the dialog plus MOVE_MS a mail) ran out; the helper's own
        // 120 s cannot cut a running batch (a 995-mail apply took 440 s, 2026-11-15). What
        // left the inbox went somewhere; if nothing did, nothing was applied. Filed mail is not
        // read again: what became of it is unknown.
        const now = await inbox(true);
        if (items.every((i) => !i.outside && now.has(i.id))) throw err;
        return new Map(items.map((i) => [i.id, !i.outside && now.has(i.id) ? "error" : "unknown"]));
      }
    },
    // The profile lists the folders: a new one must show in the next read.
    changed: () => {
      reads.inbox.invalidate();
      reads.folders.invalidate();
    },
  };
}

const insufficient = (err: unknown) =>
  err instanceof ProviderError && err.status === 403 && err.reason === "insufficientPermissions";

export function gmailSide(
  reads: GoogleReads,
  confirm: (batch: MacBatchItem[]) => Promise<void>,
  db: Database,
  filedCopy: FileCopy<z.infer<typeof FiledSeen>> | null = null,
): Side {
  let outside = new Map<string, Seen>();
  // All filed mail read so far: never reset, so reading the first page again loses nothing.
  const filed = new Map(Object.entries(filedCopy?.read()?.value ?? {}));
  return {
    ids: "Gmail mails are named by their thread id",
    archive: true,
    newFolder: true,
    outside: {
      async read(page, all = false) {
        const read = await reads.client.outside(page, all);
        if (!page && !all) outside = new Map();
        const into = all ? filed : outside;
        for (const t of read.threads)
          into.set(t.id, { from: t.from, subject: t.subject, labels: t.labels, sent: t.sent });
        // Every page: a read that stops early must still survive a restart.
        if (all) filedCopy?.write(Object.fromEntries(filed));
        return read;
      },
      seen: () => new Map([...filed, ...outside]),
      size: () => reads.client.size(),
    },
    inbox: async (fresh) =>
      new Map(
        (await reads.inbox.get({ fresh })).threads.map((t) => [
          t.id,
          { from: t.from, subject: t.subject },
        ]),
      ),
    folders: async () => (await reads.client.labels()).map((l) => l.name),
    async apply(items, saved) {
      // Asked before the dialog, so the user never confirms what Google would refuse.
      if (!grantedScopes(db).includes(MODIFY_SCOPE))
        throw new GoogleReconnect("sorting Gmail needs the gmail.modify permission");
      await confirm(shown(items));
      const labels = new Map((await reads.client.labels()).map((l) => [l.name, l.id]));
      let refused = 0;
      // The new labels the user kept, before any move into them; one that fails leaves its
      // mail where it was. Each target's missing parents too, parents first: Gmail nests
      // "A/B" under "A" only while "A" exists.
      const made = new Set<string>();
      const wanted = items.flatMap((i) =>
        i.op !== "move" || !i.folder
          ? []
          : [...ancestors(i.folder), ...(i.newFolder ? [i.folder] : [])],
      );
      for (const name of [...new Set(wanted)].sort((a, b) => depth(a) - depth(b)))
        if (!labels.has(name))
          try {
            labels.set(name, await reads.client.createLabel(name));
            made.add(name);
          } catch (err) {
            if (insufficient(err)) refused++;
            log("mail").warn("could not create a Gmail label", { label: name, err });
          }
      // ponytail: 4 at a time inside the quota bucket (10 units each), about 10 minutes for 5000;
      // messages.batchModify when that is too slow. Saved every APPLY_BATCH so a crash loses
      // at most one batch.
      const done = new Map<string, ItemResult>();
      const one = async (item: ProposalItem): Promise<ItemResult> => {
        const labelId = item.folder === null ? undefined : labels.get(item.folder);
        if (item.op === "move" && !labelId) return "no_folder";
        // The other labels the read saw on a filed mail; one the user removed since is a no-op.
        // The target's parents always: a mail never stays on "A" once filed under "A/B", even
        // when the read predates the move that put it there.
        const names = [
          ...item.drop,
          ...(item.op === "move" && item.folder ? ancestors(item.folder) : []),
        ];
        const drop = [...new Set(names)].flatMap((name) => labels.get(name) ?? []);
        try {
          await reads.client.sortThread(
            item.id,
            item.op === "trash"
              ? { trash: true }
              : item.op === "archive"
                ? { archive: true }
                : { labelId: labelId as string, ...(drop.length > 0 && { drop }) },
          );
          return "ok";
        } catch (err) {
          if (insufficient(err)) refused++;
          return err instanceof ProviderError && err.status === 404 ? "not_found" : "error";
        }
      };
      for (let at = 0; at < items.length; at += APPLY_BATCH) {
        const part = items.slice(at, at + APPLY_BATCH);
        const results = await mapLimit(part, 4, one);
        for (const [i, item] of part.entries()) done.set(item.id, results[i] as ItemResult);
        // A scope Gmail refuses fails every batch alike: stop at the first.
        if (refused > 0 && ![...done.values()].includes("ok"))
          throw new GoogleReconnect("Gmail refused the move: reconnect Google with gmail.modify");
        if (at + APPLY_BATCH < items.length) {
          log("mail").info("applied a batch", { done: done.size, of: items.length });
          saved?.(done);
        }
      }
      if (made.size > 0) log("mail").info("created Gmail labels", { labels: [...made] });
      return done;
    },
    // The profile lists the labels: a new one must show in the next read.
    changed: () => {
      reads.inbox.invalidate();
      reads.profile.invalidate();
    },
  };
}

const MAX_PROBLEMS = 20;

export function mailSorter(store: ProposalStore, sides: Record<MailAccount, Side>) {
  // Proposals with a dialog open or a batch running: a second click waits for the first.
  const busy = new Set<number>();

  // Checks a proposal against the account the agent read (the same cached inbox and folders)
  // and keeps it pending; it replaces the account's previous one.
  async function propose(account: MailAccount, input: NewProposal): Promise<Proposal> {
    const side = sides[account];
    const [inbox, folders] = await Promise.all([side.inbox(false), side.folders()]);
    const outside = side.outside?.seen() ?? new Map<string, Seen>();
    const known = new Set(folders);
    const problems = input.items.flatMap((item, i) => [
      ...(inbox.has(item.id)
        ? []
        : !outside.has(item.id)
          ? [
              `items[${i}]: ${item.id} is not in the inbox${side.outside ? " nor read outside it" : ""}`,
            ]
          : item.op === "archive"
            ? [`items[${i}]: ${item.id} is already out of the inbox`]
            : []),
      ...(item.op === "trash" && !inbox.has(item.id) && outside.get(item.id)?.sent
        ? [`items[${i}]: ${item.id} holds a reply of the user's; file it, never trash it`]
        : []),
      ...(item.op === "move" && outside.get(item.id)?.labels?.join("\n") === item.folder
        ? [`items[${i}]: ${item.id} is already under "${item.folder}" alone`]
        : []),
      ...(item.op === "move" && !item.newFolder && !known.has(item.folder ?? "")
        ? [`items[${i}]: there is no folder "${item.folder}"; mark it newFolder to propose it`]
        : []),
      ...(item.newFolder && known.has(item.folder ?? "")
        ? [`items[${i}]: the folder "${item.folder}" exists; drop newFolder`]
        : []),
      ...(item.op === "archive" && !side.archive
        ? [`items[${i}]: this account takes no archive`]
        : []),
      ...(item.newFolder && !side.newFolder
        ? [`items[${i}]: this account takes no new folder`]
        : []),
    ]);
    if (problems.length > 0)
      throw new MailSortError(
        "bad_proposal",
        [
          `Nothing saved. ${side.ids}; folders are the exact paths \`aos mail profile\` lists.`,
          ...problems.slice(0, MAX_PROBLEMS),
          ...(problems.length > MAX_PROBLEMS
            ? [`…and ${problems.length - MAX_PROBLEMS} more`]
            : []),
        ].join("\n"),
      );
    // Checked after the reads, right before the replace: an apply may have started meanwhile.
    const last = store.pending(account);
    if (last && busy.has(last.id))
      throw new MailSortError("busy", `mail proposal ${last.id} is being applied`);
    return store.create(
      account,
      input.items.map((item) => {
        const seen = (inbox.get(item.id) ?? outside.get(item.id)) as Seen;
        return {
          id: item.id,
          op: item.op,
          folder: item.op === "move" ? (item.folder ?? null) : null,
          newFolder: item.newFolder === true,
          outside: !inbox.has(item.id),
          // A trash needs it too: Outlook finds a filed mail in the folder it sits in.
          drop: !inbox.has(item.id) ? (seen.labels ?? []).filter((l) => l !== item.folder) : [],
          reason: item.reason,
          from: seen.from,
          subject: seen.subject,
          result: null,
        };
      }),
    );
  }

  // Applies the mails the user kept ticked. Anything that left the inbox since is skipped as
  // "gone"; a cancelled dialog leaves the proposal pending.
  // `partial`: one group of it; what was not sent keeps waiting instead of reading as unticked,
  // and the proposal stays pending until nothing is left.
  async function apply(id: number, keep: string[], partial = false): Promise<Proposal> {
    const proposal = store.get(id);
    if (proposal.status !== "pending")
      throw new MailSortError("not_pending", `mail proposal ${id} is ${proposal.status}`);
    const kept = new Set(keep);
    const unknown = keep.filter((k) => !proposal.items.some((i) => i.id === k));
    if (unknown.length > 0)
      throw new MailSortError("bad_proposal", `not in proposal ${id}: ${unknown.join(", ")}`);
    if (busy.has(id)) throw new MailSortError("busy", `mail proposal ${id} is being applied`);
    busy.add(id);
    const side = sides[proposal.account];
    try {
      const inbox = await side.inbox(true);
      // Mail read outside the inbox is not checked again: Gmail says if it is gone.
      // One back in the inbox since is sorted as inbox mail: its labels stay, and the record
      // says so.
      const now = proposal.items.map((i) =>
        i.outside && inbox.has(i.id) && i.drop.length > 0 ? { ...i, drop: [] } : i,
      );
      // An apply cut short (a crash) saved what it had done: that is not sent again.
      const live = now.filter(
        (i) => i.result !== "ok" && kept.has(i.id) && (i.outside || inbox.has(i.id)),
      );
      const settled = (results: Map<string, ItemResult>, final: boolean) =>
        now.map((item) => ({
          ...item,
          result:
            item.result === "ok"
              ? ("ok" as const)
              : !kept.has(item.id)
                ? partial
                  ? item.result
                  : ("skipped" as const)
                : !item.outside && !inbox.has(item.id)
                  ? ("gone" as const)
                  : (results.get(item.id) ?? (final ? ("error" as const) : null)),
        }));
      const results =
        live.length > 0
          ? await side.apply(live, (done) => store.save(id, settled(done, false)))
          : new Map<string, ItemResult>();
      const items = settled(results, true);
      for (const item of items)
        if (kept.has(item.id))
          log("mail").info("sorted", {
            account: proposal.account,
            mail: item.id,
            op: item.op,
            folder: item.folder,
            ...(item.op === "move" && item.drop.length > 0 && { dropped: item.drop }),
            result: item.result,
          });
      side.changed();
      if (partial && items.some((i) => i.result === null)) {
        store.save(id, items);
        return store.get(id);
      }
      return store.finish(id, items);
    } finally {
      busy.delete(id);
    }
  }

  // A page of the account's mail outside the inbox, which the next proposal may name.
  const outsideOf = (account: MailAccount) => {
    const outside = sides[account].outside;
    if (!outside)
      throw new MailSortError("not_found", "this account is not read outside the inbox");
    return outside;
  };
  const outsidePage = (account: MailAccount, page?: string, filed = false) =>
    outsideOf(account).read(page, filed);
  const size = async (account: MailAccount) => {
    const count = outsideOf(account).size;
    if (!count) throw new MailSortError("not_found", "only Gmail counts its mailbox");
    return count();
  };

  // A proposal being applied is never discarded under it.
  function discard(id: number): Proposal {
    if (busy.has(id)) throw new MailSortError("busy", `mail proposal ${id} is being applied`);
    return store.discard(id);
  }

  return { propose, apply, discard, outside: outsidePage, size };
}
