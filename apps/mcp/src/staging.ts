import { randomUUID } from "node:crypto";

/**
 * The half-step between "Claude Desktop wants to send this" and the send
 * (operator, 2026-12-02: "WITH send tool, but I will have to confirm").
 *
 * Claude Desktop already asks before it runs a tool, but that dialog shows
 * raw arguments, and a long mail is the argument least likely to be read in
 * one. So the send is two tools instead of one: `celeste_prepare_send` writes
 * the mail out in full as its answer and sends nothing, and
 * `celeste_confirm_send` takes the token that answer carried. The operator
 * reads the mail as prose in the conversation, then approves the second call.
 *
 * A token is why the second call cannot send anything but what the first one
 * showed: the text and the recipients are held here, not passed back in.
 */
export interface StagedSend {
  token: string;
  draftId: string;
  finalText: string;
  to: string[];
  cc: string[];
  bcc: string[];
  /** Said back in the confirmation so the operator reads what the send will set. */
  fromEmail: string;
  subject: string;
  /**
   * What the draft looked like when the mail was written out (review,
   * 2026-12-02). The send re-reads the draft rather than taking everything
   * from this token — the subject of a composed message, the thread headers
   * and the files all come from the row at the moment of sending — so a draft
   * edited in Celeste in between would send something the operator never saw.
   * Confirming compares this and refuses when it has moved.
   */
  fingerprint: string;
  expiresAt: number;
}

/** What a staged send is missing, worded for the model that asked. */
export class StagingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StagingError";
  }
}

/** Five minutes: long enough to read a mail, short enough that a forgotten one dies. */
export const STAGING_TTL_MS = 5 * 60_000;

export class Staging {
  private readonly held = new Map<string, StagedSend>();

  constructor(
    private readonly clock: () => number = Date.now,
    private readonly mint: () => string = randomUUID,
    private readonly ttlMs: number = STAGING_TTL_MS,
  ) {}

  put(p: Omit<StagedSend, "token" | "expiresAt">): StagedSend {
    const staged: StagedSend = { ...p, token: this.mint(), expiresAt: this.clock() + this.ttlMs };
    this.held.set(staged.token, staged);
    return staged;
  }

  /**
   * Reads a staged send without spending it, for the checks that run before
   * anything can possibly go out (review, 2026-12-02): a disconnected account
   * and a draft that moved both refuse here, and refusing must not cost the
   * operator the token for a send that never left.
   */
  peek(token: string): StagedSend {
    this.sweep();
    const staged = this.held.get(token);
    if (!staged) {
      throw new StagingError("That send token is unknown or has expired. Call celeste_prepare_send again and show the mail before confirming.");
    }
    return staged;
  }

  /**
   * Spends the token. Called once every check has passed and the provider is
   * about to be handed the mail, so that the one thing a spent token means is
   * "a send was attempted", and a retry has to put the mail in front of the
   * operator again rather than going out unseen.
   */
  take(token: string): StagedSend {
    const staged = this.peek(token);
    this.held.delete(token);
    return staged;
  }

  /** How many sends are waiting on a confirmation, for the tests and nothing else. */
  get size(): number {
    this.sweep();
    return this.held.size;
  }

  private sweep(): void {
    const t = this.clock();
    for (const [token, staged] of this.held) if (staged.expiresAt <= t) this.held.delete(token);
  }
}
