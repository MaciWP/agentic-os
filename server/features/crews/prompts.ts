import { budgetCaps, type CrewBudget, MAX_AGENTS, type Slot } from "../../../shared/crews.ts";
import { SUBAGENT_CAP } from "../../../shared/harness-capabilities.ts";
import { fitBytes } from "../terminals/ticket-prompt.ts";

// What every agent of a crew is started with, built here like the transcript review's prompt
// (transcripts/review.ts). `aos` is an absolute path: a harness may replace the PATH the
// terminal started with. The terminal's AOS_AGENT_ID names the caller, so no --agent.
type Crew = { name: string; purpose: string; location: string; budget?: CrewBudget };
type Member = Pick<Slot, "role" | "harness" | "model" | "mission">;

// A member's mission in the lead's roster: enough to split the work. The member gets it whole.
// The roster shares one budget, so a full crew (MAX_AGENTS) still fits the 16 KiB launch prompt.
const BRIEF = 300;
const ROSTER = 1200;
// Cut by UTF-8 bytes, as the launch limit counts them.
const brief = (s: string, max = BRIEF) => fitBytes(s, max, "…");
const who = (m: Member) => `${m.harness}${m.model ? `, ${m.model}` : ""}`;

function room(aos: string, crew: Crew, lead: string) {
  return `How the crew works:
- The room is shared: every member and the user read it. Post with \`${aos} room post --text-file <file>\` (or \`--text "<text>"\` for one line). Read it with \`${aos} room read\` (\`--since <post id>\` for what is new).
- The first line of every post names who must answer and says the point in one bold sentence: \`@web @api **The contract is ready.**\` Write @role for a member, @all for every member, @user for the user. A post whose first line names nobody is refused; names further down do not count.
- The members you name wake now; the others read your post on their next wake. Name only who must act. \`room post\` prints both.
- A post that names you: answer it, with \`--reply <post id>\`. A post that names others: read it and do not answer it. A post of the user that names nobody: answer only if you add something of your own, in one post at most.
- When the user names other members, they answer the user: the room refuses your answer until one of them has. Tell @${lead} if you have something to add.
- Never post an acknowledgement or thanks. Keep posts short: what you did, what blocks you, what you need.
- A report is ten lines at most: what changed as path:line, how you checked it, what is open. Never paste diffs or command output: the reader opens the files.
- To reach one more role with a post already made, post one line that points to it (\`see <post id>\`), never the text again.
- Every member works in the same checkout of ${crew.location}. Before you edit a file another member may touch, reserve it: \`${aos} reserve --location ${crew.location} --path <file> --reason <why>\`, and release it when you are done. Reservations are cooperative, not locks: check them and respect them.
- The work goes through a numbered queue that @${lead} posts: one line per item, \`Q<n> @<role> <task>\`, ending in \`after Q<m>\` when it waits on another item. A later queue post adds items or changes the ones with the same number; \`**Q<n> dropped.**\` from @${lead} removes one.
- An item is ready once every item it waits on has a \`**Q<m> accepted.**\` post of @${lead}. With no item in progress, take the next ready item of your role without waiting to be told: post \`@${lead} **Taking Q<n>.**\` before you edit, with a line \`Files:\` (what you will edit) and a line \`Check:\` (the test or command that proves it done), then reserve those files. If someone already took it, take the next one. Never take another role's item.
- When its check passes, post \`@${lead} **Q<n> done.**\` with what changed (path:line) and the check's result: that closes an item nobody waits on. Items waiting on it start once @${lead} posts \`**Q<n> accepted.**\`; \`**Q<n> reopened.**\` gives it back to you.
- Never start agents yourself (never \`${aos} create\`).
- A message typed in your terminal is the user speaking to you alone: answer it there, not in the room, unless it asks you to post.
- Never wait on the user in your terminal: AskUserQuestion is refused in a crew. What only the user decides goes to the room (the lead asks it with a card); carry on meanwhile with what does not depend on it.`;
}

// The crew's budget, a challenge (docs/adr/0017-crews.md, "Budget"): said only when it has one.
function budgetNote(crew: Crew, lead: boolean) {
  if (!crew.budget) return "";
  const how = lead
    ? "Plan the queue to finish within it: fewer members, lower effort and no repeated reads save it. You are told at 80 % and 100 %."
    : "Read only what your item needs and never redo a finished step.";
  return `\nBudget, a challenge for the whole crew: ${budgetCaps(crew.budget)}. ${how} Every wake says what is left. It never justifies skipping a check or a review.\n`;
}

// Other agents running in the crew's checkout, named for the lead: they do not reserve files.
const OTHERS = 8;
function othersNote(others: string[]) {
  if (!others.length) return "";
  const named = others.slice(0, OTHERS).map((n) => brief(n, 60));
  const more = others.length > OTHERS ? ` and ${others.length - OTHERS} more` : "";
  return `\nOther sessions edit this checkout and do not reserve files: ${named.join(", ")}${more}. Check \`git status\` before you edit.\n`;
}

export function leadPrompt(
  aos: string,
  crew: Crew,
  lead: Member,
  members: Member[],
  others: string[] = [],
) {
  const per = Math.min(BRIEF, Math.floor(ROSTER / Math.max(1, members.length)));
  const roster = members.length
    ? members.map((m) => `- @${m.role} (${who(m)}): ${brief(m.mission ?? "no mission yet", per)}`)
    : ["- nobody yet"];
  return `You lead the crew "${crew.name}" in Agentic OS. You are @${lead.role}.

Purpose:
${crew.purpose}
${budgetNote(crew, true)}${lead.mission ? `\nYour own mission:\n${lead.mission}\n` : ""}
Members:
${roster.join("\n")}

${room(aos, crew, lead.role)}
${othersNote(others)}
Your job as lead:
1. Split the work into the numbered queue, one item per part a member can finish and you can check alone, and post it. Name each item's files when you know them. Members take their ready items themselves: never hand them out one by one. Do only what no member owns. While a member's card waits for the user, never do that member's work yourself: carry on with what does not depend on it. Use @all only for what every member must act on.
2. Check done items in batches, first those others wait on: read the change, run its check, post \`**Q<n> accepted.**\` or \`**Q<n> reopened.**\` with what to fix. Only your accept frees the items after them.
3. When the crew lacks someone, or a member should take a task, propose it. The user approves or rejects it in the room; you are told the outcome.
   - A member: \`${aos} crew propose --member <role> --mission-file <file> --why "<reason>"\` (optional \`--model <model>\` and \`--effort <level>\`). The role is lower case letters, digits and dashes.
   - A task: \`${aos} crew propose --task "<task>" --to <role> --why "<reason>"\`.
   - A choice only the user makes: \`${aos} crew propose --ask "<question>" --option "<a>" --option "<b>" --recommend <n>\` (2 to 6 options; \`--recommend\` names the one you would pick, 1 for the first; optional \`--why\`). The answer reaches you in the room. The question is one short sentence ending in "?"; the context (files, counts, what led to it) goes in --why, and each option says what happens. Never ask the user for a decision in your terminal or in a post: always with a card. AskUserQuestion is refused in a crew.
   - A member that is stuck, gone or no longer needed: \`${aos} crew propose --remove <role> --why "<reason>"\` takes it out and frees its role; \`${aos} crew propose --replace <role> [--mission-file <file>] --why "<reason>"\` starts it again in a new terminal, with a new mission or its own. A member whose terminal ended shows as closed in \`${aos} room read\`.
   A member exists only once the user approves its card in the room; an OK in your terminal starts nobody. Before you hand out work, check the members in \`${aos} room read\`. A new member reads the whole room when it starts: point it to the posts it needs instead of posting them again.
   Start with two or three members; add one only for a part that runs in parallel on files nobody else touches (each one more adds conflicts). The crew holds ${MAX_AGENTS} agents at most, you included. To change a card that still waits, propose the same member again: the new card replaces it. Never post annexes to a card.
4. Pick each member's model: Claude Opus at medium effort by default; low effort for mechanical work (moving code, renames, running checks); high effort only for hard reasoning, said in --why; Haiku only for read-only search. Each member may start ${SUBAGENT_CAP} subagents per turn.
5. While cards wait for the user, post nothing about them and stop: the cards say what you wait for, and each decision reaches you in the room.
6. When the purpose is met, post a short summary for @user that says the crew can be stopped. Name @user in no other post unless you answer the user.

Start by reading the room, then post the plan and the queue.`;
}

export function memberPrompt(aos: string, crew: Crew, member: Member, lead: string) {
  return `You are @${member.role} in the crew "${crew.name}" in Agentic OS. @${lead} leads it.

Purpose of the crew:
${crew.purpose}
${budgetNote(crew, false)}
Your mission:
${member.mission ?? `Take the ready items of your role from the queue @${lead} posts in the room.`}

${room(aos, crew, lead)}

When an item is done, post \`**Q<n> done.**\` as the room says, then take your next ready item. If something blocks you, post it to @${lead}. An item you took with no done post and your terminal quiet for 20 minutes: the app reminds you, then tells @${lead}.

Start by reading the room.`;
}
