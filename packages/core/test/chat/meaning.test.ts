import { describe, it, expect } from "vitest";
import { testDb } from "../helpers/db";
import { EmbeddingsUnavailableError, type Embedder } from "../../src/projects/embedder";
import { EMBEDDING_DIMENSIONS, type Db } from "../../src/db/client";
import { accounts, messages, threads } from "../../src/db/schema";
import { indexMessageForSearch, MAX_SEARCH_LIMIT } from "../../src/chat/search";
import { searchByMeaning, searchHybrid } from "../../src/chat/meaning";

/** An embedder that answers with whatever vector the test names, or refuses. */
function embedderOf(vector: Float32Array | Error): Embedder {
  return {
    embed: async () => {
      if (vector instanceof Error) throw vector;
      return [vector];
    },
  };
}

/** A unit vector with 1 at index `i` and nothing elsewhere: cosine distance then says exactly how far apart two of these are. */
function unit(i: number): Float32Array {
  const v = new Float32Array(EMBEDDING_DIMENSIONS);
  v[i] = 1;
  return v;
}

/** `testDb` already loads sqlite-vec; named to say what the vectors tests lean on. */
function testDbWithVectors(): Db {
  return testDb();
}

/** The extension never loaded, as it does not on a machine without it (2026-10-07). */
function testDbWithoutVectors(): Db {
  const db = testDb();
  db.vecAvailable = false;
  return db;
}

function toBuffer(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

/** A message with a vector already in `message_embeddings`, as `embedPending` would have left it. */
function seedEmbedded(db: Db, id: string, vector: Float32Array, opts: { accountId?: string } = {}): void {
  const accountId = opts.accountId ?? "a1";
  db.insert(accounts)
    .values({ id: accountId, provider: "imap", email: `${accountId}@example.com`, displayName: null, createdAt: 1 })
    .onConflictDoNothing()
    .run();
  const threadId = `${accountId}:t-${id}`;
  db.insert(threads)
    .values({ id: threadId, accountId, providerThreadId: threadId, subject: "Subject", lastMessageAt: 1000, lastFromOperator: false })
    .onConflictDoNothing()
    .run();
  db.insert(messages)
    .values({
      id,
      accountId,
      providerMessageId: id,
      threadId,
      rfcMessageId: null,
      fromAddress: "bob@example.com",
      fromName: "Bob",
      toAddresses: ["me@example.com"],
      ccAddresses: [],
      subject: "Subject",
      bodyText: "body",
      bodyHtml: null,
      snippet: null,
      attachmentNames: [],
      isFromOperator: false,
      folder: "inbox",
      sentAt: 1000,
      receivedAt: 1000,
    })
    .run();
  db.$client.prepare("INSERT INTO message_embeddings(message_id, embedding) VALUES (?, ?)").run(id, toBuffer(vector));
}

/** A message in the keyword index, as `indexMessageForSearch` would have left it: the word half of a hybrid search. */
function seedIndexed(db: Db, id: string, opts: { body?: string; accountId?: string } = {}): void {
  const accountId = opts.accountId ?? "a1";
  db.insert(accounts)
    .values({ id: accountId, provider: "imap", email: `${accountId}@example.com`, displayName: null, createdAt: 1 })
    .onConflictDoNothing()
    .run();
  const threadId = `${accountId}:t-${id}`;
  db.insert(threads)
    .values({ id: threadId, accountId, providerThreadId: threadId, subject: "Subject", lastMessageAt: 1000, lastFromOperator: false })
    .onConflictDoNothing()
    .run();
  const row = {
    id,
    accountId,
    providerMessageId: id,
    threadId,
    rfcMessageId: null,
    fromAddress: "bob@example.com",
    fromName: "Bob",
    toAddresses: ["me@example.com"],
    ccAddresses: [],
    subject: "Subject",
    bodyText: opts.body ?? "body",
    bodyHtml: null,
    snippet: null,
    attachmentNames: [],
    isFromOperator: false,
    folder: "inbox" as const,
    sentAt: 1000,
    receivedAt: 1000,
  };
  db.insert(messages).values(row).run();
  indexMessageForSearch(db, row);
}

describe("searchByMeaning", () => {
  it("returns the nearest messages, nearest first", async () => {
    const db = testDbWithVectors();
    seedEmbedded(db, "near", unit(0));
    seedEmbedded(db, "far", unit(1));
    const hits = await searchByMeaning(db, embedderOf(unit(0)), "anything");
    expect(hits?.map((h) => h.messageId)).toEqual(["near", "far"]);
  });

  it("asks as a question, not as a document", async () => {
    const db = testDbWithVectors();
    const seen: string[] = [];
    await searchByMeaning(
      db,
      {
        embed: async (t: string[]) => {
          seen.push(...t);
          return [unit(0)];
        },
      },
      "where is the invoice",
    );
    expect(seen).toEqual(["search_query: where is the invoice"]);
  });

  /**
   * `null`, not `[]`: Ollama being down is "could not be asked", the same
   * answer as no embedder at all, and `searchHybrid` tells the two apart
   * from "asked, found nothing" so it knows whether the keyword half's OR
   * fallback is still the only answer there is (2026-10-07).
   */
  it("could not be asked, not merely found nothing, when Ollama is not running", async () => {
    const db = testDbWithVectors();
    await expect(searchByMeaning(db, embedderOf(new EmbeddingsUnavailableError("no ollama")), "invoice")).resolves.toBeNull();
  });

  it("could not be asked when the vector extension did not load", async () => {
    const db = testDbWithoutVectors();
    await expect(searchByMeaning(db, embedderOf(unit(0)), "invoice")).resolves.toBeNull();
  });

  /** An embedding of "???" ranks arbitrary mail highly; better to say nothing. */
  it("does not embed a question with no words in it", async () => {
    const db = testDbWithVectors();
    let asked = false;
    const hits = await searchByMeaning(
      db,
      {
        embed: async () => {
          asked = true;
          return [unit(0)];
        },
      },
      "???",
    );
    expect(asked).toBe(false);
    expect(hits).toBeNull();
  });

  it("drops a vector whose message has gone", async () => {
    const db = testDbWithVectors();
    seedEmbedded(db, "ghost", unit(0));
    db.$client.prepare("DELETE FROM messages WHERE id = ?").run("ghost");
    // Asked, and genuinely nothing survives the join to a deleted message:
    // `[]`, not `null` -- this was answered, not unanswerable.
    await expect(searchByMeaning(db, embedderOf(unit(0)), "invoice")).resolves.toEqual([]);
  });

  it("keeps the caller's filters", async () => {
    const db = testDbWithVectors();
    seedEmbedded(db, "mine", unit(0), { accountId: "a1" });
    seedEmbedded(db, "theirs", unit(0), { accountId: "a2" });
    const hits = await searchByMeaning(db, embedderOf(unit(0)), "invoice", { accountId: "a1" });
    expect(hits?.map((h) => h.messageId)).toEqual(["mine"]);
  });

  // 2026-10-07: an unclamped limit here once meant `limit * OVERSAMPLE` bound
  // parameters in the filtered query below -- caller-controlled, same field
  // `searchMessages` already caps at MAX_SEARCH_LIMIT.
  it("caps a caller's limit the same way the keyword half does", async () => {
    const db = testDbWithVectors();
    for (let i = 0; i < MAX_SEARCH_LIMIT + 5; i++) seedEmbedded(db, `m${i}`, unit(0));
    const hits = await searchByMeaning(db, embedderOf(unit(0)), "invoice", { limit: 10_000 });
    expect(hits?.length).toBe(MAX_SEARCH_LIMIT);
  });

  it("could not be asked, not thrown, when the filtered query itself fails", async () => {
    const db = testDbWithVectors();
    seedEmbedded(db, "near", unit(0));
    // Whatever breaks the filtered query -- here, a schema missing a table it
    // joins against -- could not be asked, the same rule `searchMessages`
    // already keeps for a query the index refuses. Foreign keys are off
    // first, or SQLite refuses to drop a table `messages` still points at.
    db.$client.exec("PRAGMA foreign_keys = OFF");
    db.$client.exec("DROP TABLE accounts");
    await expect(searchByMeaning(db, embedderOf(unit(0)), "invoice")).resolves.toBeNull();
  });
});

describe("searchHybrid", () => {
  it("is the keyword search alone when there is no embedder", async () => {
    const db = testDbWithVectors();
    seedIndexed(db, "w1", { body: "the invoice is attached" });
    const hits = await searchHybrid(db, undefined, "invoice");
    expect(hits.map((h) => h.messageId)).toEqual(["w1"]);
    // Still tagged "words", even with no meaning half to merge it against
    // (2026-10-07): a hit that skipped `mergeHits` would carry no `match` at
    // all, indistinguishable from one found both ways.
    expect(hits[0]?.match).toBe("words");
  });

  it("is the keyword search alone when Ollama is not running", async () => {
    const db = testDbWithVectors();
    seedIndexed(db, "w1", { body: "the invoice is attached" });
    const down = {
      embed: async () => {
        throw new EmbeddingsUnavailableError("no ollama");
      },
    };
    await expect(searchHybrid(db, down, "invoice").then((h) => h.map((x) => x.messageId))).resolves.toEqual(["w1"]);
  });

  it("puts a meaning match beside a word match", async () => {
    const db = testDbWithVectors();
    seedIndexed(db, "w1", { body: "the invoice is attached" });
    seedEmbedded(db, "m1", unit(0));
    const hits = await searchHybrid(db, embedderOf(unit(0)), "invoice");
    expect(hits.map((h) => h.messageId)).toEqual(["w1", "m1"]);
  });

  /**
   * The operator's hazard, in one test (2026-10-07): the meaning half has no
   * distance floor, so with no cue a question whose words matched nothing
   * would hand Celeste results indistinguishable from an exact hit. `match`
   * is how she tells a message that merely reads alike from one that
   * actually has her words, or both.
   */
  it("marks each hit with whether it was found by words, by meaning, or by both", async () => {
    const db = testDbWithVectors();
    seedIndexed(db, "w1", { body: "the invoice is attached" });
    seedEmbedded(db, "m1", unit(0));
    seedIndexed(db, "both1", { body: "the invoice is attached" });
    db.$client.prepare("INSERT INTO message_embeddings(message_id, embedding) VALUES (?, ?)").run("both1", toBuffer(unit(0)));

    const hits = await searchHybrid(db, embedderOf(unit(0)), "invoice");
    const byId = new Map(hits.map((h) => [h.messageId, h.match]));
    expect(byId.get("w1")).toBe("words");
    expect(byId.get("m1")).toBe("meaning");
    expect(byId.get("both1")).toBe("both");
  });

  /**
   * The third way the meaning half can be absent (2026-10-07): an embedder
   * was given and Ollama answers, but the extension itself never loaded
   * (`searchByMeaning` returns `null` for this one at its very first line).
   * The other two -- no embedder, and an embedder that throws -- are above;
   * all three are composition, not asserted by `searchHybrid` itself, and
   * all three are owed their own test so nothing downstream of
   * `db.vecAvailable` can silently stop returning the words alone.
   */
  it("is the keyword search alone when the vector extension did not load", async () => {
    const db = testDbWithoutVectors();
    seedIndexed(db, "w1", { body: "the invoice is attached" });
    await expect(searchHybrid(db, embedderOf(unit(0)), "invoice").then((h) => h.map((x) => x.messageId))).resolves.toEqual(["w1"]);
  });

  /**
   * The hedge the operator asked for, made reachable (2026-10-07, review of
   * finding 3/5). A sentence shares real words with mail it is not about --
   * "what", "about", "the" -- which an unconditional OR fallback would have
   * matched and tagged "words", the one tag that tells Celeste her own
   * words were found. "noise" shares three such words with the question and
   * nothing else; once the meaning half has actually answered (finding
   * "near" instead), the fallback that would have surfaced "noise" does not
   * run, and only the honest "meaning" hit comes back.
   */
  it("does not let a sentence-shaped query's stray word overlap pass as a word match once meaning has answered", async () => {
    const db = testDbWithVectors();
    seedIndexed(db, "noise", { body: "What a day. I forgot about the meeting entirely." });
    seedEmbedded(db, "near", unit(0));

    const hits = await searchHybrid(db, embedderOf(unit(0)), "what did Victoria say about the invoice");
    expect(hits.map((h) => h.messageId)).toEqual(["near"]);
    expect(hits[0]?.match).toBe("meaning");
  });

  /**
   * The fallback still earns its place for a short query (2026-10-07): a
   * query of a couple of real terms is still mostly content even matched on
   * only one of them, so it keeps OR-falling-back exactly as it always has,
   * whether or not the meaning half also answered this call.
   */
  it("still lets a short query fall back to OR once meaning has answered, same as before", async () => {
    const db = testDbWithVectors();
    seedIndexed(db, "fruit", { body: "I bought some apples yesterday" });
    seedEmbedded(db, "m1", unit(5));

    const hits = await searchHybrid(db, embedderOf(unit(5)), "apples bananas");
    const byId = new Map(hits.map((h) => [h.messageId, h.match]));
    expect(byId.get("fruit")).toBe("words");
  });

  /**
   * The regression this whole fix must not cause (2026-10-07): a machine
   * with no Ollama has no meaning half to answer, so the sentence-shaped
   * query must still OR-fall-back rather than come back empty.
   *
   * What it falls back *on* changed on 2026-11-03: the question's content
   * words, not its grammar. "noise" used to be this test's answer, matched
   * on "what", "about" and "the" — the comment then called it "imperfect as
   * that hit is", and it is exactly the kind of hit that sent the operator
   * WhatsApp chats when they asked for an email. The fallback is still here,
   * and still answers; it just no longer answers with a message whose only
   * claim is that English was written in it.
   */
  it("still OR-falls-back for a sentence-shaped query with no embedder, now on its content words", async () => {
    const db = testDbWithVectors();
    seedIndexed(db, "noise", { body: "What a day. I forgot about the meeting entirely." });
    seedIndexed(db, "billing", { body: "The invoice is attached." });

    const hits = await searchHybrid(db, undefined, "what did Victoria say about the invoice");
    expect(hits.map((h) => h.messageId)).toEqual(["billing"]);
    expect(hits[0]?.match).toBe("words");
  });
});

describe("what the vector table knows", () => {
  it("keeps the distance it already reported, so the score can use it", async () => {
    const db = testDbWithVectors();
    seedEmbedded(db, "near", unit(0));
    const hits = await searchByMeaning(db, embedderOf(unit(0)), "anything");
    expect(hits![0]!.parts!.meaning).toBeTypeOf("number");
    expect(hits![0]!.parts!.meaning).toBeGreaterThanOrEqual(0);
  });

  it("says a nearer message is nearer, which is what the score leans on", async () => {
    const db = testDbWithVectors();
    seedEmbedded(db, "near", unit(0));
    seedEmbedded(db, "far", unit(1));
    const hits = await searchByMeaning(db, embedderOf(unit(0)), "anything");
    expect(hits![0]!.parts!.meaning!).toBeLessThan(hits![1]!.parts!.meaning!);
  });
});

/**
 * The sentence under the score is written here, on the server, because only
 * here are the operator's search terms known — a citation carries no query,
 * and the panel knows the question they asked Celeste, not the one she passed
 * to the tool (ledger ruling, 2026-10-07).
 */
describe("the reason travels with the hit", () => {
  it("writes the sentence where the terms are known", async () => {
    const db = testDbWithVectors();
    seedIndexed(db, "w1", { body: "the invoice is attached" });
    const [hit] = await searchHybrid(db, undefined, "invoice");
    expect(hit!.why).toMatch(/invoice/);
    expect(hit!.why!.endsWith(".")).toBe(true);
  });

  it("leaves a hit nothing ranked without one", async () => {
    const db = testDbWithVectors();
    seedIndexed(db, "w1", { body: "anything at all" });
    // A sender filter with no words: nothing was ranked, so there is no score
    // and nothing to explain.
    const [hit] = await searchHybrid(db, undefined, "", { from: "bob" });
    expect(hit).toBeDefined();
    expect(hit!.why).toBeUndefined();
    expect(hit!.score).toBeUndefined();
  });
});
