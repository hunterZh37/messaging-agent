import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { testDb } from "../helpers/db";
import { accounts, drafts, messages } from "../../src/db/schema";
import { composeDraft, firstContact, neverWrittenTo } from "../../src/queue/compose";

function seedAccounts(db: ReturnType<typeof testDb>) {
  db.insert(accounts).values([
    { id: "a1", provider: "imap", email: "me@example.com", displayName: null, createdAt: 1 },
    { id: "a2", provider: "outlook", email: "work@example.com", displayName: null, createdAt: 1 },
    { id: "im", provider: "imessage", email: "messages:me", displayName: null, createdAt: 1 },
    { id: "wa", provider: "whatsapp", email: "whatsapp:1", displayName: null, createdAt: 1 },
  ]).run();
}

describe("composeDraft", () => {
  it("writes a pending draft with mode new, no thread, no reply-to, its own account and subject", () => {
    const db = testDb();
    seedAccounts(db);

    const row = composeDraft(db, { accountId: "a1", to: ["bob@x.com"], subject: "Hello", text: "Hi Bob." }, () => 1000);

    expect(row).toMatchObject({
      threadId: null,
      replyToMessageId: null,
      accountId: "a1",
      subject: "Hello",
      originalText: "Hi Bob.",
      toAddresses: ["bob@x.com"],
      ccAddresses: [],
      status: "pending",
      mode: "new",
      model: "operator",
      createdAt: 1000,
      updatedAt: 1000,
    });
    const stored = db.select().from(drafts).where(eq(drafts.id, row.id)).get();
    expect(stored).toMatchObject({ accountId: "a1", subject: "Hello", mode: "new" });
  });

  it("stores blind copies, trimmed and blank-free, beside To and Cc", () => {
    const db = testDb();
    seedAccounts(db);
    const row = composeDraft(db, {
      accountId: "a1",
      to: ["bob@x.com"],
      cc: ["carol@x.com"],
      bcc: [" dan@x.com ", "", "  ", "erin@x.com"],
      subject: "Hello",
      text: "Hi.",
    });
    expect(row.bccAddresses).toEqual(["dan@x.com", "erin@x.com"]);
    const stored = db.select().from(drafts).where(eq(drafts.id, row.id)).get();
    expect(stored?.bccAddresses).toEqual(["dan@x.com", "erin@x.com"]);
  });

  it("leaves blind copies empty when none were given", () => {
    const db = testDb();
    seedAccounts(db);
    const row = composeDraft(db, { accountId: "a1", to: ["bob@x.com"], subject: "Hello", text: "Hi." });
    expect(row.bccAddresses).toEqual([]);
  });

  it("refuses a blind copy that cannot be an address", () => {
    const db = testDb();
    seedAccounts(db);
    expect(() =>
      composeDraft(db, { accountId: "a1", to: ["bob@x.com"], bcc: ["not an address"], subject: "Hello", text: "Hi." }),
    ).toThrow(/invalid recipient/);
  });

  it("carries the model name it was drafted by, when given one", () => {
    const db = testDb();
    seedAccounts(db);
    const row = composeDraft(db, { accountId: "a1", to: ["bob@x.com"], subject: "Hello", text: "Hi.", model: "gpt-5" });
    expect(row.model).toBe("gpt-5");
  });

  it("trims whitespace off To and Cc addresses and drops blanks", () => {
    const db = testDb();
    seedAccounts(db);
    const row = composeDraft(db, {
      accountId: "a1",
      to: [" bob@x.com ", "", "  "],
      cc: [" carol@x.com ", ""],
      subject: "  Hello  ",
      text: "Hi.",
    });
    expect(row.toAddresses).toEqual(["bob@x.com"]);
    expect(row.ccAddresses).toEqual(["carol@x.com"]);
    // The subject itself is trimmed too.
    expect(row.subject).toBe("Hello");
  });

  it("rejects an empty To", () => {
    const db = testDb();
    seedAccounts(db);
    expect(() => composeDraft(db, { accountId: "a1", to: [], subject: "Hello", text: "Hi." })).toThrow(/To recipient/);
    expect(() => composeDraft(db, { accountId: "a1", to: ["   "], subject: "Hello", text: "Hi." })).toThrow(/To recipient/);
  });

  it("rejects an empty subject", () => {
    const db = testDb();
    seedAccounts(db);
    expect(() => composeDraft(db, { accountId: "a1", to: ["bob@x.com"], subject: "", text: "Hi." })).toThrow(/subject/);
    expect(() => composeDraft(db, { accountId: "a1", to: ["bob@x.com"], subject: "   ", text: "Hi." })).toThrow(/subject/);
  });

  it("rejects an unknown account", () => {
    const db = testDb();
    seedAccounts(db);
    expect(() => composeDraft(db, { accountId: "gone", to: ["bob@x.com"], subject: "Hello", text: "Hi." })).toThrow(/account not found/);
  });

  it("rejects a bad address", () => {
    const db = testDb();
    seedAccounts(db);
    expect(() => composeDraft(db, { accountId: "a1", to: ["not an address"], subject: "Hello", text: "Hi." })).toThrow(/invalid recipient/);
    expect(() => composeDraft(db, { accountId: "a1", to: ["bob@x.com"], cc: ["also bad"], subject: "Hello", text: "Hi." })).toThrow(/invalid recipient/);
  });

  it("refuses an imessage account with a clear message", () => {
    const db = testDb();
    seedAccounts(db);
    expect(() => composeDraft(db, { accountId: "im", to: ["bob@x.com"], subject: "Hello", text: "Hi." })).toThrow(
      "compose is not supported for imessage yet",
    );
  });

  it("refuses a whatsapp account with a clear message", () => {
    const db = testDb();
    seedAccounts(db);
    expect(() => composeDraft(db, { accountId: "wa", to: ["bob@x.com"], subject: "Hello", text: "Hi." })).toThrow(
      "compose is not supported for whatsapp yet",
    );
  });

  it("works for an outlook account too, not only imap", () => {
    const db = testDb();
    seedAccounts(db);
    const row = composeDraft(db, { accountId: "a2", to: ["bob@x.com"], subject: "Hello", text: "Hi." });
    expect(row.accountId).toBe("a2");
  });
});

describe("firstContact", () => {
  function seedMessages(db: ReturnType<typeof testDb>) {
    seedAccounts(db);
    db.insert(messages).values([
      {
        id: "a1:m1", accountId: "a1", providerMessageId: "m1", threadId: "a1:t1", rfcMessageId: "<m1@x>",
        fromAddress: "bob@x.com", fromName: null, toAddresses: ["me@example.com"], ccAddresses: [],
        subject: "Hi", bodyText: "hello", snippet: null, attachmentNames: [], isFromOperator: false, sentAt: 100, receivedAt: 100,
      },
      {
        id: "a1:m2", accountId: "a1", providerMessageId: "m2", threadId: "a1:t2", rfcMessageId: "<m2@x>",
        fromAddress: "me@example.com", fromName: null, toAddresses: ["carol@x.com"], ccAddresses: ["dave@x.com"],
        subject: "Hi", bodyText: "hello", snippet: null, attachmentNames: [], isFromOperator: true, sentAt: 200, receivedAt: 200,
      },
      // Same address, but a different account: should not count for a1.
      {
        id: "a2:m1", accountId: "a2", providerMessageId: "m1", threadId: "a2:t1", rfcMessageId: "<a2m1@x>",
        fromAddress: "erin@x.com", fromName: null, toAddresses: ["work@example.com"], ccAddresses: [],
        subject: "Hi", bodyText: "hello", snippet: null, attachmentNames: [], isFromOperator: false, sentAt: 100, receivedAt: 100,
      },
    ]).run();
  }

  it("returns addresses never exchanged with, on this account", () => {
    const db = testDb();
    seedMessages(db);
    expect(firstContact(db, "a1", ["frank@x.com"])).toEqual(["frank@x.com"]);
  });

  it("finds an address that appears as a message's from address", () => {
    const db = testDb();
    seedMessages(db);
    expect(firstContact(db, "a1", ["bob@x.com"])).toEqual([]);
  });

  it("finds an address in the JSON toAddresses array", () => {
    const db = testDb();
    seedMessages(db);
    expect(firstContact(db, "a1", ["carol@x.com"])).toEqual([]);
  });

  it("finds an address in the JSON ccAddresses array", () => {
    const db = testDb();
    seedMessages(db);
    expect(firstContact(db, "a1", ["dave@x.com"])).toEqual([]);
  });

  it("is case-insensitive", () => {
    const db = testDb();
    seedMessages(db);
    expect(firstContact(db, "a1", ["BOB@X.COM"])).toEqual([]);
    expect(firstContact(db, "a1", ["Carol@X.Com"])).toEqual([]);
  });

  it("scopes by account: an address seen on another account is still first contact here", () => {
    const db = testDb();
    seedMessages(db);
    expect(firstContact(db, "a1", ["erin@x.com"])).toEqual(["erin@x.com"]);
    expect(firstContact(db, "a2", ["erin@x.com"])).toEqual([]);
  });

  it("dedupes the addresses it returns", () => {
    const db = testDb();
    seedMessages(db);
    expect(firstContact(db, "a1", ["frank@x.com", "Frank@X.Com", " frank@x.com "])).toEqual(["frank@x.com"]);
  });

  it("skips blank addresses", () => {
    const db = testDb();
    seedMessages(db);
    expect(firstContact(db, "a1", ["", "   "])).toEqual([]);
  });
});

describe("firstContact, against a LIKE wildcard", () => {
  function seedKnown(db: ReturnType<typeof testDb>) {
    seedAccounts(db);
    db.insert(messages).values({
      id: "a1:m1", accountId: "a1", providerMessageId: "m1", threadId: "a1:t1", rfcMessageId: "<m1@x>",
      fromAddress: "boss@x.com", fromName: null, toAddresses: ["admin@corp.test"], ccAddresses: [],
      subject: "Hi", bodyText: "hello", snippet: null, attachmentNames: [], isFromOperator: false, sentAt: 100, receivedAt: 100,
    }).run();
  }

  /**
   * `_` and `%` are legal in a local part and were wildcards in the stored
   * pattern, so a typo-squat lookalike matched the real address and the
   * warning stayed silent on the one recipient it most needed to flag
   * (review, 2026-12-04).
   */
  it("does not let a lookalike address pass as one already known", () => {
    const db = testDb();
    seedKnown(db);
    expect(firstContact(db, "a1", ["a_min@corp.test"])).toEqual(["a_min@corp.test"]);
    expect(firstContact(db, "a1", ["%@corp.test"])).toEqual(["%@corp.test"]);
    expect(firstContact(db, "a1", ["adm%n@corp.test"])).toEqual(["adm%n@corp.test"]);
  });

  it("still finds the address it really is", () => {
    const db = testDb();
    seedKnown(db);
    expect(firstContact(db, "a1", ["admin@corp.test"])).toEqual([]);
  });
});

describe("neverWrittenTo", () => {
  function seed(db: ReturnType<typeof testDb>) {
    seedAccounts(db);
    db.insert(messages).values([
      // Someone who wrote to the operator and was never answered.
      {
        id: "a1:in", accountId: "a1", providerMessageId: "in", threadId: "a1:t1", rfcMessageId: "<in@x>",
        fromAddress: "stranger@x.com", fromName: null, toAddresses: ["me@example.com"], ccAddresses: [],
        subject: "Hi", bodyText: "hello", snippet: null, attachmentNames: [], isFromOperator: false, sentAt: 100, receivedAt: 100,
      },
      // Someone the operator wrote to, from their other account.
      {
        id: "a2:out", accountId: "a2", providerMessageId: "out", threadId: "a2:t1", rfcMessageId: "<out@x>",
        fromAddress: "work@example.com", fromName: null, toAddresses: ["carol@x.com"], ccAddresses: ["dave@x.com"],
        subject: "Hi", bodyText: "hello", snippet: null, attachmentNames: [], isFromOperator: true, sentAt: 200, receivedAt: 200,
      },
    ]).run();
  }

  it("counts somebody the operator has written to, from any of their accounts", () => {
    const db = testDb();
    seed(db);
    expect(neverWrittenTo(db, ["carol@x.com"])).toEqual([]);
    expect(neverWrittenTo(db, ["dave@x.com"])).toEqual([]);
  });

  it("still names somebody who has only ever written to the operator", () => {
    const db = testDb();
    seed(db);
    expect(neverWrittenTo(db, ["stranger@x.com"])).toEqual(["stranger@x.com"]);
  });

  it("says nothing about the operator's own addresses", () => {
    const db = testDb();
    seed(db);
    expect(neverWrittenTo(db, ["me@example.com", "work@example.com"])).toEqual([]);
  });

  it("names each address once, however it is spelled", () => {
    const db = testDb();
    seed(db);
    expect(neverWrittenTo(db, ["new@x.com", "NEW@x.com", " new@x.com "])).toEqual(["new@x.com"]);
  });

  it("is not switched off by a wildcard either", () => {
    const db = testDb();
    seed(db);
    expect(neverWrittenTo(db, ["car_l@x.com"])).toEqual(["car_l@x.com"]);
  });
});
