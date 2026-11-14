import { createHash } from "node:crypto";
import { join } from "node:path";
import { LANGUAGE_NAME, type Language } from "../../../shared/language.ts";
import { type MailAccount, SORT_PROMPT, sortPromptId } from "../../../shared/mail-sort.ts";
import { log } from "../../log.ts";
import { MemoryError, type MemoryStore } from "../memory/store.ts";

// The saved prompts "Sort" launches from each Home column. The agent reads through `aos mail`
// and proposes; the user reviews and applies in Home. Paths are absolute: the agent starts in
// the scratch folder. It writes what the user reads in the configured language.

// Both accounts' goal (the user's call for work, 2026-11-04): an inbox holding only what needs
// the user, everything kept filed, and no mail without value.
const personalRules = (
  aos: string,
  lang: string,
) => `The goal: the inbox holds only what still needs the user; everything worth keeping is filed under a label; mail without value goes to the trash. Decide every mail, in this order:
1. Leave it in the inbox (do not propose it) only when it needs a reply or an action from the user, it is starred, or it is unread and from the last two days.
2. Trash mail without value: advertising, promotions and offers, newsletters, social network notifications, automatic alerts and codes already past (verification, login, shipping of delivered orders, expired reminders), and spam or phishing. The profile's \`trash\` senders and mostly unread PROMOTIONS \`senders\` are clear cases.
3. Never trash mail from someone the user writes to (\`correspondents\`), nor what a person may need later: invoices, receipts, bank, tax, insurance, health, contracts, warranties, bookings and tickets, official letters. File those.
4. File what is kept under the user's label for that sender, domain or kind. When several mails share a kind that no label fits (trips, bank, orders, home, a club), propose a new label: moves with \`"newFolder": true\` to one short ${lang} name, the same for all of them.
5. Propose \`"op":"archive"\` (no folder) for inbox mail worth keeping that fits no label and no new one.
Then sort older mail by the same rules: run \`${aos} mail outside personal\`, mail out of the inbox under no label, and again with \`--page <next>\` up to four pages, while the proposal stays under 500 mails (a filed reorganization below may hold up to 5000). It cannot be archived again: it is filed, trashed, or left where it is. Put everything in the same file.
Only when the user asks to reorganize mail already filed: \`--filed\` reads all mail out of the inbox with the labels on each, and \`${aos} mail size personal\` counts threads per label exactly and the whole mailbox (trash and spam included). A move takes a mail out of the other labels that read saw on it.
`;

// Work mail: tool notifications go unless they name the user; nothing is archived under no
// folder, and only the user creates folders (in Outlook).
const workRules = (
  aos: string,
) => `The goal: the inbox holds only what still needs the user; everything worth keeping is filed in a folder; mail without value goes to the trash (Deleted Items, never deleted for good). Decide every mail, in this order:
1. Leave it in the inbox (do not propose it) only when it needs a reply or an action from the user, it names the user (a mention, an assignment, a direct question, a request to sign or complete something), it is flagged, or it is unread and from the last two days.
2. Trash mail without value: advertising, newsletters and webinars, daily and weekly digests, tool notifications whose content lives in the tool (Confluence, Jira, GitHub, Figma, Teams, calendar replies) unless they name the user, automatic alerts already resolved, and spam or phishing.
3. Never trash what a person may need later: mail a colleague or a client wrote, invoices and receipts, contracts, payroll and HR documents, licences, codes and access alerts. File those, or leave them when no folder fits.
4. File what is kept in the user's folder for that sender, domain, client, project or kind. Folders are only the ones the profile lists: you cannot create one. When several mails share a kind that no folder fits, leave them and tell the user which folder to create in Outlook.
Only when the user asks to reorganize mail already filed: \`${aos} mail outside work\` reads every mail in the user's folders, with its folder in \`labels\`; a move takes it out of that folder, and the same rules apply. Leave sync-conflict and other folders Outlook keeps for itself alone.
`;

export function sortPromptBody(
  account: MailAccount,
  appRoot: string,
  language: Language = "en",
): string {
  const lang = LANGUAGE_NAME[language];
  const aos = `"${join(appRoot, "bin", "aos")}"`;
  const work = account === "work";
  const where = work
    ? "every folder with its exact `path`, its `role` and its most frequent senders. Only folders with role null are targets"
    : "the user's labels with their frequent senders, the senders they bin (`trash`), the people they write to (`correspondents`) and each sender's unread share. Labels are targets by their exact `name`";
  return `---
name: ${SORT_PROMPT[account]}
description: ${work ? "Leaves the Outlook inbox clean: files what is worth keeping and bins the rest" : "Leaves the Gmail inbox clean: files what is worth keeping and bins the rest"}
bar: false
---
You sort the user's ${work ? "work inbox (Outlook)" : "personal inbox (Gmail)"} by proposing, never by moving. You cannot apply anything: the user reviews your proposal in Home and confirms it in a dialog on their Mac.

1. Run \`${aos} mail profile ${account}\`: ${where}.
2. Run \`${aos} mail inbox ${account}\`: the inbox, newest first. Each mail's \`id\` is the one to propose.
3. Run \`${aos} mail decisions ${account}\`: what the user did with your past proposals, by sender (\`from\`, as the inbox shows it), \`op\` and \`folder\`: \`kept\` they applied it, \`skipped\` they unticked it. Never propose again what they unticked twice or more and never kept; follow what they kept.

${work ? workRules(aos) : personalRules(aos, lang)}
Write the proposal to a JSON file, \`{"items":[{"id":"…","op":"move","folder":"…","reason":"…"}]}\` (a trash${work ? "" : " or an archive"} has no folder), with each reason in ${lang} and under 12 words, and send it with \`${aos} mail propose ${account} --input-file <file>\`. If the server lists problems, fix those items and send it again; a new proposal replaces the last one.

Then tell the user, in ${lang}, how many mails you proposed for each ${work ? "folder and for the trash" : "label and for the trash"}, and that they review and apply it in Home, column ${work ? "Work" : "Personal"}. Change nothing else.
`;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const SEEDED = /^seeded: ([0-9a-f]{16})\n/m;

// The prompt as seeded: its front matter names the hash of the rest of its text.
const stamped = (body: string) => body.replace("\n---\n", `\nseeded: ${digest(body)}\n---\n`);

// A seeded prompt whose text still matches its own hash: the user never edited it.
const untouched = (text: string) => {
  const seeded = text.match(SEEDED)?.[1];
  return seeded !== undefined && digest(text.replace(SEEDED, "")) === seeded;
};

// Written when the prompts folder lacks them, and rewritten when this code changes them unless
// the user edited theirs in Docs. Deleting one brings it back on the next start.
export async function seedSortPrompts(
  memory: Pick<MemoryStore, "create" | "get" | "update">,
  appRoot: string,
  language: Language = "en",
): Promise<void> {
  for (const account of ["work", "personal"] as const) {
    const body = stamped(sortPromptBody(account, appRoot, language));
    try {
      await memory.create("prompts", SORT_PROMPT[account], body);
      continue;
    } catch (err) {
      if (!(err instanceof MemoryError) || err.status !== 409) throw err;
    }
    const doc = await memory.get(sortPromptId(account));
    if (doc.body === body) continue;
    if (untouched(doc.body)) await memory.update(doc.id, body, doc.mtime);
    else log("mail").info("kept the user's own sort prompt", { prompt: SORT_PROMPT[account] });
  }
}
