import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@messaging-agent/core";
import { fixture } from "./helpers";
import { TOOLS, callTool } from "../src/tools";
import { STAGING_TTL_MS } from "../src/staging";

describe("celeste_search_messages", () => {
  it("finds a message by a word in its body", async () => {
    const { deps } = fixture();
    const out = await callTool(deps, "celeste_search_messages", { query: "cPanel" });
    expect(out).toContain("nathan@example.test");
    expect(out).toContain("thread: t1");
  });

  it("says plainly when nothing matches", async () => {
    const { deps } = fixture();
    const out = await callTool(deps, "celeste_search_messages", { query: "zeppelin" });
    expect(out).toContain("No message matches");
  });

  it("refuses a missing query rather than searching for nothing", async () => {
    const { deps } = fixture();
    await expect(callTool(deps, "celeste_search_messages", {})).rejects.toThrow(/query is required/);
  });
});

describe("celeste_read_thread", () => {
  it("reads the conversation and names the draft waiting on it", async () => {
    const { deps } = fixture();
    const out = await callTool(deps, "celeste_read_thread", { threadId: "t1" });
    expect(out).toContain("Can you add two co-owners");
    expect(out).toContain("A draft reply is already waiting: d1");
  });

  it("does not invent a thread it cannot find", async () => {
    const { deps } = fixture();
    expect(await callTool(deps, "celeste_read_thread", { threadId: "nope" })).toContain("No thread with id nope");
  });
});

describe("celeste_list_drafts", () => {
  it("lists the pending draft with its recipients and text", async () => {
    const { deps } = fixture();
    const out = await callTool(deps, "celeste_list_drafts", {});
    expect(out).toContain("draft d1 (reply");
    expect(out).toContain("to: nathan@example.test");
    expect(out).toContain("cc: books@example.test");
    expect(out).toContain("send me their addresses");
  });
});

describe("celeste_prepare_send", () => {
  it("sends nothing at all", async () => {
    const { deps, sender, db } = fixture();
    await callTool(deps, "celeste_prepare_send", { draftId: "d1" });
    expect(sender.replyCalls).toEqual([]);
    expect(sender.newCalls).toEqual([]);
    expect(db.select().from(schema.drafts).where(eq(schema.drafts.id, "d1")).get()?.status).toBe("pending");
  });

  it("writes out the mail that will go, and says it has not gone", async () => {
    const { deps } = fixture();
    const out = await callTool(deps, "celeste_prepare_send", { draftId: "d1" });
    expect(out).toContain("NOTHING HAS BEEN SENT");
    expect(out).toContain("From:    Me <me@example.test>");
    expect(out).toContain("To:      nathan@example.test");
    expect(out).toContain("Cc:      books@example.test");
    expect(out).toContain("send me their addresses");
    expect(out).toContain("token: tok-1");
  });

  it("shows a blind copy on its own labelled line", async () => {
    const { deps } = fixture();
    const out = await callTool(deps, "celeste_prepare_send", { draftId: "d1", bcc: ["books@example.test"] });
    expect(out).toContain("Bcc:     books@example.test   (hidden from the others)");
  });

  it("refuses an address that is not one", async () => {
    const { deps, sender } = fixture();
    await expect(callTool(deps, "celeste_prepare_send", { draftId: "d1", to: ["not an address"] })).rejects.toThrow();
    expect(sender.replyCalls).toEqual([]);
  });

  it("refuses an empty message", async () => {
    const { deps } = fixture();
    await expect(callTool(deps, "celeste_prepare_send", { draftId: "d1", text: "   " })).rejects.toThrow(/empty message/);
  });

  it("refuses a draft with nobody in To", async () => {
    const { deps } = fixture();
    await expect(callTool(deps, "celeste_prepare_send", { draftId: "d1", to: [] })).rejects.toThrow(/To recipient/);
  });

  it("refuses a chat draft, naming where to send it instead", async () => {
    const { deps, db } = fixture();
    db.update(schema.accounts).set({ provider: "imessage" }).where(eq(schema.accounts.id, "a1")).run();
    await expect(callTool(deps, "celeste_prepare_send", { draftId: "d1" })).rejects.toThrow(/sends mail only/);
  });

  it("refuses a draft that is no longer waiting", async () => {
    const { deps, db } = fixture();
    db.update(schema.drafts).set({ status: "sent" }).where(eq(schema.drafts.id, "d1")).run();
    await expect(callTool(deps, "celeste_prepare_send", { draftId: "d1" })).rejects.toThrow(/not waiting any more/);
  });
});

describe("celeste_confirm_send", () => {
  it("sends exactly what prepare showed, and nothing it was told afterwards", async () => {
    const { deps, sender } = fixture();
    await callTool(deps, "celeste_prepare_send", { draftId: "d1", text: "Agreed, send them over." });
    const out = await callTool(deps, "celeste_confirm_send", { token: "tok-1" });
    expect(sender.replyCalls).toHaveLength(1);
    const call = sender.replyCalls[0] as { to: string[]; cc: string[]; body: string };
    expect(call.to).toEqual(["nathan@example.test"]);
    // The words are exactly the ones staged; the footer after them is added by
    // the send itself and shown in the prepare preview (2026-12-04).
    expect(call.body).toMatch(/^Agreed, send them over\.\n\n-- \n/);
    expect(call.body).toContain("personal messaging agent, Celeste.");
    expect(out).toContain("Sent.");
  });

  it("marks the draft sent, so it leaves the queue", async () => {
    const { deps, db } = fixture();
    await callTool(deps, "celeste_prepare_send", { draftId: "d1" });
    await callTool(deps, "celeste_confirm_send", { token: "tok-1" });
    expect(db.select().from(schema.drafts).where(eq(schema.drafts.id, "d1")).get()?.status).toBe("sent");
  });

  it("carries the blind copy through to the sender", async () => {
    const { deps, sender } = fixture();
    await callTool(deps, "celeste_prepare_send", { draftId: "d1", bcc: ["books@example.test"] });
    await callTool(deps, "celeste_confirm_send", { token: "tok-1" });
    expect((sender.replyCalls[0] as { bcc?: string[] }).bcc).toEqual(["books@example.test"]);
  });

  it("will not send twice on one token", async () => {
    const { deps, sender } = fixture();
    await callTool(deps, "celeste_prepare_send", { draftId: "d1" });
    await callTool(deps, "celeste_confirm_send", { token: "tok-1" });
    await expect(callTool(deps, "celeste_confirm_send", { token: "tok-1" })).rejects.toThrow(/unknown or has expired/);
    expect(sender.replyCalls).toHaveLength(1);
  });

  it("refuses a token nobody minted", async () => {
    const { deps, sender } = fixture();
    await expect(callTool(deps, "celeste_confirm_send", { token: "made-up" })).rejects.toThrow(/unknown or has expired/);
    expect(sender.replyCalls).toEqual([]);
  });

  it("refuses a token that went stale while nobody confirmed it", async () => {
    let t = 1_000;
    const { deps, sender } = fixture({ clock: () => t });
    await callTool(deps, "celeste_prepare_send", { draftId: "d1" });
    t += STAGING_TTL_MS + 1;
    await expect(callTool(deps, "celeste_confirm_send", { token: "tok-1" })).rejects.toThrow(/unknown or has expired/);
    expect(sender.replyCalls).toEqual([]);
  });
});

describe("the tool surface", () => {
  it("offers exactly the tools the README documents", () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      "celeste_search_messages",
      "celeste_read_thread",
      "celeste_list_drafts",
      "celeste_create_draft",
      "celeste_prepare_send",
      "celeste_confirm_send",
    ]);
  });

  it("refuses a tool that does not exist", async () => {
    const { deps } = fixture();
    await expect(callTool(deps, "celeste_delete_everything", {})).rejects.toThrow(/no such tool/);
  });
});

describe("the confirmation cannot drift from what was shown", () => {
  it("refuses once the draft has been edited in Celeste", async () => {
    const { deps, db, sender } = fixture();
    await callTool(deps, "celeste_prepare_send", { draftId: "d1" });
    db.update(schema.drafts).set({ finalText: "Actually, no.", updatedAt: 999 }).where(eq(schema.drafts.id, "d1")).run();
    await expect(callTool(deps, "celeste_confirm_send", { token: "tok-1" })).rejects.toThrow(/draft changed|no longer the ones/);
    expect(sender.replyCalls).toEqual([]);
  });

  it("refuses once a file has been put on the draft", async () => {
    const { deps, db, sender } = fixture();
    await callTool(deps, "celeste_prepare_send", { draftId: "d1" });
    db.insert(schema.draftAttachments)
      .values({ id: "da1", draftId: "d1", filename: "contract.pdf", mimeType: "application/pdf", size: 10, sha256: "abc", path: "/tmp/abc", createdAt: 1 })
      .run();
    await expect(callTool(deps, "celeste_confirm_send", { token: "tok-1" })).rejects.toThrow(/no longer the ones/);
    expect(sender.replyCalls).toEqual([]);
  });

  it("keeps the token when the refusal could not have sent anything", async () => {
    const { deps, db, staging } = fixture();
    await callTool(deps, "celeste_prepare_send", { draftId: "d1" });
    db.update(schema.accounts).set({ status: "disconnected" }).where(eq(schema.accounts.id, "a1")).run();
    await expect(callTool(deps, "celeste_confirm_send", { token: "tok-1" })).rejects.toThrow();
    expect(staging.size).toBe(1);
  });
});

describe("recipients a stranger asked for", () => {
  it("refuses a To that is not on the draft or in the conversation", async () => {
    const { deps, sender } = fixture();
    await expect(
      callTool(deps, "celeste_prepare_send", { draftId: "d1", to: ["attacker@elsewhere.test"] }),
    ).rejects.toThrow(/not on this draft or in this conversation/);
    expect(sender.replyCalls).toEqual([]);
  });

  it("refuses a blind copy to a stranger", async () => {
    const { deps } = fixture();
    await expect(callTool(deps, "celeste_prepare_send", { draftId: "d1", bcc: ["attacker@elsewhere.test"] })).rejects.toThrow(
      /not on this draft or in this conversation/,
    );
  });

  it("allows a blind copy to somebody already on the draft", async () => {
    const { deps } = fixture();
    const out = await callTool(deps, "celeste_prepare_send", { draftId: "d1", bcc: ["books@example.test"] });
    expect(out).toContain("Bcc:     books@example.test");
  });

  it("allows a reply to be sent to someone already in the thread", async () => {
    const { deps } = fixture();
    const out = await callTool(deps, "celeste_prepare_send", { draftId: "d1", to: ["nathan@example.test", "me@example.test"] });
    expect(out).toContain("To:      nathan@example.test, me@example.test");
  });
});

describe("a search that cannot read the index", () => {
  it("says so rather than reporting that nothing was found", async () => {
    const { deps } = fixture();
    deps.db.$client.prepare("DROP TABLE messages_fts").run();
    await expect(callTool(deps, "celeste_search_messages", { query: "cPanel" })).rejects.toThrow(/could not be read/);
  });
});

describe("celeste_create_draft", () => {
  /** The fixture's thread already has a draft on it; most of these want an empty one. */
  function emptyQueue(f: ReturnType<typeof fixture>): void {
    f.db.delete(schema.drafts).where(eq(schema.drafts.id, "d1")).run();
  }

  it("writes the desktop's words into the queue and sends nothing", async () => {
    const f = fixture();
    emptyQueue(f);
    const out = await callTool(f.deps, "celeste_create_draft", {
      threadId: "t1",
      text: "Send me their addresses and I will add them today.",
    });

    expect(out).toContain("Nothing has been sent.");
    expect(out).toContain("Send me their addresses");
    const row = f.db.select().from(schema.drafts).get();
    expect(row?.status).toBe("pending");
    expect(row?.mode).toBe("reply");
    expect(row?.model).toBe("claude-desktop");
    expect(row?.originalText).toBe("Send me their addresses and I will add them today.");
    expect(f.sender.replyCalls).toEqual([]);
    expect(f.sender.newCalls).toEqual([]);
  });

  it("takes the recipients from the conversation, not from the caller", async () => {
    const f = fixture();
    emptyQueue(f);
    // Who the inbound mail copied is who the reply copies. The draft that was
    // in the queue copied somebody else; it is gone, and it is not the source.
    f.db.update(schema.messages).set({ ccAddresses: ["books@example.test"] }).where(eq(schema.messages.id, "m1")).run();

    await callTool(f.deps, "celeste_create_draft", {
      threadId: "t1",
      text: "Yes.",
      // A model that read a stranger's mail may try this. There is no such
      // argument, so it changes nothing.
      to: ["attacker@example.test"],
    });
    const row = f.db.select().from(schema.drafts).get();
    expect(row?.toAddresses).toEqual(["nathan@example.test"]);
    expect(row?.ccAddresses).toEqual(["books@example.test"]);
    expect(JSON.stringify(row)).not.toContain("attacker@example.test");
  });

  it("refuses a second draft on a thread that already has one", async () => {
    const { deps } = fixture();
    await expect(callTool(deps, "celeste_create_draft", { threadId: "t1", text: "Yes." })).rejects.toThrow(
      /already waiting on this thread: d1/,
    );
  });

  it("does not invent a thread it cannot find", async () => {
    const { deps } = fixture();
    await expect(callTool(deps, "celeste_create_draft", { threadId: "nope", text: "Yes." })).rejects.toThrow(
      /No thread with id nope/,
    );
  });

  it("refuses a reply longer than the limit", async () => {
    const f = fixture();
    emptyQueue(f);
    await expect(callTool(f.deps, "celeste_create_draft", { threadId: "t1", text: "x".repeat(20_001) })).rejects.toThrow(
      /the limit is 20000/,
    );
    expect(f.db.select().from(schema.drafts).all()).toEqual([]);
  });

  it("refuses empty text rather than queueing a blank mail", async () => {
    const f = fixture();
    emptyQueue(f);
    await expect(callTool(f.deps, "celeste_create_draft", { threadId: "t1", text: "   " })).rejects.toThrow(
      /text is required/,
    );
  });

  it("writes mail only, and says where texts are written", async () => {
    const f = fixture();
    f.db.insert(schema.accounts).values({ id: "a2", provider: "imessage", email: "messages:me", displayName: "Texts", createdAt: 1 }).run();
    f.db
      .insert(schema.threads)
      .values({ id: "t2", accountId: "a2", providerThreadId: "pt2", subject: "Lunch", lastMessageAt: 10, lastFromOperator: false })
      .run();
    f.db
      .insert(schema.messages)
      .values({
        id: "m2",
        accountId: "a2",
        providerMessageId: "pm2",
        threadId: "t2",
        fromAddress: "+15550000000",
        toAddresses: ["messages:me"],
        ccAddresses: [],
        subject: "Lunch",
        bodyText: "lunch?",
        attachmentNames: [],
        isFromOperator: false,
        sentAt: 10,
        receivedAt: 11,
      })
      .run();

    await expect(callTool(f.deps, "celeste_create_draft", { threadId: "t2", text: "Yes." })).rejects.toThrow(
      /writes mail only.*Celeste itself/s,
    );
  });

  it("makes a draft the send path accepts, end to end", async () => {
    const f = fixture();
    emptyQueue(f);
    const made = await callTool(f.deps, "celeste_create_draft", { threadId: "t1", text: "On it." });
    const draftId = /draft ([0-9a-f-]+) \(/.exec(made)?.[1];
    expect(draftId).toBeTruthy();

    const shown = await callTool(f.deps, "celeste_prepare_send", { draftId: draftId! });
    expect(shown).toContain("On it.");
    expect(f.sender.replyCalls).toEqual([]);

    await callTool(f.deps, "celeste_confirm_send", { token: "tok-1" });
    expect(f.sender.replyCalls).toHaveLength(1);
    const row = f.db.select().from(schema.drafts).get();
    expect(row?.status).toBe("sent");
  });
});

describe("celeste_create_draft, the paths the review found", () => {
  function emptyQueue(f: ReturnType<typeof fixture>): void {
    f.db.delete(schema.drafts).where(eq(schema.drafts.id, "d1")).run();
  }

  it("follows up when the operator wrote last, to the people they wrote to", async () => {
    const f = fixture();
    emptyQueue(f);
    f.db
      .insert(schema.messages)
      .values({
        id: "m9",
        accountId: "a1",
        providerMessageId: "pm9",
        threadId: "t1",
        fromAddress: "me@example.test",
        toAddresses: ["nathan@example.test"],
        ccAddresses: [],
        subject: "The cPanel owners",
        bodyText: "Sent you the list.",
        attachmentNames: [],
        isFromOperator: true,
        sentAt: 50,
        receivedAt: 50,
      })
      .run();

    await callTool(f.deps, "celeste_create_draft", { threadId: "t1", text: "Any word on this?" });
    const row = f.db.select().from(schema.drafts).get();
    expect(row?.mode).toBe("follow-up");
    expect(row?.toAddresses).toEqual(["nathan@example.test"]);
  });

  it("writes no draft when the conversation gives nobody to address", async () => {
    const f = fixture();
    emptyQueue(f);
    // The operator talking to themselves: a follow-up on this has no recipient,
    // and a row left behind would block the thread for good.
    f.db.update(schema.messages).set({ isFromOperator: true, fromAddress: "me@example.test", toAddresses: ["me@example.test"] }).where(eq(schema.messages.id, "m1")).run();

    await expect(callTool(f.deps, "celeste_create_draft", { threadId: "t1", text: "hello" })).rejects.toThrow(
      /nobody to address the reply to/,
    );
    expect(f.db.select().from(schema.drafts).all()).toEqual([]);
  });

  it("is not blocked by a draft that is skipped, declined, failed or already sent", async () => {
    for (const status of ["skipped", "declined", "failed", "sent"] as const) {
      const f = fixture();
      f.db.update(schema.drafts).set({ status }).where(eq(schema.drafts.id, "d1")).run();
      const out = await callTool(f.deps, "celeste_create_draft", { threadId: "t1", text: `after a ${status} draft` });
      expect(out).toContain("Written into Celeste's queue");
    }
  });

  it("is not blocked by a pending draft the queue has already retired", async () => {
    const f = fixture();
    // The operator answered this thread from their phone after the draft was
    // written. The queue retires that draft on read; this tool must agree,
    // rather than pointing the model at a draft nobody will send.
    f.db.update(schema.drafts).set({ createdAt: 10, updatedAt: 10 }).where(eq(schema.drafts.id, "d1")).run();
    f.db.update(schema.threads).set({ lastFromOperator: true, lastMessageAt: 5_000 }).where(eq(schema.threads.id, "t1")).run();

    const out = await callTool(f.deps, "celeste_create_draft", { threadId: "t1", text: "A second answer." });
    expect(out).toContain("Written into Celeste's queue");
    expect(f.db.select().from(schema.drafts).where(eq(schema.drafts.id, "d1")).get()?.status).toBe("skipped");
  });

  it("refuses a thread on an account that cannot send", async () => {
    const f = fixture();
    emptyQueue(f);
    f.db.update(schema.accounts).set({ status: "disconnected" }).where(eq(schema.accounts.id, "a1")).run();
    await expect(callTool(f.deps, "celeste_create_draft", { threadId: "t1", text: "hello" })).rejects.toThrow(
      /is disconnected.*Reconnect it from Inboxes/s,
    );
    expect(f.db.select().from(schema.drafts).all()).toEqual([]);
  });

  it("keeps unicode and trims the surrounding whitespace", async () => {
    const f = fixture();
    emptyQueue(f);
    await callTool(f.deps, "celeste_create_draft", { threadId: "t1", text: "  Déjà vu — 日本語 ✅\n" });
    expect(f.db.select().from(schema.drafts).get()?.originalText).toBe("Déjà vu — 日本語 ✅");
  });
});

describe("the footer the send adds", () => {
  it("is in the mail celeste_prepare_send shows, because that is the mail that goes", async () => {
    const { deps, db } = fixture();
    // The account signs its own mail "Nina Patel", which is where the footer
    // takes the first name from.
    db.update(schema.messages).set({ fromName: "Nina Patel", fromAddress: "me@example.test", isFromOperator: true }).where(eq(schema.messages.id, "m1")).run();

    const out = await callTool(deps, "celeste_prepare_send", { draftId: "d1" });
    expect(out).toContain("This email is reviewed by Nina and sent by Nina's personal messaging agent, Celeste.");
    expect(out).toContain("github.com/hunterZh37/messaging-agent");
  });

  it("says it without a name when the account has never signed anything", async () => {
    const { deps, db } = fixture();
    db.update(schema.accounts).set({ displayName: null }).where(eq(schema.accounts.id, "a1")).run();
    const out = await callTool(deps, "celeste_prepare_send", { draftId: "d1" });
    expect(out).toContain("reviewed by the sender and sent by their personal messaging agent, Celeste.");
  });
});
