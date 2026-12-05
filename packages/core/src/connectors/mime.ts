/** Prefixes "Re: " once, whatever case the original subject used. */
export function replySubject(subject: string): string {
  return /^re:/i.test(subject.trim()) ? subject : `Re: ${subject}`;
}

function headerValue(s: string): string {
  if (/[\r\n]/.test(s)) throw new Error("header value contains a line break");
  return s;
}

/** RFC 2047 encodes a header word only when it carries non-ASCII characters. */
export function encodeHeaderWord(s: string): string {
  headerValue(s);
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) >= 0x80) return `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;
  }
  return s;
}

function validateAddress(addr: string): string {
  headerValue(addr);
  const atCount = (addr.match(/@/g) ?? []).length;
  if (atCount !== 1 || /\s/.test(addr)) throw new Error(`invalid recipient: ${addr}`);
  return addr;
}

/**
 * Validates every To/Cc/Bcc address. Shared by every provider's send path so
 * bad addresses are caught before hitting the network, regardless of
 * transport.
 *
 * Bcc is last and optional (2026-11-09) so that every caller written before
 * blind copies existed still compiles and still means what it meant. It is
 * checked exactly as closely as the other two: a blind copy is a real
 * recipient, so a typo there fails the send just as surely, and a newline
 * there is the oldest way there is to write a header into someone else's
 * mail.
 */
export function validateRecipients(to: string[], cc: string[], bcc: string[] = []): void {
  to.forEach(validateAddress);
  cc.forEach(validateAddress);
  bcc.forEach(validateAddress);
}
