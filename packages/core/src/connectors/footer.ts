import { and, desc, eq, isNotNull } from "drizzle-orm";
import type { Db } from "../db/client";
import { accounts, messages } from "../db/schema";

export { CELESTE_URL, DESKTOP_MODEL, OPERATOR_MODEL, footerHtml, footerSentence, footerText } from "../text/footer";

/**
 * What to call the operator in the footer: the first word of the name their
 * own sent mail goes out under. Their full name signs the mail already; the
 * footer is a sentence about a person, and a sentence uses a first name.
 *
 * Null when this account has never sent anything with a name on it, and the
 * wording in `text/footer.ts` then says the same thing without one rather
 * than guessing a name out of the address.
 */
export function footerName(db: Db, accountId: string): string | null {
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!account) return null;
  const own = db
    .select({ name: messages.fromName })
    .from(messages)
    .where(and(eq(messages.accountId, accountId), eq(messages.fromAddress, account.email), isNotNull(messages.fromName)))
    .orderBy(desc(messages.sentAt))
    .limit(1)
    .get();
  const full = (own?.name ?? account.displayName ?? "").trim();
  const first = full.split(/\s+/)[0] ?? "";
  return first || null;
}
