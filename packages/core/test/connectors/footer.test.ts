import { describe, expect, it } from "vitest";
import { testDb } from "../helpers/db";
import { accounts, messages } from "../../src/db/schema";
import { CELESTE_URL, footerHtml, footerName, footerSentence, footerText } from "../../src/connectors/footer";

function seed(db: ReturnType<typeof testDb>, opts: { fromName?: string | null; displayName?: string | null } = {}) {
  db.insert(accounts)
    .values({ id: "a1", provider: "imap", email: "me@example.test", displayName: opts.displayName ?? null, createdAt: 1 })
    .run();
  db.insert(messages)
    .values({
      id: "m1",
      accountId: "a1",
      providerMessageId: "pm1",
      threadId: "t1",
      rfcMessageId: null,
      fromName: opts.fromName ?? null,
      fromAddress: "me@example.test",
      toAddresses: ["bob@x.com"],
      ccAddresses: [],
      snippet: null,
      attachmentNames: [],
      subject: "s",
      bodyText: "b",
      isFromOperator: true,
      sentAt: 10,
      receivedAt: 10,
    })
    .run();
}

describe("footerName", () => {
  it("is the first word of the name this account's own mail goes out under", () => {
    const db = testDb();
    seed(db, { fromName: "Alex Rivera" });
    expect(footerName(db, "a1")).toBe("Alex");
  });

  it("falls back to the account's display name", () => {
    const db = testDb();
    seed(db, { fromName: null, displayName: "Alex Rivera" });
    expect(footerName(db, "a1")).toBe("Alex");
  });

  it("is null when nothing names them, rather than guessing from the address", () => {
    const db = testDb();
    seed(db);
    expect(footerName(db, "a1")).toBeNull();
  });

  it("is null for an account that does not exist", () => {
    const db = testDb();
    expect(footerName(db, "nope")).toBeNull();
  });
});

describe("footerSentence", () => {
  it("names the operator twice: who read it, and whose agent sent it", () => {
    expect(footerSentence("Alex")).toBe(
      "This email is reviewed by Alex and sent by Alex's personal messaging agent, Celeste.",
    );
  });

  it("gives a name already ending in s the bare apostrophe", () => {
    expect(footerSentence("Chris")).toContain("Chris' personal messaging agent");
  });

  it("says the same thing without a name rather than leaving a gap", () => {
    expect(footerSentence(null)).toBe(
      "This email is reviewed by the sender and sent by their personal messaging agent, Celeste.",
    );
  });
});

describe("footerText", () => {
  it("opens with the signature delimiter, so a mail client can fold it away", () => {
    expect(footerText("Alex").startsWith("-- \n")).toBe(true);
  });

  it("spells the link out, because plain text has nothing to click", () => {
    expect(footerText("Alex")).toContain(CELESTE_URL);
  });
});

describe("footerHtml", () => {
  it("puts the link on the word Celeste and nowhere else", () => {
    const html = footerHtml("Alex");
    expect(html).toContain(`<a href="${CELESTE_URL}" style="color:#8a8a8a">Celeste</a>.`);
    expect(html.match(/<a /g)).toHaveLength(1);
  });

  it("links the word even when nobody is named", () => {
    expect(footerHtml(null)).toContain(">Celeste</a>.");
  });

  it("escapes a name that would otherwise close the tag", () => {
    const html = footerHtml('Al<script>"x');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });

  it("styles itself inline, because a mail client drops a stylesheet", () => {
    expect(footerHtml("Alex")).toContain("font-size:12px");
  });
});
