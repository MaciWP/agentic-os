import { memo, useEffect, useRef, useState } from "react";
import { MessageRecord } from "../../../shared/coordination.ts";
import { addressedOfPost, firstLine } from "../../../shared/crews.ts";
import { relativeTime } from "../../format.ts";
import { plural, t } from "../../i18n.ts";
import { cn } from "../../lib/utils.ts";
import { LOCALE } from "../../locale.ts";
import { StatusMark } from "../coordination/messages.tsx";
import { FromRow, Said, UserPost } from "../terminals/conversation-parts.tsx";
import { HarnessLogo } from "../terminals/logos.tsx";
import { RoleChip } from "./members.tsx";
import type { CrewView, RoomPostView } from "./queries.ts";
import { lastSeen, markSeen, setFeedView, useFeedView } from "./selection.ts";

// The room's conversation (docs/adr/0017-crews.md): "For you" or everything, each post with its
// author, whom it names, a mark per copy and the post it answers; cards as one line each. It
// reads as the reader does: the user's posts as bubbles on the right, an agent's as its answer,
// agents among themselves as one line that opens.

// Where the panel and the feed point at each other: a focus target per post.
export const rowId = (post: string) => `room-wait-${post}`;
export const postId = (post: string) => `room-post-${post}`;
export const focusOn = (id: string) => document.getElementById(id)?.focus();
// The ring of a target reached only by script, which :focus-visible skips after a click.
export const TARGET = "rounded-sm outline-none focus:ring-1 focus:ring-[var(--accent)]";

// "For you" or "All", kept per crew.
export function FeedToggle({ crew }: { crew: string }) {
  const view = useFeedView(crew);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a two-button toggle, not a form group
    <span
      role="group"
      aria-label={t("Feed")}
      className="flex shrink-0 rounded-sm border border-glass-line"
    >
      {(["you", "all"] as const).map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={view === v}
          className={cn(
            "px-1.5 text-2xs leading-6 text-term-ink/70 hover:text-term-ink",
            view === v && "bg-[var(--glass-selected)] text-term-ink",
          )}
          onClick={() => setFeedView(crew, v)}
        >
          {v === "you" ? t("For you") : t("All", { ctx: "feed" })}
        </button>
      ))}
    </span>
  );
}

// Whether a post belongs in "For you": what the user wrote or is named in, the lead's words,
// cards and notices. Agents talking among themselves show only in "All".
export function forYou(post: RoomPostView, lead: string | undefined) {
  if (post.kind !== "post" || post.from === "user" || post.fromRole === lead) return true;
  return addressedOfPost(post).includes("user");
}

export function Feed({
  crew,
  waits,
  onReply,
}: {
  crew: CrewView;
  waits: ReadonlySet<string>;
  onReply: (post: RoomPostView) => void;
}) {
  const view = useFeedView(crew.id);
  const lead = crew.members[0]?.role;
  const box = useRef<HTMLDivElement>(null);
  // Whether the reader is at the end: only then a new post scrolls the feed, never the page.
  const atEnd = useRef(true);
  const count = crew.posts.length;
  // The last post seen when the room opened: the line goes after it, and stays while it is open.
  const [since] = useState(() => lastSeen(crew.id));
  const last = crew.posts.at(-1)?.id;
  useEffect(() => {
    if (last) markSeen(crew.id, last);
  }, [crew.id, last]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the count or view changes
  useEffect(() => {
    const el = box.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [count, view]);
  const sinceAt = since ? crew.posts.findIndex((p) => p.id === since) : -1;
  // The first new post this view shows: the line goes above it.
  const firstNew =
    sinceAt < 0
      ? -1
      : crew.posts.findIndex((p, i) => i > sinceAt && (view === "all" || forYou(p, lead)));
  const hidden = view === "you" ? crew.posts.filter((p) => !forYou(p, lead)).length : 0;
  return (
    <div
      ref={box}
      // The reader's surface and size: its parts are drawn in em on it.
      className="min-h-0 flex-1 overflow-y-auto bg-term-bg px-3 py-2 text-sm text-term-ink"
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {count === 0 && (
        <p className="text-ink-2 text-xs">
          {t("Nothing posted yet. The lead reads the purpose and posts its plan here.")}
        </p>
      )}
      {hidden > 0 && (
        <p className="mx-auto mb-2 w-full max-w-[80ch] text-center text-2xs text-ink-2">
          {plural(hidden, {
            one: "{n} post between agents hidden ·",
            other: "{n} posts between agents hidden ·",
          })}{" "}
          <button
            type="button"
            className="underline hover:text-ink"
            onClick={() => setFeedView(crew.id, "all")}
          >
            {t("show in All")}
          </button>
        </p>
      )}
      <ol className="mx-auto flex w-full max-w-[80ch] flex-col gap-4">
        {crew.posts.map((p, i) => {
          const mine = forYou(p, lead);
          if (view === "you" && !mine) return null;
          return (
            <li key={p.id}>
              {i === firstNew && (
                <p className="mb-3 flex items-center gap-2 text-2xs text-warn">
                  <span className="h-px flex-1 bg-[color-mix(in_oklab,var(--warn)_45%,transparent)]" />
                  {t("New since you left")}
                  <span className="h-px flex-1 bg-[color-mix(in_oklab,var(--warn)_45%,transparent)]" />
                </p>
              )}
              {mine ? (
                <Post post={p} crew={crew} waits={waits.has(p.id)} onReply={onReply} />
              ) : (
                <Aside post={p} />
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const DELIVERY = MessageRecord.shape.status;

// The Markdown of an agent's post as the reader draws an answer, rendered again only when its
// text changes. Pasted images stay within the post.
const IMAGES =
  "[&_img]:max-h-72 [&_img]:max-w-full [&_img]:rounded [&_img]:border [&_img]:border-white/15";
export const Body = memo(({ text }: { text: string }) => (
  <div className={IMAGES}>
    <Said text={text} />
  </div>
));
const Mine = memo(({ text }: { text: string }) => (
  <div className={cn("flex justify-end", IMAGES)}>
    <UserPost text={text} markdown />
  </div>
));

// Longer than this, a post folds to its start with "Show more".
const FOLD_LINES = 12;

function Author({ post, crew }: { post: RoomPostView; crew: CrewView }) {
  const harness = crew.members.find((m) => m.role === post.fromRole)?.harness;
  return (
    <>
      <span aria-hidden className="grid w-3 shrink-0">
        {harness && <HarnessLogo kind={harness} size={12} />}
      </span>
      <RoleChip role={post.fromRole} />
    </>
  );
}

// Agents talking among themselves, in "All": the reader's line for a message it did not type,
// which opens to the whole text.
function Aside({ post }: { post: RoomPostView }) {
  const to = addressedOfPost(post);
  const from = `@${post.fromRole}${to.length ? ` → ${to.map((r) => `@${r}`).join(" ")}` : ""}`;
  return (
    <div id={postId(post.id)} tabIndex={-1} className={TARGET}>
      <FromRow from={from} text={post.text} />
    </div>
  );
}

export function Post({
  post,
  crew,
  waits,
  onReply,
}: {
  post: RoomPostView;
  crew: CrewView;
  waits: boolean;
  onReply?: (post: RoomPostView) => void;
}) {
  const [more, setMore] = useState(false);
  if (post.kind === "proposal") return <CardLine post={post} crew={crew} waits={waits} />;
  const system = post.kind === "system";
  const mine = post.from === "user" && !system;
  const to = addressedOfPost(post);
  const toUser = !system && post.from !== "user" && to.includes("user");
  // An agent's post naming @user reaches the user in the room, with no copy.
  const nobody = !system && post.recipients.length === 0 && !toUser;
  // The user's bubble folds itself (UserPost); an agent's answer folds here.
  const long = !mine && post.text.split("\n").length > FOLD_LINES;
  const canReply = !mine && !system && onReply && crew.status !== "stopped";
  const reply = post.replyTo && crew.posts.find((p) => p.id === post.replyTo);
  return (
    <article
      id={postId(post.id)}
      tabIndex={-1}
      aria-label={mine ? t("You") : t("From @{role}", { role: post.fromRole })}
      className={cn(
        "group/post",
        TARGET,
        toUser && "-ms-2 ps-2 shadow-[inset_2px_0_0_var(--warn)]",
      )}
    >
      <header
        className={cn(
          "mb-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-2xs text-ink-2",
          mine && "justify-end",
        )}
      >
        {mine ? (
          <span className="text-term-ink/80">{t("You")}</span>
        ) : (
          <Author post={post} crew={crew} />
        )}
        {to.length > 0 && (
          <span className="font-mono">
            <span aria-hidden="true">→</span>{" "}
            {to.map((r) => (r === "user" ? t("you", { ctx: "recipient" }) : `@${r}`)).join(" ")}
          </span>
        )}
        {post.deliveries.map((d) => {
          const status = DELIVERY.safeParse(d.status);
          return status.success ? (
            <span key={d.to} title={`@${d.role}${d.error ? `: ${d.error}` : ""}`}>
              <StatusMark status={status.data} />
            </span>
          ) : null;
        })}
        <time dateTime={post.createdAt} title={new Date(post.createdAt).toLocaleString(LOCALE)}>
          {relativeTime(post.createdAt)}
        </time>
        {reply && (
          <button
            type="button"
            className="min-w-0 truncate hover:text-ink"
            onClick={() => focusOn(postId(reply.id))}
          >
            <span aria-hidden="true">↳</span> @{reply.fromRole}: {firstLine(reply.text)}
          </button>
        )}
        {nobody && (
          <span className="text-warn" title={t("It named no member who could get it")}>
            {t("Reached nobody")}
          </span>
        )}
        {canReply && (
          // Always there on a post to the user or on a touch screen; on hover or focus on the others.
          <button
            type="button"
            className={cn(
              "btn-ghost ms-auto h-auto min-h-6 py-0 text-xs",
              !toUser &&
                "opacity-0 group-focus-within/post:opacity-100 group-hover/post:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
            )}
            onClick={() => onReply(post)}
          >
            {t("Reply")}
          </button>
        )}
      </header>
      <div
        className={cn(
          !mine && "ps-[18px]",
          "leading-[1.55] break-words [&_pre]:overflow-x-auto",
          long &&
            !more &&
            "max-h-[18lh] overflow-hidden [mask-image:linear-gradient(to_bottom,#000_75%,transparent)]",
        )}
      >
        {system ? (
          <p className="text-ink-2">{post.text}</p>
        ) : mine ? (
          <Mine text={post.text} />
        ) : (
          <Body text={post.text} />
        )}
      </div>
      {long && (
        <button
          type="button"
          className="btn-ghost ms-[18px] mt-0.5 h-auto min-h-6 py-0 text-xs"
          aria-expanded={more}
          onClick={() => setMore(!more)}
        >
          {more ? t("Show less") : t("Show more")}
        </button>
      )}
    </article>
  );
}

// A card in the chat is one line: who proposed what, and where it stands. While it waits, the
// line takes the user to its row in the panel above.
function CardLine({ post, crew, waits }: { post: RoomPostView; crew: CrewView; waits: boolean }) {
  const p = post.proposal;
  if (!p) return null;
  const d = post.decision;
  const live = crew.status !== "stopped";
  const state = post.replacedBy
    ? t("replaced by a newer proposal")
    : waits && live
      ? null
      : !d
        ? t("left undecided")
        : d.state === "ignored"
          ? t("ignored")
          : d.state === "rejected"
            ? t("rejected")
            : p.kind === "ask"
              ? t("decided ✓ {answer}", { answer: d.answer ?? "" })
              : d.error
                ? p.kind === "member" && live
                  ? t("approved, did not start: {error}. Retry it from the members above", {
                      error: d.error,
                    })
                  : t("approved, did not start: {error}", { error: d.error })
                : d.mission || d.text
                  ? t("approved, edited")
                  : t("approved");
  return (
    <p
      id={postId(post.id)}
      tabIndex={-1}
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 px-1 text-ink-2",
        TARGET,
      )}
    >
      <RoleChip role={post.fromRole} />
      {p.kind === "member" ? (
        <>
          {t("proposed")} <RoleChip role={p.role} />
        </>
      ) : p.kind === "task" ? (
        <>
          {t("proposed a task for")} <RoleChip role={p.to} />
        </>
      ) : p.kind === "remove" ? (
        <>
          {t("proposed removing")} <RoleChip role={p.role} />
        </>
      ) : p.kind === "replace" ? (
        <>
          {t("proposed starting")} <RoleChip role={p.role} /> {t("again")}
        </>
      ) : (
        <span className="line-clamp-2 min-w-0 break-words">
          {t("asked “{question}”", { question: p.question })}
        </span>
      )}
      <time className="text-2xs" dateTime={post.createdAt}>
        {relativeTime(post.createdAt)}
      </time>
      {state === null ? (
        <button
          type="button"
          className="btn-ghost h-auto min-h-6 py-0 text-xs text-warn"
          onClick={() => focusOn(rowId(post.id))}
        >
          {t("waits for you")}
        </button>
      ) : (
        // What ran when the user edited the card: its words, on hover.
        <span className={cn("break-words", d?.error && "text-bad")} title={d?.mission ?? d?.text}>
          {state}
        </span>
      )}
    </p>
  );
}
