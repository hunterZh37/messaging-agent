import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { indexMessageForSearch, loadConfig, openDb, schema, type Config, type Db, type Sender } from "@messaging-agent/core";
import { Staging } from "../src/staging";
import type { Deps } from "../src/tools";

/**
 * A sender that reaches nobody and remembers everything (the operator's
 * standing rule: no real send while building or testing). Every send test in
 * here goes through this, so a test that passes has still mailed no one.
 */
export function spySender(): Sender & { replyCalls: unknown[]; newCalls: unknown[] } {
  return {
    replyCalls: [],
    newCalls: [],
    async sendReply(p) {
      this.replyCalls.push(p);
      return { id: "<spy-reply-1@example.test>" };
    },
    async sendNew(p) {
      this.newCalls.push(p);
      return { id: "<spy-new-1@example.test>" };
    },
  };
}

export function testConfig(): Config {
  const dir = mkdtempSync(path.join(tmpdir(), "mcp-test-"));
  return loadConfig({ MESSAGING_AGENT_DATA_DIR: dir }, dir);
}

export interface Fixture {
  deps: Deps;
  db: Db;
  sender: ReturnType<typeof spySender>;
  staging: Staging;
}

/**
 * One mail account, one thread with one inbound message, and one pending
 * reply draft on it. Enough for every tool to have something true to say.
 */
export function fixture(opts: { tokens?: string[]; clock?: () => number } = {}): Fixture {
  const db = openDb(":memory:");
  const cfg = testConfig();
  const sender = spySender();
  let minted = 0;
  const tokens = opts.tokens ?? ["tok-1", "tok-2"];
  const clock = opts.clock ?? ((): number => 1_000);
  const staging = new Staging(clock, () => tokens[minted++] ?? `tok-${minted}`);

  db.insert(schema.accounts)
    .values({ id: "a1", provider: "imap", email: "me@example.test", displayName: "Me", createdAt: 1 })
    .run();
  db.insert(schema.threads)
    .values({ id: "t1", accountId: "a1", providerThreadId: "pt1", subject: "The cPanel owners", lastMessageAt: 10, lastFromOperator: false })
    .run();
  db.insert(schema.messages)
    .values({
      id: "m1",
      accountId: "a1",
      providerMessageId: "pm1",
      threadId: "t1",
      fromAddress: "nathan@example.test",
      toAddresses: ["me@example.test"],
      ccAddresses: [],
      subject: "The cPanel owners",
      bodyText: "Can you add two co-owners to the cPanel account?",
      attachmentNames: [],
      isFromOperator: false,
      sentAt: 10,
      receivedAt: 11,
    })
    .run();
  indexMessageForSearch(db, {
    id: "m1",
    subject: "The cPanel owners",
    fromName: "Nathan",
    fromAddress: "nathan@example.test",
    bodyText: "Can you add two co-owners to the cPanel account?",
  });
  db.insert(schema.drafts)
    .values({
      id: "d1",
      threadId: "t1",
      replyToMessageId: "m1",
      accountId: "a1",
      subject: null,
      originalText: "Yes, send me their addresses and I will add them.",
      finalText: null,
      toAddresses: ["nathan@example.test"],
      ccAddresses: ["books@example.test"],
      bccAddresses: [],
      status: "pending",
      mode: "reply",
      model: "operator",
      sentProviderMessageId: null,
      error: null,
      createdAt: 20,
      updatedAt: 20,
    })
    .run();

  // Mirrors `connectorForAccount`, which refuses a disconnected account before
  // anything can be sent, so the tests exercise the same order the real
  // process does.
  const senderFor = (account: { status: string; email: string }): typeof sender => {
    if (account.status === "disconnected") throw new Error(`${account.email} is disconnected. Reconnect it from Inboxes.`);
    return sender;
  };
  const deps: Deps = { db, cfg, senderFor, staging, now: clock };
  return { db, sender, staging, deps };
}
