import { cn } from "cn";
import { type KeyboardEventHandler, type ReactNode, useEffect, useRef, useState } from "react";
import { utf8Bytes } from "../../../shared/coordination.ts";
import { approveAgain, MAX_AGENTS, rolesOf } from "../../../shared/crews.ts";
import { relativeTime } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { InlineError } from "../../ui.tsx";
import { digitKeys, OPTION } from "../terminals/ask-panel.tsx";
import { SizeEdge, useKeptSize } from "../terminals/deck-rail.tsx";
import { AGENTS, agentOf, LEAD_CHOICE, suggestedAgent } from "./agents.ts";
import { Body, focusOn, postId, rowId, TARGET } from "./feed.tsx";
import { profile, RoleChip } from "./members.tsx";
import { type CrewView, type RoomPostView, useCrewActions } from "./queries.ts";
import { arm, armedButton, roomSizes, setCardDraft, useArmed, useCardDrafts } from "./selection.ts";

// What waits on the user, above the chat: cards to approve, questions to answer and posts to
// reply to, one row each.

type Picks = Record<string, string>;
// The agent a member card starts on: the user's pick, else the lead's suggestion.
const pickOf = (post: RoomPostView, picks: Picks) =>
  picks[post.id] ??
  (post.proposal?.kind === "member"
    ? suggestedAgent(post.proposal.model, post.proposal.effort)
    : "claude::");
// What the decision sends for a pick. No harness: the server runs Claude on the lead's model
// and effort.
const choice = (agent: string) => (agent === LEAD_CHOICE ? {} : agentOf(agent));
const agentLabel = (post: RoomPostView, agent: string) => {
  const p = post.proposal;
  if (agent === LEAD_CHOICE && p?.kind === "member")
    return profile({ harness: "claude", model: p.model, effort: p.effort });
  return AGENTS.find((a) => a.id === agent)?.label ?? agent;
};
// The user's edit of a card's mission or task, sent only when it differs from the lead's.
type Edits = Record<string, string>;
export const editOf = (post: RoomPostView, edit: string | undefined) => {
  const p = post.proposal;
  const text = edit?.trim();
  if (!text || !p) return {};
  if (p.kind === "member") return text === p.mission.trim() ? {} : { mission: text };
  if (p.kind === "task") return text === p.text.trim() ? {} : { text };
  return {};
};
export const waitingMember = (p: RoomPostView) =>
  p.proposal?.kind === "member" && !p.decision && !p.replacedBy;

// Every member card that waits, approved in order with the agent each card shows. Two presses,
// the second naming what starts; it stops at the first member that does not start.
export const cardRole = (c: RoomPostView) => (c.proposal?.kind === "member" ? c.proposal.role : "");

// Approves the cards one after another and stops at the first that does not start, saying which
// (null: all started). The cards after it keep waiting.
export async function approveInOrder(
  cards: RoomPostView[],
  approve: (c: RoomPostView) => Promise<Pick<RoomPostView, "decision">>,
): Promise<string | null> {
  for (const c of cards) {
    try {
      const done = await approve(c);
      if (done.decision?.error)
        return tx("@{role} did not start: {error}. The others still wait.", {
          role: cardRole(c),
          error: done.decision.error,
        });
    } catch (err) {
      return `@${cardRole(c)}: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return null;
}

function ApproveAll({
  crew,
  cards: waitingCards,
  picks,
  edits,
  onAct,
}: {
  crew: CrewView;
  cards: RoomPostView[];
  picks: Picks;
  edits: Edits;
  // Told the last card of the run, so the focus lands after it once the run empties the panel.
  onAct: (post: string) => void;
}) {
  const act = useCrewActions(crew.id);
  // Armed by a press here or by "/approve-all" in the box.
  const sure = useArmed(crew.id) === "approve";
  const setSure = (on: boolean) => arm(crew.id, on ? "approve" : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only as many as the crew has room for, in order; the rest stay on their cards.
  const cards = waitingCards.slice(0, Math.max(0, MAX_AGENTS - crew.members.length));
  const left = waitingCards.length - cards.length;
  const run = async () => {
    const last = cards.at(-1);
    if (last) onAct(last.id);
    setBusy(true);
    setError(null);
    setError(
      await approveInOrder(cards, (c) =>
        act.decide.mutateAsync({
          post: c.id,
          state: "approved",
          ...choice(pickOf(c, picks)),
          ...editOf(c, edits[c.id]),
        }),
      ),
    );
    setBusy(false);
    setSure(false);
  };
  // Each approval refetches the room and takes its card off the list: the button stays until
  // the run ends, so "Starting…" holds.
  if (cards.length < 2 && !busy) return error ? <InlineError>{error}</InlineError> : null;
  // An edit the server would refuse would stop the run halfway: it waits on its card instead.
  const tooLong = cards.some((c) => editTooLong(edits[c.id] ?? ""));
  const plan = cards
    .map((c) => {
      const edited = Object.keys(editOf(c, edits[c.id])).length > 0;
      const on = tx("@{role} on {agent}", {
        role: cardRole(c),
        agent: agentLabel(c, pickOf(c, picks)),
      });
      return edited ? `${on} ${tx("(edited)")}` : on;
    })
    .join(", ");
  return (
    <>
      <button
        id={armedButton(crew.id, "approve")}
        type="button"
        className={cn(
          "h-auto min-h-6 py-0.5 text-left text-xs",
          sure ? "btn btn-primary" : "btn-ghost",
        )}
        disabled={busy || tooLong}
        title={
          tooLong
            ? tx("An edited card is over 4 KB: shorten it or approve the others one by one")
            : undefined
        }
        onClick={(e) => {
          if (sure) return void run();
          e.currentTarget.focus();
          setSure(true);
        }}
        onBlur={() => !busy && setSure(false)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !sure) return;
          e.stopPropagation();
          setSure(false);
        }}
      >
        {busy
          ? tx("Starting…")
          : sure
            ? tx("Start {plan}?", { plan })
            : tx("Approve all ({n})", { n: cards.length })}
      </button>
      {left > 0 && (
        <span className="text-ink-2">
          {tx("The crew has room for {n}, so the last {left} stay", { n: cards.length, left })}
        </span>
      )}
      {error && <InlineError>{error}</InlineError>}
    </>
  );
}

// Everything that waits on the user, above the chat: what `waiting` counts, one row each, so the
// count in the header, the Deck and the alert is the number of rows here.
export function Waiting({
  crew,
  items,
  onReply,
}: {
  crew: CrewView;
  items: RoomPostView[];
  onReply: (post: RoomPostView) => void;
}) {
  // The agent picked and the edit made on each card, read here so "Approve all" starts what each
  // card shows; kept in a store so a Deck switch keeps them.
  const drafts = useCardDrafts();
  const picks: Picks = {};
  const edits: Edits = {};
  for (const [post, d] of Object.entries(drafts)) {
    if (d.agent) picks[post] = d.agent;
    if (d.edit !== undefined) edits[post] = d.edit;
  }
  // A row the user decides here leaves the panel and would drop the focus to the page: it goes
  // to the next row instead, or to the card's line in the chat when none is left. Only a row
  // decided here (`acted`; Approve all names its last card), and only while the focus is lost or
  // still in the panel, so a card decided elsewhere never moves it.
  const acted = useRef<string | null>(null);
  const box = useRef<HTMLElement>(null);
  const before = useRef<string[]>([]);
  const wrap = useRef<HTMLDivElement>(null);
  // Its height can be dragged by its bottom edge, up to 85 % of the room.
  const [height, setHeight, keepHeight] = useKeptSize(roomSizes, "waiting");
  useEffect(() => {
    const ids = items.map((p) => p.id);
    const gone = acted.current;
    if (gone && !ids.includes(gone)) {
      acted.current = null;
      const at = document.activeElement;
      if (at === document.body || box.current?.contains(at)) {
        const old = before.current;
        const i = old.indexOf(gone);
        const next =
          old.slice(i + 1).find((id) => ids.includes(id)) ??
          old
            .slice(0, i)
            .reverse()
            .find((id) => ids.includes(id));
        focusOn(next ? rowId(next) : postId(gone));
      }
    }
    before.current = ids;
  });
  if (crew.status === "stopped" || items.length === 0) return null;
  const head = `room-waiting-${crew.id}`;
  const room = () => wrap.current?.parentElement?.getBoundingClientRect().height ?? 800;
  return (
    // It gives way before the composer: a height kept in a taller room still leaves 10rem.
    <div
      ref={wrap}
      className={cn("relative flex min-h-20 flex-col", height === null && "max-h-[min(60%,32rem)]")}
      style={height !== null ? { maxHeight: "calc(100% - 10rem)" } : undefined}
    >
      <section
        ref={box}
        id={`${head}-box`}
        aria-labelledby={head}
        className={cn("min-h-0 overflow-y-auto border-b border-line px-3 py-2 text-xs")}
        style={height !== null ? { height } : undefined}
      >
        <div className="mx-auto w-full max-w-[120ch]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 id={head} className="font-semibold">
              {tx("Waiting for you ({n})", { n: items.length })}
            </h3>
            <ApproveAll
              crew={crew}
              cards={items.filter(waitingMember)}
              picks={picks}
              edits={edits}
              onAct={(id) => {
                acted.current = id;
              }}
            />
            <ClearAll
              crew={crew}
              posts={items.filter((p) => !p.proposal).map((p) => p.id)}
              onAct={() => {
                acted.current = items.filter((p) => !p.proposal).at(-1)?.id ?? null;
              }}
            />
          </div>
          <ol className="mt-1.5 flex flex-col gap-1.5">
            {items.map((p) => (
              <li key={p.id}>
                {p.proposal?.kind === "ask" ? (
                  <Ask post={p} crew={crew} onAct={() => (acted.current = p.id)} />
                ) : p.proposal ? (
                  <Proposal
                    post={p}
                    crew={crew}
                    agent={pickOf(p, picks)}
                    setAgent={(agent) => setCardDraft(p.id, { agent })}
                    edit={edits[p.id]}
                    setEdit={(edit) => setCardDraft(p.id, { edit })}
                    onAct={() => (acted.current = p.id)}
                  />
                ) : (
                  <ToUser
                    post={p}
                    crew={crew}
                    onReply={onReply}
                    onAct={() => (acted.current = p.id)}
                  />
                )}
              </li>
            ))}
          </ol>
        </div>
      </section>
      <SizeEdge
        controls={`${head}-box`}
        name={tx("Height of the decisions panel")}
        axis="y"
        place="inset-x-0 -bottom-1.5"
        size={() => box.current?.getBoundingClientRect().height ?? 200}
        clamp={(h) => Math.round(Math.max(80, Math.min(h, room() * 0.85)))}
        onMove={setHeight}
        onKeep={keepHeight}
      />
    </div>
  );
}

// The posts to the user that wait, marked handled at once: two presses, as "Approve all".
function ClearAll({ crew, posts, onAct }: { crew: CrewView; posts: string[]; onAct: () => void }) {
  const act = useCrewActions(crew.id);
  const [sure, setSure] = useState(false);
  if (posts.length < 2) return null;
  return (
    <>
      <button
        type="button"
        className={cn("h-auto min-h-6 py-0.5 text-xs", sure ? "btn btn-primary" : "btn-ghost")}
        disabled={act.done.isPending}
        title={tx("They stop waiting; the room says nothing")}
        onClick={(e) => {
          if (!sure) {
            e.currentTarget.focus();
            return setSure(true);
          }
          onAct();
          act.done.mutate(posts, { onSettled: () => setSure(false) });
        }}
        onBlur={() => setSure(false)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !sure) return;
          e.stopPropagation();
          setSure(false);
        }}
      >
        {sure
          ? tx("Mark {n} messages done?", { n: posts.length })
          : tx("Clear messages ({n})", { n: posts.length })}
      </button>
      {act.done.isError && <InlineError>{act.done.error.message}</InlineError>}
    </>
  );
}

// An agent's post naming @user that the user has not answered: its first line, a way to it, and
// "Done" when it needs no answer (answered elsewhere, or nothing to say).
function ToUser({
  post,
  crew,
  onReply,
  onAct,
}: { post: RoomPostView; crew: CrewView; onReply: (post: RoomPostView) => void } & ActProps) {
  const act = useCrewActions(crew.id);
  // Plain words: the row is one truncated line, where Markdown marks would show raw.
  const first = (post.text.split("\n").find((l) => l.trim()) ?? "").replace(/\*\*|__|`/g, "");
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border border-line bg-panel px-2.5 py-1.5">
      <h4
        id={rowId(post.id)}
        tabIndex={-1}
        className={cn("flex min-w-0 flex-1 items-center gap-1.5 font-normal", TARGET)}
      >
        <RoleChip role={post.fromRole} />
        <span className="shrink-0 text-ink-2">{tx("wrote to you:")}</span>
        <span className="min-w-0 truncate">{first}</span>
      </h4>
      <button
        type="button"
        className="btn-ghost shrink-0 text-xs"
        aria-describedby={rowId(post.id)}
        onClick={() => focusOn(postId(post.id))}
      >
        {tx("Read")}
      </button>
      <button
        type="button"
        className="btn-ghost shrink-0 text-xs"
        aria-describedby={rowId(post.id)}
        onClick={() => onReply(post)}
      >
        {tx("Reply")}
      </button>
      <button
        type="button"
        className="btn-ghost shrink-0 text-xs"
        disabled={act.done.isPending}
        aria-describedby={rowId(post.id)}
        title={tx("It stops waiting; the room says nothing")}
        onClick={() => {
          onAct();
          act.done.mutate([post.id]);
        }}
      >
        {tx("Done")}
      </button>
      {act.done.isError && (
        <div className="basis-full">
          <InlineError>{act.done.error.message}</InlineError>
        </div>
      )}
    </div>
  );
}

type PickProps = { agent: string; setAgent: (agent: string) => void };
type EditProps = { edit: string | undefined; setEdit: (text: string) => void };
// Told when the user decides a row here, before it leaves the panel.
type ActProps = { onAct: () => void };

// A card that waits on the user, framed as a tile that asks: a tinted head saying what it wants
// and who asks, then the card.
function Frame({
  post,
  pill,
  onKeyDown,
  children,
}: {
  post: RoomPostView;
  pill: string;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={rowId(post.id)}
      onKeyDown={onKeyDown}
      className="overflow-hidden rounded-md border border-warn/50 bg-panel"
    >
      <p className="flex flex-wrap items-center gap-1.5 border-b border-warn/40 bg-warn/10 px-2.5 py-1 text-ink-2">
        <span className="pill h-5 border-warn/60 px-1.5 text-2xs text-warn">? {pill}</span>
        {tx("from")} <RoleChip role={post.fromRole} />
        <time
          className="ms-auto text-2xs"
          dateTime={post.createdAt}
          title={new Date(post.createdAt).toLocaleString()}
        >
          {relativeTime(post.createdAt)}
        </time>
      </p>
      <div className="px-2.5 py-2">{children}</div>
    </section>
  );
}

// The server takes 4 KB of edited mission or task.
const editTooLong = (text: string) => utf8Bytes(text.trim()) > 4 * 1024;

// A member or task card: who, why, on what, and the decision. The mission or the task can be
// edited first, and the edit is what starts. The prompt stays folded.
function Proposal({
  post,
  crew,
  agent,
  setAgent,
  edit,
  setEdit,
  onAct,
}: { post: RoomPostView; crew: CrewView } & PickProps & EditProps & ActProps) {
  const act = useCrewActions(crew.id);
  const [editing, setEditing] = useState(false);
  const p = post.proposal;
  if (!p || p.kind === "ask") return null;
  if (p.kind === "remove" || p.kind === "replace")
    return <MemberChange post={post} crew={crew} onAct={onAct} />;
  const decided = post.decision;
  const full = p.kind === "member" && crew.members.length >= MAX_AGENTS;
  const again = approveAgain(post, rolesOf(crew.members));
  const open = !decided || again;
  // The lead's own model and effort, when no preset is exactly that.
  const leadChoice =
    p.kind === "member" && suggestedAgent(p.model, p.effort) === LEAD_CHOICE
      ? [p.model ?? tx("its own model"), p.effort].filter(Boolean).join(" · ")
      : null;
  const original = p.kind === "member" ? p.mission : p.text;
  // An approval that did not start keeps the edit it was approved with.
  const stored = post.decision?.mission ?? post.decision?.text;
  const draft = edit ?? stored ?? original;
  const edited = draft.trim() !== original.trim();
  const empty = !draft.trim();
  const tooLong = editTooLong(draft);
  const what = p.kind === "member" ? tx("Mission") : tx("Task");
  const decide = (body: Parameters<typeof act.decide.mutate>[0]) => {
    onAct();
    act.decide.mutate(body);
  };
  const approve = () =>
    decide({
      post: post.id,
      state: "approved",
      ...(p.kind === "member" && choice(agent)),
      // Approved again after "Undo edit", the lead's words go out, or the server keeps the
      // edit it stored the first time.
      ...(stored !== undefined && edit !== undefined
        ? p.kind === "member"
          ? { mission: edit.trim() }
          : { text: edit.trim() }
        : editOf(post, edit ?? stored)),
    });
  const text =
    open && (editing || edited) ? (
      <>
        <textarea
          aria-label={tx("{what} for @{role}", {
            what,
            role: p.kind === "member" ? p.role : p.to,
          })}
          name="edit"
          autoComplete="off"
          value={draft}
          onChange={(e) => setEdit(e.target.value)}
          aria-invalid={tooLong || undefined}
          className="mt-1 max-h-60 min-h-20 w-full resize-y rounded-md border border-term-line bg-term-bg px-2 py-1.5 font-mono text-xs text-term-ink [field-sizing:content]"
        />
        <p className="flex flex-wrap items-center gap-1.5 text-ink-2">
          {empty
            ? tx("The {what} cannot be empty.", { what: what.toLowerCase() })
            : edited
              ? tx("Approving sends your edit.")
              : tx("Unchanged.")}
          {edited && (
            <button
              type="button"
              className="btn-ghost h-auto min-h-5 py-0 text-xs"
              onClick={() => setEdit(original)}
            >
              {tx("Undo edit")}
            </button>
          )}
        </p>
        {tooLong && (
          <InlineError>
            {tx("The {what} is too long (4 KB at most).", { what: what.toLowerCase() })}
          </InlineError>
        )}
      </>
    ) : (
      <div className="mt-1 break-words">
        <Body text={original} />
        {open && (
          <button
            type="button"
            className="btn-ghost h-auto min-h-5 py-0 text-xs"
            onClick={() => setEditing(true)}
          >
            {tx("Edit the {what}", { what: what.toLowerCase() })}
          </button>
        )}
      </div>
    );
  return (
    <Frame post={post} pill={tx("Approve")}>
      <h4
        id={rowId(post.id)}
        tabIndex={-1}
        className={cn("flex flex-wrap items-center gap-1.5 font-semibold", TARGET)}
      >
        {p.kind === "member" ? tx("New member") : tx("Task for")}
        <RoleChip role={p.kind === "member" ? p.role : p.to} />
      </h4>
      <p className="mt-0.5 break-words text-ink-2">{tx("Why: {why}", { why: p.why })}</p>
      {p.kind === "member" && (p.model || p.effort) && (
        <p className="text-ink-2">
          {tx("The lead suggests Claude · {profile}", {
            profile: [p.model ?? tx("its own model"), p.effort].filter(Boolean).join(" · "),
          })}
        </p>
      )}
      {p.kind === "task" || editing || edited ? (
        text
      ) : (
        <details className="mt-1">
          <summary className="cursor-pointer text-ink-2">{what}</summary>
          {text}
        </details>
      )}
      {decided?.error && (
        <p className="mt-1 break-words text-bad">
          {tx("Approved, did not start: {error}", { error: decided.error })}
        </p>
      )}
      {open && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {p.kind === "member" && (
            <label className="flex min-w-0 items-center gap-1 text-ink-2">
              {tx("Runs on")}
              <select
                name="agent"
                className="min-w-0 rounded border border-line bg-panel px-1 py-0.5 text-ink"
                value={agent}
                onChange={(e) => setAgent(e.target.value)}
              >
                {leadChoice && (
                  <option value={LEAD_CHOICE}>
                    {tx("Claude · {choice} (the lead’s)", { choice: leadChoice })}
                  </option>
                )}
                {AGENTS.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            className="btn btn-primary text-xs"
            disabled={act.decide.isPending || full || tooLong || empty}
            title={full ? tx("A crew holds {n} agents", { n: MAX_AGENTS }) : undefined}
            onClick={approve}
          >
            {again
              ? tx("Approve again")
              : p.kind === "member"
                ? tx("Approve and start")
                : tx("Approve")}
          </button>
          {!decided && (
            <RejectOrDismiss
              pending={act.decide.isPending}
              onDecide={(state) => decide({ post: post.id, state })}
            />
          )}
          {p.kind === "member" && !full && (
            <span className="text-ink-2">
              {tx("{n} of {max} agents after this", {
                n: crew.members.length + 1,
                max: MAX_AGENTS,
              })}
            </span>
          )}
        </div>
      )}
      {post.prompt && (
        <details className="mt-1">
          <summary className="cursor-pointer text-ink-2">
            {edited
              ? tx("The prompt it would start with, before your edit")
              : tx("The prompt it would start with")}
          </summary>
          <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap rounded bg-panel p-2 font-mono text-2xs">
            {post.prompt}
          </pre>
        </details>
      )}
      {act.decide.isError && <InlineError>{act.decide.error.message}</InlineError>}
    </Frame>
  );
}

// The lead asks to take a member out, or to start it again in a new terminal: who, why, the new
// mission if it gave one, and the decision. Nothing to edit: the user can close, start again or
// remove a member themselves from the list above.
function MemberChange({ post, crew, onAct }: { post: RoomPostView; crew: CrewView } & ActProps) {
  const act = useCrewActions(crew.id);
  const p = post.proposal;
  if (p?.kind !== "remove" && p?.kind !== "replace") return null;
  const decided = post.decision;
  const open = !decided || approveAgain(post, rolesOf(crew.members));
  const decide = (state: "approved" | "rejected" | "ignored") => {
    onAct();
    act.decide.mutate({ post: post.id, state });
  };
  return (
    <Frame post={post} pill={tx("Approve")}>
      <h4
        id={rowId(post.id)}
        tabIndex={-1}
        className={cn("flex flex-wrap items-center gap-1.5 font-semibold", TARGET)}
      >
        {p.kind === "remove" ? tx("Remove") : tx("Start again")}
        <RoleChip role={p.role} />
        {p.kind === "replace" && (
          <span className="font-normal text-ink-2">{tx("in a new terminal")}</span>
        )}
      </h4>
      <p className="mt-0.5 break-words text-ink-2">{tx("Why: {why}", { why: p.why })}</p>
      {p.kind === "replace" && p.mission && (
        <details className="mt-1">
          <summary className="cursor-pointer text-ink-2">{tx("New mission")}</summary>
          <div className="mt-1 break-words">
            <Body text={p.mission} />
          </div>
        </details>
      )}
      {decided?.error && (
        <p className="mt-1 break-words text-bad">
          {tx("Approved, did not finish: {error}", { error: decided.error })}
        </p>
      )}
      {open && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className="btn btn-primary text-xs"
            disabled={act.decide.isPending}
            onClick={() => decide("approved")}
          >
            {decided
              ? tx("Approve again")
              : p.kind === "remove"
                ? tx("Remove it")
                : tx("Start it again")}
          </button>
          {!decided && <RejectOrDismiss pending={act.decide.isPending} onDecide={decide} />}
        </div>
      )}
      {act.decide.isError && <InlineError>{act.decide.error.message}</InlineError>}
    </Frame>
  );
}

// The two ways to say no to a proposal: Reject tells the lead, Dismiss closes it silently.
function RejectOrDismiss({
  pending,
  onDecide,
}: {
  pending: boolean;
  onDecide: (state: "rejected" | "ignored") => void;
}) {
  return (
    <>
      <button
        type="button"
        className="btn-ghost text-xs"
        disabled={pending}
        title={tx("Tells the lead you said no")}
        onClick={() => onDecide("rejected")}
      >
        {tx("Reject")}
      </button>
      <button
        type="button"
        className="btn-ghost text-xs"
        disabled={pending}
        onClick={() => onDecide("ignored")}
      >
        {tx("Dismiss")} <span className="ms-1 text-ink-2">{tx("· closes silently")}</span>
      </button>
    </>
  );
}

// The server counts bytes: an accented answer can fit the box and still be refused.
export const answerTooLong = (text: string) => utf8Bytes(text.trim()) > 1024;

// A choice only the user makes, as the agent ask panel shows one: the lead's pick first and
// marked, numbered in the order shown (a digit picks while the focus is in the card), the user's
// own words, or Ignore, which leaves the lead to decide.
function Ask({ post, crew, onAct }: { post: RoomPostView; crew: CrewView } & ActProps) {
  const act = useCrewActions(crew.id);
  const [other, setOther] = useState("");
  const p = post.proposal;
  if (p?.kind !== "ask") return null;
  const decided = post.decision;
  const pending = act.decide.isPending;
  const rec = p.recommend;
  const shown =
    rec === undefined
      ? p.options
      : [p.options[rec] ?? "", ...p.options.filter((_, i) => i !== rec)];
  const answer = (text: string) => {
    if (pending) return;
    onAct();
    act.decide.mutate({ post: post.id, state: "approved", answer: text });
  };
  const tooLong = answerTooLong(other);
  return (
    <Frame
      post={post}
      pill={tx("Question")}
      onKeyDown={digitKeys(shown.length, (i) => answer(shown[i] ?? ""))}
    >
      <h4
        id={rowId(post.id)}
        tabIndex={-1}
        className={cn("whitespace-pre-wrap break-words font-semibold text-sm", TARGET)}
      >
        {p.question}
      </h4>
      {p.why && <p className="mt-0.5 break-words text-ink-2">{tx("Why: {why}", { why: p.why })}</p>}
      {decided?.error && (
        <p className="mt-1 break-words text-bad">
          {tx("Answered “{answer}”, the lead did not get it ({error})", {
            answer: decided.answer ?? "",
            error: decided.error,
          })}
        </p>
      )}
      <ol aria-label={tx("Options")} className="mt-1.5 flex flex-col gap-1">
        {/* Options are distinct (shared/crews.ts refuses repeats), so each is its own key. */}
        {shown.map((o, i) => (
          <li key={o}>
            <button
              type="button"
              className={cn(
                OPTION,
                "border border-line",
                rec !== undefined &&
                  i === 0 &&
                  "border-[color-mix(in_oklab,var(--accent)_55%,transparent)]",
              )}
              aria-disabled={pending || undefined}
              onClick={() => answer(o)}
            >
              <span className="tile-num shrink-0" aria-hidden>
                {i + 1}
              </span>
              <span className="min-w-0 flex-1 break-words text-ink">{o}</span>
              {rec !== undefined && i === 0 && (
                <span className="pill h-5 shrink-0 border-[color-mix(in_oklab,var(--accent)_55%,transparent)] px-1.5 text-2xs text-[var(--accent)]">
                  {tx("Recommended")}
                </span>
              )}
            </button>
          </li>
        ))}
      </ol>
      <form
        className="mt-1.5 flex flex-wrap items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (other.trim() && !tooLong) answer(other.trim());
        }}
      >
        <input
          aria-label={tx("Another answer")}
          name="answer"
          autoComplete="off"
          placeholder={tx("Other answer…")}
          value={other}
          onChange={(e) => setOther(e.target.value)}
          aria-invalid={tooLong || undefined}
          className="min-w-0 flex-1 rounded border border-line bg-panel px-1.5 py-0.5 text-ink"
        />
        <button
          type="submit"
          className="btn btn-primary text-xs"
          disabled={pending || !other.trim() || tooLong}
        >
          {tx("Answer")}
        </button>
        {!decided && (
          <button
            type="button"
            className="btn-ghost text-xs"
            disabled={pending}
            onClick={() => {
              onAct();
              act.decide.mutate({ post: post.id, state: "ignored" });
            }}
          >
            {tx("Ignore")} <span className="ms-1 text-ink-2">{tx("· the lead decides")}</span>
          </button>
        )}
      </form>
      {tooLong && <InlineError>{tx("The answer is too long (1 KB at most).")}</InlineError>}
      {act.decide.isError && <InlineError>{act.decide.error.message}</InlineError>}
    </Frame>
  );
}
