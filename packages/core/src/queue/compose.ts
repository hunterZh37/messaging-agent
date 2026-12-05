import { and, eq, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { now, type Db } from "../db/client";
import { accounts, drafts, messages, type DraftRow } from "../db/schema";
import { validateRecipients } from "../connectors/mime";
import { operatorAddresses } from "../accounts/aliases";

/**
 * A message that begins a conversation (operator, 2026-09-22: a compose button,
 * and Celeste able to draft a new email rather than only a reply).
 *
 * It is an ordinary pending draft with no thread and nothing it answers, so it
 * queues, previews, revises and sends through the one gate everything else
 * goes through. Nothing here reaches a provider: the send button does that.
 */

export interface ComposeInput {
  accountId: string;
  to: string[];
  cc?: string[];
  /** Blind copies (operator, 2026-11-09). Nobody on To or Cc is told these exist. */
  bcc?: string[];
  subject: string;
  text: string;
  /** What wrote it: a model's name, or "operator" when the words are the operator's own. */
  model?: string;
}

export function composeDraft(db: Db, input: ComposeInput, clock: () => number = now): DraftRow {
  const account = db.select().from(accounts).where(eq(accounts.id, input.accountId)).get();
  if (!account) throw new Error(`account not found: ${input.accountId}`);
  // Mail only for now: a chat has no subject, and its compose lands in its own
  // change (spec 2026-09-22) rather than being half-built here.
  if (account.provider === "imessage" || account.provider === "whatsapp") {
    throw new Error(`compose is not supported for ${account.provider} yet`);
  }
  const to = input.to.map((a) => a.trim()).filter(Boolean);
  const cc = (input.cc ?? []).map((a) => a.trim()).filter(Boolean);
  const bcc = (input.bcc ?? []).map((a) => a.trim()).filter(Boolean);
  // To is still the one that must hold somebody: a mail addressed only
  // blindly is a shape every provider treats differently, and the composer
  // asks for a To before it will let Send go anyway.
  if (to.length === 0) throw new Error("at least one To recipient is required");
  validateRecipients(to, cc, bcc);
  const subject = input.subject.trim();
  if (!subject) throw new Error("a subject is required");

  const t = clock();
  const row: DraftRow = {
    id: randomUUID(),
    threadId: null,
    replyToMessageId: null,
    accountId: account.id,
    subject,
    originalText: input.text,
    finalText: null,
    toAddresses: to,
    ccAddresses: cc,
    bccAddresses: bcc,
    status: "pending",
    mode: "new",
    model: input.model ?? "operator",
    sentProviderMessageId: null,
    error: null,
    createdAt: t,
    updatedAt: t,
  };
  db.insert(drafts).values(row).run();
  return row;
}

/**
 * Addresses this account has never exchanged a message with.
 *
 * A reply is implicitly safe: the other side wrote first. A composed message
 * has no such history, so the confirm dialog says plainly when an address is
 * new (spec 2026-09-22). A warning, not a block: the operator may well be
 * writing to someone for the first time on purpose.
 */
/**
 * `%` and `_` are legal in a local part, and in a LIKE pattern they are
 * wildcards. Unescaped, `a_min@corp.test` matched the stored
 * `admin@corp.test` and the warning stayed silent on exactly the lookalike
 * address it exists to catch (review, 2026-12-04).
 */
function likeLiteral(address: string): string {
  return address.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function firstContact(db: Db, accountId: string, addresses: string[]): string[] {
  const seen = new Set<string>();
  for (const address of addresses) {
    const a = address.trim().toLowerCase();
    if (!a || seen.has(a)) continue;
    const pattern = `%"${likeLiteral(a)}"%`;
    const hit = db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.accountId, accountId),
          or(
            sql`lower(${messages.fromAddress}) = ${a}`,
            // To and Cc are JSON arrays of addresses; a substring match on the
            // quoted address is exact enough for a warning and needs no table.
            sql`lower(${messages.toAddresses}) like ${pattern} escape '\\'`,
            sql`lower(${messages.ccAddresses}) like ${pattern} escape '\\'`,
          ),
        ),
      )
      .limit(1)
      .get();
    if (!hit) seen.add(a);
  }
  return [...seen];
}

/**
 * Addresses the operator has never *written to* from any of their accounts.
 *
 * `firstContact` asks a softer question — has this address ever appeared in
 * this one mailbox — and that was the wrong question for a mail the desktop
 * composes (review, 2026-12-04). One message from a stranger marks them
 * known, and a stranger who can send one message is precisely who plants an
 * instruction in mail `celeste_read_thread` will hand to a model. Outbound is
 * the stronger signal: the operator chose to write to this person once.
 *
 * Across every account, because the operator is one person. Somebody they
 * write to daily from another inbox is not a stranger, and a warning that
 * cries wolf is a warning nobody reads.
 */
export function neverWrittenTo(db: Db, addresses: string[]): string[] {
  const mine = operatorAddresses(db);
  const fresh = new Set<string>();
  for (const address of addresses) {
    const a = address.trim().toLowerCase();
    if (!a || fresh.has(a) || mine.has(a)) continue;
    const pattern = `%"${likeLiteral(a)}"%`;
    const hit = db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.isFromOperator, true),
          or(
            sql`lower(${messages.toAddresses}) like ${pattern} escape '\\'`,
            sql`lower(${messages.ccAddresses}) like ${pattern} escape '\\'`,
          ),
        ),
      )
      .limit(1)
      .get();
    if (!hit) fresh.add(a);
  }
  return [...fresh];
}
