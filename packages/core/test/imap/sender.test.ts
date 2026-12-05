import { describe, it, expect } from "vitest";
import { FakeSmtpClient } from "../helpers/fakeImap";
import { imapSender } from "../../src/imap/sender";

const reply = {
  replyToProviderMessageId: "INBOX:2",
  providerThreadId: "<root@x>",
  from: "me@example.com",
  to: ["bob@x.com"],
  cc: ["carol@x.com"],
  subject: "Re: Lunch",
  inReplyTo: "<m2@x>",
  body: "Yes, Friday.",
};

describe("imapSender", () => {
  it("sends over SMTP with threading headers and returns the server's message id", async () => {
    const smtp = new FakeSmtpClient();

    const r = await imapSender(smtp).sendReply(reply);

    expect(r.id).toBe("<sent-1@example.com>");
    expect(smtp.sent[0]).toEqual({
      from: "me@example.com",
      to: ["bob@x.com"],
      cc: ["carol@x.com"],
      subject: "Re: Lunch",
      text: "Yes, Friday.",
      inReplyTo: "<m2@x>",
      references: "<m2@x>",
    });
  });

  it("passes blind copies to nodemailer, which keeps them out of the headers", async () => {
    // nodemailer puts bcc in the SMTP envelope and writes no Bcc header, so
    // handing it the list is exactly what makes the copies blind. Asserted on
    // the reply path and the compose path, since each builds its own message.
    const smtp = new FakeSmtpClient();

    await imapSender(smtp).sendReply({ ...reply, bcc: ["dan@x.com"] });
    await imapSender(smtp).sendNew({ from: "me@example.com", to: ["bob@x.com"], cc: [], bcc: ["dan@x.com"], subject: "Hi", body: "Hello." });

    expect(smtp.sent[0]?.bcc).toEqual(["dan@x.com"]);
    expect(smtp.sent[1]?.bcc).toEqual(["dan@x.com"]);
  });

  it("leaves bcc off the message entirely when there are no blind copies", async () => {
    const smtp = new FakeSmtpClient();

    await imapSender(smtp).sendReply({ ...reply, bcc: [] });

    expect(smtp.sent[0]).not.toHaveProperty("bcc");
  });

  it("refuses a blind copy that cannot be an address, before anything is sent", async () => {
    const smtp = new FakeSmtpClient();

    await expect(imapSender(smtp).sendReply({ ...reply, bcc: ["not an address"] })).rejects.toThrow(/invalid recipient/);
    expect(smtp.sent).toHaveLength(0);
  });

  it("leaves the threading headers unset for a message with no parent", async () => {
    const smtp = new FakeSmtpClient();

    await imapSender(smtp).sendReply({ ...reply, inReplyTo: null });

    expect(smtp.sent[0]?.inReplyTo).toBeNull();
    expect(smtp.sent[0]?.references).toBeNull();
  });

  it("hands the draft's files to nodemailer as attachments", async () => {
    const smtp = new FakeSmtpClient();

    await imapSender(smtp).sendReply({
      ...reply,
      attachments: [{ filename: "invoice.pdf", mimeType: "application/pdf", bytes: Buffer.from("%PDF-1.4") }],
    });

    expect(smtp.sent[0]?.attachments).toEqual([{ filename: "invoice.pdf", content: Buffer.from("%PDF-1.4"), contentType: "application/pdf" }]);
  });

  it("sends a reply with no files without an attachments field at all", async () => {
    const smtp = new FakeSmtpClient();

    await imapSender(smtp).sendReply({ ...reply, attachments: [] });

    expect(smtp.sent[0]).not.toHaveProperty("attachments");
  });

  it("rejects an invalid recipient before anything reaches the server", async () => {
    const smtp = new FakeSmtpClient();

    await expect(imapSender(smtp).sendReply({ ...reply, to: ["not an address"] })).rejects.toThrow(/invalid recipient/);
    expect(smtp.sent).toHaveLength(0);
  });
});

/** A message that starts a conversation (compose, 2026-09-22): no In-Reply-To, no References. */
describe("imapSender.sendNew", () => {
  const compose = {
    from: "me@example.com",
    to: ["bob@x.com"],
    cc: ["carol@x.com"],
    subject: "Let's talk",
    body: "Hi Bob,",
  };

  it("sends over SMTP with no threading headers and returns the server's message id", async () => {
    const smtp = new FakeSmtpClient();

    const r = await imapSender(smtp).sendNew!(compose);

    expect(r.id).toBe("<sent-1@example.com>");
    expect(smtp.sent[0]).toEqual({
      from: "me@example.com",
      to: ["bob@x.com"],
      cc: ["carol@x.com"],
      subject: "Let's talk",
      text: "Hi Bob,",
      inReplyTo: null,
      references: null,
    });
  });

  it("passes the marked HTML through, when there is any", async () => {
    const smtp = new FakeSmtpClient();

    await imapSender(smtp).sendNew!({ ...compose, html: "<p>Hi <strong>Bob</strong>,</p>" });

    expect(smtp.sent[0]?.html).toBe("<p>Hi <strong>Bob</strong>,</p>");
  });

  it("hands the draft's files to nodemailer as attachments", async () => {
    const smtp = new FakeSmtpClient();

    await imapSender(smtp).sendNew!({
      ...compose,
      attachments: [{ filename: "invoice.pdf", mimeType: "application/pdf", bytes: Buffer.from("%PDF-1.4") }],
    });

    expect(smtp.sent[0]?.attachments).toEqual([{ filename: "invoice.pdf", content: Buffer.from("%PDF-1.4"), contentType: "application/pdf" }]);
  });

  it("sends a message with no files without an attachments field at all", async () => {
    const smtp = new FakeSmtpClient();

    await imapSender(smtp).sendNew!({ ...compose, attachments: [] });

    expect(smtp.sent[0]).not.toHaveProperty("attachments");
  });

  it("validates recipients before anything reaches the server", async () => {
    const smtp = new FakeSmtpClient();

    await expect(imapSender(smtp).sendNew!({ ...compose, to: ["not an address"] })).rejects.toThrow(/invalid recipient/);
    expect(smtp.sent).toHaveLength(0);
  });
});
