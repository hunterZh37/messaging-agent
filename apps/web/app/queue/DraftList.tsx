import Link from "next/link";
import type { DraftView } from "@messaging-agent/core";
import { splitQuoted } from "@messaging-agent/core/text";
import { formatTime, shortAccount } from "@/lib/format";
import { draftHref } from "@/lib/queue";
import { ChannelIcon } from "../inbox/icons";


/** "to ana@x.com" or "to ana@x.com +2": who this draft is addressed to. */
function toLine(to: string[]): string {
  if (to.length === 0) return "to (no recipient)";
  return to.length > 1 ? `to ${to[0]} +${to.length - 1}` : `to ${to[0]}`;
}

/** The longest peek at the last message a row shows before it is cut. */
const PEEK_CHARS = 120;

/**
 * What came before this reply, in one line (operator, 2026-12-08). The row
 * said only "reply": nothing about how long the conversation is, nothing
 * about what the last person actually said. Two drafts on two threads read
 * the same, and the only way to tell them apart was to open both.
 *
 * The newest message in the thread, because that is the one the reply
 * answers, and its sender's own words rather than the copy of the thread
 * quoted under them — `splitQuoted` is how the thread view and the search
 * index already read a mail. A message that is nothing but quoted history —
 * a bare forward — has no own words, so it is shown whole.
 *
 * Nothing at all on a composed draft: it began the conversation, so there is
 * no earlier mail to stand for.
 */
function Earlier({ view }: { view: DraftView }) {
  const last = view.thread[view.thread.length - 1];
  if (!last) return null;
  const who = last.isFromOperator ? "You" : (last.fromName ?? last.fromAddress);
  const own = splitQuoted(last.bodyText).own.trim();
  const said = (own || last.bodyText).replace(/\s+/g, " ").trim();
  const n = view.thread.length;
  return (
    <div className="draft-earlier">
      <span className="draft-earlier-mark" aria-hidden="true">
        ⤷
      </span>
      <span className="draft-earlier-count">{n === 1 ? "1 earlier" : `${n} earlier`}</span>
      <span className="draft-earlier-said">
        {who}, {formatTime(last.sentAt)}: {said ? `“${said.slice(0, PEEK_CHARS)}”` : "(no text)"}
      </span>
    </div>
  );
}

/**
 * One pending draft, read the way a mail row is read (spec 10a): the inbox it
 * belongs to and when Celeste wrote it, who it goes to, the subject it
 * answers, and the opening of the draft itself. The tag says whether this is
 * an answer to something inbound or a nudge after the operator's own last
 * message (spec 8), because the two are read differently.
 */
function Row(props: { view: DraftView; selected: boolean; account: string | undefined }) {
  const { view, selected, account } = props;
  const { draft } = view;
  return (
    <Link href={draftHref(draft.id, account)} className={`inbox-row${selected ? " selected" : ""}`}>
      <div className="meta">
        <ChannelIcon provider={view.account.provider} />
        <span>{shortAccount(view.account.email)}</span>
        <span style={{ marginLeft: "auto" }}>{formatTime(draft.createdAt)}</span>
      </div>
      <div className="inbox-sender">
        <span>{toLine(draft.toAddresses)}</span>
        <span className="tag">{draft.mode === "follow-up" ? "follow-up" : draft.mode === "new" ? "compose" : "reply"}</span>
      </div>
      {/* A composed draft has no reply-to; its own subject is what the row shows (spec 2026-09-22). */}
      <div className="inbox-subject">{(view.replyTo ? view.replyTo.subject : view.draft.subject) || "(no subject)"}</div>
      <Earlier view={view} />
      <div className="oneline">{draft.originalText.replace(/\s+/g, " ").slice(0, 140)}</div>
    </Link>
  );
}

/**
 * The left pane of the Drafts page: the queue itself, newest first
 * (2026-12-08), rather than one card handed over at a time. The order never
 * moves under the operator — Skip and Send take a draft out and the selection
 * steps to its neighbour, which is what the list is for.
 */
export function DraftList(props: { items: DraftView[]; selectedId: string | null; account: string | undefined }) {
  return (
    <div className="inbox-panel">
      <div className="inbox-rows">
        {props.items.map((view) => (
          <Row
            key={view.draft.id}
            view={view}
            selected={view.draft.id === props.selectedId}
            account={props.account}
          />
        ))}
      </div>
    </div>
  );
}
