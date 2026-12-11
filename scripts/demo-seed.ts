/**
 * A throwaway mailbox for the README's demo recording (2026-12-05).
 *
 * Nobody here is real. Every address is a reserved or fixture domain, which
 * `tools/no-real-people.mjs` enforces, because the recording goes into a
 * public repository and a screenshot of the author's own inbox cannot be
 * taken back. Point it at a scratch directory and nothing else:
 *
 *   MESSAGING_AGENT_DATA_DIR=/tmp/celeste-demo \
 *     node apps/mcp/node_modules/tsx/dist/cli.mjs scripts/demo-seed.ts
 *
 * It refuses to run against the real data directory, or anything inside it,
 * however the path is spelt.
 */
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureConfigFiles, loadConfig, openDb, schema } from "../packages/core/src/index";

/**
 * The real path of somewhere that may not exist yet (review, 2026-12-05).
 * `path.resolve` alone leaves two ways into the real mailbox: a symbolic
 * link pointing at it, and, on a case-insensitive volume, a path spelt
 * `~/Messaging-Agent`. Both were tried against the first version of this
 * guard and both got through and wrote to the mailbox they were meant to
 * protect. So every existing part of the path is resolved for real, and the
 * part that does not exist yet is put back on the end.
 */
function deepResolve(target: string): string {
  let head = path.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync(head), ...tail);
    } catch {
      const parent = path.dirname(head);
      // The root does not exist either: nothing left to resolve.
      if (parent === head) return path.resolve(target);
      tail.unshift(path.basename(head));
      head = parent;
    }
  }
}

/** Case-insensitive, because macOS volumes are by default and this guard must not be. */
function sameOrInside(target: string, root: string): boolean {
  const a = deepResolve(target).toLowerCase();
  const b = deepResolve(root).toLowerCase();
  return a === b || a.startsWith(`${b}${path.sep}`);
}

const cfg = loadConfig();
const real = path.join(os.homedir(), "messaging-agent");
if (sameOrInside(cfg.dataDir, real)) {
  console.error(`refusing to seed the real mailbox at ${real}. Set MESSAGING_AGENT_DATA_DIR to a scratch directory.`);
  process.exit(1);
}

await ensureConfigFiles(cfg);
const db = openDb(cfg.dbPath);

// A second line behind the path check (review, 2026-12-05). A database with
// somebody else's account in it is a real mailbox whatever it is called and
// wherever it sits, so this stops before writing a row into it.
// Through core's own SQLite handle rather than drizzle, because `scripts/`
// is outside every workspace package and cannot resolve drizzle-orm.
const foreign = db.$client.prepare("select email from accounts where id <> ?").all("demo");
if (foreign.length > 0) {
  console.error(`refusing: ${cfg.dbPath} already holds ${foreign.length} account(s) that this script did not create.`);
  process.exit(1);
}
const now = Date.now();
/**
 * One "hour" of the demo mailbox, shrunk so the whole of it lands inside
 * today (2026-12-11). The oldest mail sits 13 of these back, and the app's
 * default period is Today: recorded in the evening a real hour works, but
 * recorded at breakfast it put the two oldest mails in yesterday, so
 * "Safe to Delete" opened on an empty pane in the middle of a demo. The
 * clock reads a little compressed before noon, and at midnight itself every
 * mail shares one minute, because there is no day yet to spread it over.
 *
 * Rounded, so every timestamp stays a whole millisecond (review,
 * 2026-12-11): the division made them fractional, and SQLite stored seven
 * `real` values in columns every other row of a real mailbox holds as
 * `integer`.
 */
const dayStart = new Date();
dayStart.setHours(0, 0, 0, 0);
const H = Math.round(Math.min(3_600_000, (now - dayStart.getTime()) / 13.5));

const acct = {
  id: "demo",
  provider: "imap" as const,
  kind: "gmail" as const,
  email: "hunter@gmail.com",
  displayName: "Hunter",
  status: "ok" as const,
  // A host that cannot resolve, so a sync attempt fails at the network and
  // never asks the operator to reconnect: the demo inbox must read as
  // connected for the length of a recording. RFC 6761 reserves `.test`.
  imapHost: "imap.example.test",
  imapPort: 993,
  smtpHost: "smtp.example.test",
  smtpPort: 587,
  createdAt: now - 400 * 24 * H,
};
db.insert(schema.accounts).values(acct).onConflictDoNothing().run();
// A re-run after a stray sync flipped the account: the demo inbox is always
// connected. Scoped to the demo account by id (review, 2026-12-05): without
// the `where` this rewrites the status and the last error of every account in
// whatever database it was pointed at.
db.$client.prepare("update accounts set status = 'ok', last_error = null where id = ?").run(acct.id);
// A password that unlocks nothing, so the credential check passes and the
// connection is what fails. Never a real one: this file is public.
db.insert(schema.mailCredentials)
  .values({ accountId: acct.id, username: acct.email, password: "demo-not-a-real-password" })
  .onConflictDoNothing()
  .run();
db.insert(schema.operatorAliases).values({ address: acct.email, createdAt: acct.createdAt }).onConflictDoNothing().run();

const projects = [
  { id: "p1", name: "Northwind pilot", description: "The 60-day pilot with Northwind, scope, legal and billing.", position: 0 },
  { id: "p2", name: "Kitchen renovation", description: "Quotes, cabinets and the trades for the kitchen at home.", position: 1 },
  { id: "p3", name: "Admin", description: "Statements, receipts and anything with a number on it.", position: 2 },
];
db.insert(schema.projects)
  .values(projects.map((p) => ({ ...p, accountId: acct.id, createdAt: acct.createdAt })))
  .onConflictDoNothing()
  .run();

db.insert(schema.categories)
  .values([
    { id: "c1", name: "Clients", description: "People who pay.", position: 0, createdAt: acct.createdAt },
    { id: "c2", name: "Money", description: "Anything owed, either way.", position: 1, createdAt: acct.createdAt },
  ])
  .onConflictDoNothing()
  .run();

type Seed = {
  id: string;
  subject: string;
  from: string;
  fromName: string | null;
  to: string[];
  body: string;
  sentAt: number;
  fromOperator?: boolean;
  files?: string[];
  sort?: { wants: "reply" | "action" | "knowing" | "bin"; scheduling: boolean; category: string | null; finance: string; reason: string };
  project?: string;
};

const threads: { id: string; subject: string; messages: Seed[] }[] = [
  {
    id: "t1",
    subject: "Northwind pilot: ready to sign",
    messages: [
      {
        id: "m1",
        subject: "Northwind pilot: ready to sign",
        from: acct.email,
        fromName: null,
        to: ["maya@northwind.co"],
        body: "Sending the revised scope now. Two things changed since the call: the pilot runs 60 days, and your data stays in your own tenant.",
        sentAt: now - 9 * H,
        fromOperator: true,
        project: "p1",
      },
      {
        id: "m2",
        subject: "Re: Northwind pilot: ready to sign",
        from: "maya@northwind.co",
        fromName: "Maya Chen",
        to: [acct.email],
        body: "Thanks. Legal wants the indemnity language back to the March draft. Can we keep everything else as it stands?",
        sentAt: now - 8 * H,
        sort: { wants: "reply", scheduling: false, category: "Clients", finance: "none", reason: "Maya asks whether the rest of the scope stays as written." },
        project: "p1",
      },
      {
        id: "m3",
        subject: "Re: Northwind pilot: ready to sign",
        from: "maya@northwind.co",
        fromName: "Maya Chen",
        to: [acct.email, "priya@northwind.co"],
        body:
          "Hunter, we are ready to sign. Two asks before Friday:\n\n" +
          "1. Confirm the pilot runs on our staging account, not production.\n" +
          "2. Send the SOW as a PDF so procurement can attach it.\n\n" +
          "Does Thursday at 2:00 PM work for a 20 minute walkthrough with Priya?",
        sentAt: now - 1 * H,
        files: ["SOW-draft.pdf"],
        sort: { wants: "reply", scheduling: true, category: "Clients", finance: "none", reason: "A client confirms the deal, asks two questions and proposes Thursday." },
        project: "p1",
      },
    ],
  },
  {
    id: "t2",
    subject: "Invoice 4471 is 9 days overdue",
    messages: [
      {
        id: "m4",
        subject: "Invoice 4471 is 9 days overdue",
        from: "dana@vendor.com",
        fromName: "Dana Reyes",
        to: [acct.email],
        body: "Invoice 4471 for £2,400 was due on the 26th. Could you let me know when it goes out? Happy to re-send the PDF.",
        sentAt: now - 5 * H,
        sort: { wants: "action", scheduling: false, category: "Money", finance: "expense", reason: "An invoice is overdue and Dana is waiting on a date." },
        project: "p3",
      },
    ],
  },
  {
    id: "t3",
    subject: "Cabinet quote, revised",
    messages: [
      {
        id: "m5",
        subject: "Cabinet quote, revised",
        from: "quotes@shop.com",
        fromName: "Harrow Joinery",
        to: [acct.email],
        body: "Revised quote attached: oak fronts, soft-close, fitted the week of the 19th. The price holds for 14 days.",
        sentAt: now - 6 * H,
        files: ["quote-revised.pdf"],
        sort: { wants: "reply", scheduling: false, category: null, finance: "expense", reason: "A quote that expires in 14 days needs an answer." },
        project: "p2",
      },
    ],
  },
  {
    id: "t4",
    subject: "Your October statement is ready",
    messages: [
      {
        id: "m6",
        subject: "Your October statement is ready",
        from: "statements@bill.com",
        fromName: "Bill",
        to: [acct.email],
        body: "Your October statement is ready to download. Nothing is owed on this one.",
        sentAt: now - 11 * H,
        sort: { wants: "knowing", scheduling: false, category: "Money", finance: "none", reason: "A statement with nothing owed on it." },
        project: "p3",
      },
    ],
  },
  {
    id: "t5",
    subject: "20% off everything, this weekend only",
    messages: [
      {
        id: "m7",
        subject: "20% off everything, this weekend only",
        from: "news@acme.com",
        fromName: "Acme",
        to: [acct.email],
        body: "Three days only. Shop the sale before it ends on Sunday night.",
        sentAt: now - 13 * H,
        sort: { wants: "bin", scheduling: false, category: null, finance: "none", reason: "A marketing mail that asks nothing." },
      },
    ],
  },
];

for (const t of threads) {
  const last = t.messages[t.messages.length - 1]!;
  db.insert(schema.threads)
    .values({
      id: `${acct.id}:${t.id}`,
      accountId: acct.id,
      providerThreadId: t.id,
      subject: t.subject,
      lastMessageAt: last.sentAt,
      lastFromOperator: last.fromOperator ?? false,
    })
    .onConflictDoNothing()
    .run();

  for (const m of t.messages) {
    const id = `${acct.id}:${m.id}`;
    db.insert(schema.messages)
      .values({
        id,
        accountId: acct.id,
        providerMessageId: m.id,
        threadId: `${acct.id}:${t.id}`,
        rfcMessageId: `<${m.id}@northwind.co>`,
        fromAddress: m.from,
        fromName: m.fromName,
        toAddresses: m.to,
        ccAddresses: [],
        subject: m.subject,
        bodyText: m.body,
        snippet: m.body.slice(0, 120),
        attachmentNames: m.files ?? [],
        isFromOperator: m.fromOperator ?? false,
        folder: "inbox",
        sentAt: m.sentAt,
        receivedAt: m.sentAt,
      })
      .onConflictDoNothing()
      .run();

    if (m.sort) {
      db.insert(schema.sorts)
        .values({ messageId: id, ...m.sort, model: "demo", labeledAt: m.sentAt, sortedAt: m.sentAt, createdAt: m.sentAt })
        .onConflictDoNothing()
        .run();
    }
    if (m.project) {
      db.insert(schema.projectAssignments)
        .values({ messageId: id, projectId: m.project, source: "auto", score: 0.81, assignedAt: m.sentAt })
        .onConflictDoNothing()
        .run();
    }
  }
}

db.insert(schema.drafts)
  .values({
    id: "demo-draft-1",
    threadId: `${acct.id}:t1`,
    replyToMessageId: `${acct.id}:m3`,
    accountId: acct.id,
    originalText:
      "Maya, good news on both counts.\n\n" +
      "1. The pilot runs on staging only. Nothing touches production until you sign it off in writing.\n" +
      "2. The SOW goes over as a PDF tomorrow morning, addressed to procurement.\n\n" +
      "Thursday at 2:00 PM works. I will send the invite to you and Priya today.\n\n" +
      "Hunter",
    finalText: null,
    toAddresses: ["maya@northwind.co"],
    ccAddresses: ["priya@northwind.co"],
    bccAddresses: [],
    status: "pending",
    mode: "reply",
    model: "claude-opus-5",
    createdAt: now - 40 * 60_000,
    updatedAt: now - 40 * 60_000,
  })
  .onConflictDoNothing()
  .run();

db.insert(schema.drafts)
  .values({
    id: "demo-draft-2",
    threadId: `${acct.id}:t3`,
    replyToMessageId: `${acct.id}:m5`,
    accountId: acct.id,
    originalText:
      "Thanks for turning this around so fast.\n\n" +
      "The oak fronts and the soft-close are what we want. The week of the 19th works at our end.\n\n" +
      "One question before I confirm: does the price include taking the old units away?\n\n" +
      "Hunter",
    finalText: null,
    toAddresses: ["quotes@shop.com"],
    ccAddresses: [],
    bccAddresses: [],
    status: "pending",
    mode: "reply",
    model: "claude-opus-5",
    createdAt: now - 25 * 60_000,
    updatedAt: now - 25 * 60_000,
  })
  .onConflictDoNothing()
  .run();

console.log(`seeded ${threads.length} threads and 2 pending drafts into ${cfg.dbPath}`);
