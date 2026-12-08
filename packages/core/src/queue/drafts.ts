import { and, asc, desc, eq, gt } from "drizzle-orm";
import { readBlob } from "../attachments/blobs";
import type { Sender } from "../connectors/types";
import { now, type Db } from "../db/client";
import { accounts, drafts, messages, sorts, threads, type AccountRow, type DraftAttachmentRow, type DraftRow, type MessageRow, type SortRow } from "../db/schema";
import { replySubject, validateRecipients } from "../connectors/mime";
import { listDraftAttachments } from "../draft/attachments";
import { footerHtml, footerName, footerText } from "../connectors/footer";
import { markupToHtml, stripMarkup } from "../text/markup";
import { recordAction } from "./actions";

export interface DraftView {
  draft: DraftRow;
  /**
   * The message this answers, and the conversation around it. Both are null
   * for a composed message (2026-09-22), which begins a conversation instead
   * of continuing one.
   */
  replyTo: MessageRow | null;
  thread: MessageRow[];
  account: AccountRow;
  sort: SortRow | null;
  /** Files the operator put on this draft, which go out with it (spec 8, 2026-09-10). */
  attachments: DraftAttachmentRow[];
  /**
   * The subject the send will set, worked out here rather than in the browser
   * so the preview of the mail shows the header the recipient will actually
   * get (spec 8, 2026-09-10).
   */
  replySubject: string;
  /**
   * What the footer calls the operator on this account, worked out here for
   * the same reason `replySubject` is (2026-12-04): the preview has to show
   * the mail the recipient will open, footer included, and a preview that
   * computes it separately is a preview that can drift from the send.
   *
   * Null on a chat, which carries no footer, and on a mail account that has
   * never sent anything with a name on it.
   */
  signedName: string | null;
}

function view(db: Db, draft: DraftRow): DraftView | null {
  // A composed draft carries its own account and subject; a reply takes both
  // from the message it answers, as it always did.
  const replyTo = draft.replyToMessageId
    ? (db.select().from(messages).where(eq(messages.id, draft.replyToMessageId)).get() ?? null)
    : null;
  if (draft.replyToMessageId && !replyTo) return null;
  const accountId = replyTo?.accountId ?? draft.accountId;
  if (!accountId) return null;
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!account) return null;
  const thread = draft.threadId
    ? db.select().from(messages).where(eq(messages.threadId, draft.threadId)).orderBy(asc(messages.sentAt)).all()
    : [];
  const sort = replyTo ? (db.select().from(sorts).where(eq(sorts.messageId, replyTo.id)).get() ?? null) : null;
  return {
    draft,
    replyTo,
    thread,
    account,
    sort,
    attachments: listDraftAttachments(db, draft.id),
    replySubject: replyTo ? replySubject(replyTo.subject) : (draft.subject ?? ""),
    signedName:
      account.provider === "imessage" || account.provider === "whatsapp" ? null : footerName(db, account.id),
  };
}

/**
 * The approval queue, oldest draft first. `accountId` is the inbox switcher's
 * selection (spec 10a): the queue then holds only drafts replying to mail in
 * that inbox.
 */
/**
 * A draft the operator has already answered past is retired (operator,
 * 2026-09-11: no Celeste drafts for sent mail). When the last message in the
 * thread is the operator's own and came after the draft, the reply was
 * written elsewhere, in Gmail or Outlook; the draft goes to skipped so it
 * leaves the queue and the count, and no further token goes on it.
 */
export function retireAnsweredDrafts(db: Db, clock: () => number = now): number {
  const answered = db
    .select({ id: drafts.id })
    .from(drafts)
    .innerJoin(threads, eq(threads.id, drafts.threadId))
    .where(and(eq(drafts.status, "pending"), eq(threads.lastFromOperator, true), gt(threads.lastMessageAt, drafts.createdAt)))
    .all();
  if (answered.length === 0) return 0;
  const t = clock();
  for (const { id } of answered) {
    db.update(drafts).set({ status: "skipped", error: "answered by the operator", updatedAt: t }).where(eq(drafts.id, id)).run();
  }
  return answered.length;
}

/**
 * The pending drafts, **newest first** (operator, 2026-12-08: "the most
 * recent draft on top"). They came back oldest first, on the reasoning that
 * the operator works down a list — but a queue that grows from the bottom
 * puts this morning's draft below four from October, and the one just
 * written is the one being waited on.
 */
export function listPendingDrafts(db: Db, opts: { accountId?: string } = {}): DraftView[] {
  retireAnsweredDrafts(db);
  return db
    .select()
    .from(drafts)
    .where(eq(drafts.status, "pending"))
    .orderBy(desc(drafts.createdAt))
    .all()
    .map((d) => view(db, d))
    .filter((v): v is DraftView => v !== null)
    .filter((v) => !opts.accountId || v.account.id === opts.accountId);
}

export function getDraftView(db: Db, draftId: string): DraftView | null {
  const d = db.select().from(drafts).where(eq(drafts.id, draftId)).get();
  return d ? view(db, d) : null;
}

/**
 * The one path that sends. Reachable only from the queue's send button after
 * confirm and the cancel window. Records an action whether it succeeds or fails.
 */

/**
 * A channel that cannot begin a conversation yet says so, rather than sending
 * the message into the wrong one. iMessage and WhatsApp compose land in their
 * own change (spec 2026-09-22); mail sends through `sendNew`.
 */
async function sendNewOrRefuse(sender: Sender, p: Parameters<NonNullable<Sender["sendNew"]>>[0]): Promise<{ id: string }> {
  if (!sender.sendNew) throw new Error("this channel cannot start a new conversation yet");
  return sender.sendNew(p);
}

export async function sendDraft(
  db: Db,
  sender: Sender,
  p: { draftId: string; finalText: string; to: string[]; cc: string[]; bcc?: string[] },
  clock: () => number = now,
): Promise<{ providerMessageId: string }> {
  const v = getDraftView(db, p.draftId);
  if (!v) throw new Error(`draft not found: ${p.draftId}`);
  if (v.draft.status !== "pending") throw new Error(`draft ${p.draftId} is not pending (status=${v.draft.status})`);
  if (p.to.length === 0) throw new Error("at least one To recipient is required");
  // The card blocks this, but the send is reachable without it (review,
  // 2026-09-22): nothing empty leaves, whoever asked.
  if (p.finalText.trim() === "") throw new Error("an empty message is not sent");

  // A composed message has no thread and nothing to answer: it goes out
  // through sendNew, which sets no In-Reply-To and no References.
  const composed = v.replyTo === null;
  const thread = v.draft.threadId ? db.select().from(threads).where(eq(threads.id, v.draft.threadId)).get() : null;
  if (!composed && !thread) throw new Error(`thread not found: ${v.draft.threadId}`);
  if (composed && !v.draft.subject) throw new Error(`composed draft ${p.draftId} has no subject`);

  // A mail address has a shape; a text goes to a handle Messages already
  // knows (a number or an Apple ID), which the text sender checks itself
  // (first send, 2026-09-11: "invalid recipient: +1903…").
  // Blind copies (operator, 2026-11-09). To and Cc are what the card holds
  // right now, edits included; bcc is the same, except that leaving it out
  // means "whatever the draft says" rather than "send to nobody". The
  // asymmetry is deliberate: a caller that predates blind copies — the text
  // compose in imessage/compose.ts — must not silently drop one the operator
  // typed, and the one thing worse than a blind copy nobody wanted is a
  // blind copy somebody wanted and did not get.
  const bcc = p.bcc ?? v.draft.bccAddresses;
  if (v.account.provider !== "imessage" && v.account.provider !== "whatsapp") validateRecipients(p.to, p.cc, bcc);

  // Read before the send, not during it: a file that has gone missing off
  // disk stops the send with the draft still pending, rather than putting out
  // a reply that says "attached" and carries nothing.
  const attachments = await Promise.all(
    v.attachments.map(async (a) => ({ filename: a.filename, mimeType: a.mimeType, bytes: await readBlob(a.path) })),
  );

  const normalizedList = (xs: string[]) => [...xs].map((x) => x.toLowerCase()).sort();
  const edited =
    p.finalText !== v.draft.originalText ||
    JSON.stringify(normalizedList(p.to)) !== JSON.stringify(normalizedList(v.draft.toAddresses)) ||
    JSON.stringify(normalizedList(p.cc)) !== JSON.stringify(normalizedList(v.draft.ccAddresses)) ||
    JSON.stringify(normalizedList(bcc)) !== JSON.stringify(normalizedList(v.draft.bccAddresses));

  // The two halves of what goes out (operator, 2026-09-20). A chat has no
  // HTML to put anywhere, so a marked reply going to Messages or WhatsApp is
  // simply the words: the marks are the operator's note to the renderer, not
  // something anyone should read.
  //
  // Mail used to carry an HTML part only when the operator had marked
  // something up. It always carries one now (2026-12-04), because the footer
  // link lives there.
  const chat = v.account.provider === "imessage" || v.account.provider === "whatsapp";

  // The footer every mail carries (operator, 2026-12-04). It is added here,
  // in the one path that sends, so no caller can leave it off — and it is why
  // mail now always has an HTML part: the link on "Celeste" needs one. A chat
  // gets nothing; see connectors/footer.ts. The name is the one the preview
  // already showed, off the same view, so the two cannot disagree.
  try {
    const common = {
      from: v.account.email,
      to: p.to,
      cc: p.cc,
      bcc,
      body: chat ? stripMarkup(p.finalText) : `${stripMarkup(p.finalText)}\n\n${footerText(v.signedName)}`,
      ...(chat ? {} : { html: `${markupToHtml(p.finalText)}\n${footerHtml(v.signedName)}` }),
      attachments,
    };
    const sent = composed
        ? await sendNewOrRefuse(sender, { ...common, subject: v.draft.subject ?? "" })
        : await sender.sendReply({
            ...common,
            replyToProviderMessageId: v.replyTo!.providerMessageId,
            providerThreadId: thread!.providerThreadId,
            subject: v.replySubject,
            inReplyTo: v.replyTo!.rfcMessageId,
          });
    const t = clock();
    db.update(drafts)
      .set({ status: "sent", finalText: p.finalText, toAddresses: p.to, ccAddresses: p.cc, bccAddresses: bcc, sentProviderMessageId: sent.id, updatedAt: t })
      .where(eq(drafts.id, p.draftId))
      .run();
    recordAction(
      db,
      {
        kind: edited ? "edit_send" : "send",
        draftId: p.draftId,
        ...(v.replyTo ? { messageId: v.replyTo.id } : {}),
        payload: {
          originalText: v.draft.originalText,
          originalTo: v.draft.toAddresses,
          originalCc: v.draft.ccAddresses,
          originalBcc: v.draft.bccAddresses,
          finalText: p.finalText,
          to: p.to,
          cc: p.cc,
          bcc,
          providerMessageId: sent.id,
        },
      },
      () => t,
    );
    return { providerMessageId: sent.id };
  } catch (err) {
    const message = (err as Error).message;
    const t = clock();
    try {
      db.update(drafts).set({ status: "failed", error: message, finalText: p.finalText, updatedAt: t }).where(eq(drafts.id, p.draftId)).run();
      recordAction(db, { kind: "send_failed", draftId: p.draftId, ...(v.replyTo ? { messageId: v.replyTo.id } : {}), payload: { error: message, finalText: p.finalText, to: p.to, cc: p.cc, bcc } }, () => t);
    } catch (bookkeepingError) {
      console.error("sendDraft: failed to record failure:", bookkeepingError);
    }
    throw err;
  }
}

/**
 * Delete a draft (operator, 2026-09-14: "able to delete draft"). Stored as
 * `skipped`, which is what Skip always did: the card goes, the automatic
 * drafter never writes that message again, and "Draft a reply" is back for
 * the operator to ask for a fresh one. `restoreDraft` is its Undo.
 */
export function skipDraft(db: Db, draftId: string, clock: () => number = now): void {
  const v = getDraftView(db, draftId);
  if (!v) throw new Error(`draft not found: ${draftId}`);
  if (v.draft.status !== "pending") throw new Error(`draft ${draftId} is not pending (status=${v.draft.status})`);
  const t = clock();
  db.update(drafts).set({ status: "skipped", updatedAt: t }).where(eq(drafts.id, draftId)).run();
  recordAction(db, { kind: "skip", draftId, ...(v.replyTo ? { messageId: v.replyTo.id } : {}), payload: {} }, () => t);
}

/**
 * Undo for a deleted draft (2026-09-14): back to pending, as it was. Refused
 * when the thread already holds another pending draft, which the operator
 * asked for after deleting this one, or when the draft was never deleted.
 */
export function restoreDraft(db: Db, draftId: string, clock: () => number = now): DraftView {
  const v = getDraftView(db, draftId);
  if (!v) throw new Error(`draft not found: ${draftId}`);
  if (v.draft.status !== "skipped") throw new Error(`draft ${draftId} is not deleted (status=${v.draft.status})`);
  // A composed message has no thread, so nothing can have superseded it.
  const other = v.draft.threadId
    ? db
        .select({ id: drafts.id })
        .from(drafts)
        .where(and(eq(drafts.threadId, v.draft.threadId), eq(drafts.status, "pending")))
        .get()
    : undefined;
  if (other) throw new Error("This thread already has a newer draft.");
  const t = clock();
  db.update(drafts).set({ status: "pending", updatedAt: t }).where(eq(drafts.id, draftId)).run();
  recordAction(db, { kind: "restore", draftId, ...(v.replyTo ? { messageId: v.replyTo.id } : {}), payload: { from: "skipped" } }, () => t);
  return getDraftView(db, draftId)!;
}
