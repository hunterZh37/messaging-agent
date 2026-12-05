/**
 * The footer on every mail Celeste sends (operator, 2026-12-04: "a little
 * footer ... subtly, and people can click on Celeste and it will take them to
 * the github link").
 *
 * The words live under `@messaging-agent/core/text`, which is the half of
 * core a browser may import: the send preview has to draw the same footer the
 * send writes, and pulling the whole of core into a client component drags
 * better-sqlite3 in with it. The lookup that needs the database stays in
 * `connectors/footer.ts`.
 *
 * Two things it tells the person reading: a machine wrote the words, and a
 * human read them before they went. Both are true of every send here — the
 * queue has no path that does not go past the operator.
 */

/** Where "Celeste" points. */
export const CELESTE_URL = "https://github.com/hunterZh37/messaging-agent";

/** The `model` a draft carries when the operator typed it themselves. */
export const OPERATOR_MODEL = "operator";

/** The `model` a draft carries when Claude Desktop wrote it over MCP (2026-12-04). */
export const DESKTOP_MODEL = "claude-desktop";

/** `Hunter` -> `Hunter's`, and a name already ending in s keeps the bare apostrophe. */
function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

export function footerSentence(name: string | null): string {
  return name
    ? `This email is reviewed by ${name} and sent by ${possessive(name)} personal messaging agent, Celeste.`
    : "This email is reviewed by the sender and sent by their personal messaging agent, Celeste.";
}

const escape = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The plain-text half. `-- ` on its own line is the signature delimiter every
 * mail client knows: most fold it away, and the ones that do not show it
 * small and last. That is the whole of "subtly" in a format with no styling.
 */
export function footerText(name: string | null): string {
  return `-- \n${footerSentence(name)}\n${CELESTE_URL}`;
}

/**
 * The HTML half, where "Celeste" is the link. Inline styles only: a mail
 * client strips a stylesheet and keeps an attribute.
 */
export function footerHtml(name: string | null): string {
  const sentence = escape(footerSentence(name));
  const linked = sentence.replace(
    "Celeste.",
    `<a href="${CELESTE_URL}" style="color:#8a8a8a">Celeste</a>.`,
  );
  return `<p style="margin:24px 0 0;padding-top:8px;border-top:1px solid #e6e6e6;color:#8a8a8a;font-size:12px;line-height:1.5">${linked}</p>`;
}
