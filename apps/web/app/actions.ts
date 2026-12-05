"use server";

import {
  composeDraft,
  composeText,
  operatorNameFor,
  connectorForAccount,
  createDrafter,
  firstContact,
  fixGrammar,
  formatModelRef,
  getDraftView,
  listDraftAttachments,
  loadPipelineInputs,
  providerForRole,
  recordDraftRevision,
  reviseDraft,
  sendDraft,
  skipDraft,
  storeSentReply,
  suggestRecipients,
  schema,
  restoreDraft,
  type DraftRow,
  type DraftView,
  type RecipientSuggestion,
} from "@messaging-agent/core";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { core } from "@/lib/core";

type Result = { ok: true } | { ok: false; error: string };

export async function sendAction(input: { draftId: string; finalText: string; to: string[]; cc: string[]; bcc?: string[] }): Promise<Result> {
  const { cfg, db } = core();
  const v = getDraftView(db, input.draftId);
  if (!v) return { ok: false, error: "Draft not found" };
  try {
    const sent = await sendDraft(db, connectorForAccount(cfg, db, v.account).sender, input);
    // In the thread now, not after the next sync of Sent (2026-09-15). The
    // send has already gone: a copy that will not store is logged, never
    // reported as a failed send.
    try {
      // A composed message has no thread to echo into (spec 2026-09-22): the
      // sent mail only appears once the next sync brings the provider's own
      // copy back, same as any local echo that cannot be built yet.
      const thread = v.draft.threadId
        ? db.select({ providerThreadId: schema.threads.providerThreadId }).from(schema.threads).where(eq(schema.threads.id, v.draft.threadId)).get()
        : undefined;
      if (thread) await storeSentReply(db, cfg, {
        account: v.account,
        providerThreadId: thread.providerThreadId,
        draftId: v.draft.id,
        subject: v.replySubject,
        to: input.to,
        cc: input.cc,
        text: input.finalText,
        // What they attached, pointing at the blobs it was already kept in,
        // so the chips are on the message the moment it goes rather than
        // whenever the provider's copy comes back (operator, 2026-09-30).
        attachments: v.attachments.map((a) => ({ filename: a.filename, mimeType: a.mimeType, size: a.size, sha256: a.sha256, path: a.path })),
        rfcMessageId: v.account.provider === "imap" && sent.providerMessageId.startsWith("<") ? sent.providerMessageId : null,
        sentAt: Date.now(),
      });
    } catch (err) {
      console.error(`sendAction: the sent reply will show after the next sync: ${(err as Error).message}`);
    }
    // What the send just changed, said out loud the way every other action
    // here says it (operator, 2026-10-04: "the sent email does not show up in
    // the Sent inbox automatically. I have to refresh it"). This file was the
    // only one in the app that changed something and told Next nothing, and
    // nothing anywhere had ever marked Sent stale.
    revalidatePath("/sent");
    revalidatePath("/drafts");
    revalidatePath("/inbox");
    if (v.draft.threadId) revalidatePath(`/inbox/${v.draft.threadId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** Undo for a deleted draft (2026-09-14): the card comes back as it was. */
export async function restoreDraftAction(draftId: string): Promise<{ ok: true; view: DraftView } | { ok: false; error: string }> {
  try {
    return { ok: true, view: restoreDraft(core().db, draftId) };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function skipAction(draftId: string): Promise<Result> {
  try {
    skipDraft(core().db, draftId);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * A rewrite of the open draft, asked for in the Ask panel (spec 8, 2026-09-10;
 * the card's own field went on 2026-09-14): the operator's
 * instruction and the text on the card go to the drafter, and the whole
 * rewritten body comes back. Nothing is saved to the draft and nothing is
 * sent: the card shows the result with an Undo, and the operator decides.
 */
export async function reviseAction(input: { draftId: string; current: string; instruction: string }): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  try {
    const { cfg, db } = core();
    const { voice } = await loadPipelineInputs(cfg);
    const { text } = await reviseDraft(db, createDrafter(cfg, db, { ref: input.draftId }), voice, input.draftId, input.current, input.instruction);
    return { ok: true, text };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * "Fix grammar" on a draft card (operator, 2026-09-25). Their own words come
 * back with the mistakes taken out and nothing else touched; a reply that has
 * been rewritten rather than corrected is refused in core, and the card keeps
 * what it had. Local by default, so pressing it often costs nothing.
 *
 * The card holds the result with Undo beside it, like every other change to a
 * draft: nothing is written to the draft row until it is sent.
 */
export async function fixGrammarAction(input: {
  draftId: string;
  current: string;
}): Promise<{ ok: true; text: string; changed: boolean; refused?: string } | { ok: false; error: string }> {
  try {
    const { cfg, db } = core();
    const provider = providerForRole("grammar", cfg, db, { ref: input.draftId });
    const result = await fixGrammar(provider, input.current);
    return { ok: true, text: result.text, changed: result.changed, ...(result.refused ? { refused: result.refused } : {}) };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * "Apply to draft" in the Ask panel, clicked (spec 10c, 2026-09-10). The
 * text came back with Celeste's answer, so there is no model to call here:
 * this only writes down what the card has just taken, under the question
 * that produced it, so `draft_revisions` reads the same whether the
 * operator typed into the card's field or asked in the panel.
 */
export async function recordAppliedRevisionAction(input: {
  draftId: string;
  before: string;
  after: string;
  question: string;
  model?: string | null;
}): Promise<Result> {
  try {
    recordDraftRevision(core().db, {
      draftId: input.draftId,
      instruction: `from Ask Celeste: ${input.question.trim()}`,
      before: input.before,
      after: input.after,
      model: input.model?.trim() || "ask-celeste",
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * The files on a draft, for a card that has to paint its chip row again: the
 * Ask panel can put a file the operator gave Celeste onto the open draft, and
 * the card that owns the chips did not do it (spec 10c, 2026-09-10). Only
 * what a chip shows, as everywhere else.
 */
export async function listDraftAttachmentsAction(draftId: string): Promise<{ id: string; filename: string; mimeType: string; size: number }[]> {
  return listDraftAttachments(core().db, draftId).map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size }));
}

/**
 * The Compose button (spec 2026-09-22): a draft with no thread and nothing it
 * answers, written straight to the queue through `composeDraft`. `model` says
 * who wrote the words on the card at the moment it is added — the drafter's
 * ref when Draft with Celeste filled it and the operator never asked her
 * again, "operator" otherwise — the same distinction a reply's `draft.model`
 * already carries.
 */
export async function composeDraftAction(input: {
  accountId: string;
  to: string[];
  cc: string[];
  /** Blind copies (operator, 2026-11-09). Nobody on To or Cc is told these exist. */
  bcc?: string[];
  subject: string;
  text: string;
  model?: string;
}): Promise<{ ok: true; draftId: string; view: DraftView } | { ok: false; error: string }> {
  try {
    const db = core().db;
    const draft: DraftRow = composeDraft(db, input);
    // The card the composer shows before it goes: one button now sends from
    // here rather than parking the mail in the queue first (operator,
    // 2026-09-23: "don't make two steps ... just have a button that says Send").
    const view = getDraftView(db, draft.id);
    if (!view) return { ok: false, error: "the draft could not be read back" };
    return { ok: true, draftId: draft.id, view };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}


/**
 * The compose draft read back after its files have gone on, so the card that
 * shows what will arrive shows them too (2026-10-14). `composeDraftAction`
 * answers before the upload, which is the only reason this exists.
 */
export async function composeViewAction(draftId: string): Promise<DraftView | null> {
  return getDraftView(core().db, draftId) ?? null;
}

export async function draftWithCelesteAction(input: {
  accountId: string;
  to: string[];
  cc: string[];
  subject: string;
  instruction: string;
}): Promise<{ ok: true; text: string; model: string } | { ok: false; error: string }> {
  const instruction = input.instruction.trim();
  if (!instruction) return { ok: false, error: "Say what the email should tell them." };
  try {
    const { cfg, db } = core();
    const { voice } = await loadPipelineInputs(cfg);
    const provider = providerForRole("drafter", cfg, db, { ref: "compose", accountId: input.accountId });
    // The words come from core, where the rules for writing mail live, so a
    // composed mail and a reply are held to the same ones.
    const text = await composeText(provider, voice, {
      instruction,
      fromName: operatorNameFor(db, input.accountId),
      subject: input.subject,
      to: input.to,
      ...(input.cc.length > 0 ? { cc: input.cc } : {}),
    });
    return { ok: true, text, model: formatModelRef(provider.ref) };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Who on a composed draft has never been written to from this account, for
 * the confirm dialog's warning (spec 2026-09-22: "the confirm dialog says
 * when this is the first message ever sent to an address"). A reply is
 * implicitly safe — the other side wrote first — so only a composed draft
 * asks.
 */
export async function firstContactAction(accountId: string, addresses: string[]): Promise<string[]> {
  if (addresses.length === 0) return [];
  return firstContact(core().db, accountId, addresses);
}

/**
 * Autofill for To/Cc (operator, 2026-09-23: "type in the first half of a
 * contact name or email address" and get everyone it could mean). No
 * account picked yet means nobody to rank first and nothing worth showing.
 */
export async function suggestRecipientsAction(query: string, accountId: string): Promise<RecipientSuggestion[]> {
  // Before an account is chosen there is nothing to rank by, but the operator
  // is already typing a name: answer without the account bias rather than
  // looking broken (review, 2026-09-23).
  return suggestRecipients(core().db, { query, ...(accountId ? { accountId } : {}), limit: 8 });
}
