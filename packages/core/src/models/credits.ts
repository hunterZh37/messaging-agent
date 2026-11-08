import { desc, inArray } from "drizzle-orm";
import { now as nowMs, type Db } from "../db/client";
import { modelCalls } from "../db/schema";

/**
 * Has the sorter run out of credits (operator, 2026-11-08: "fix the jev
 * credits alerting")?
 *
 * Jev's credits ran out on 2026-11-06 at 14:15 and nothing said so. For the
 * next forty-four hours every sort failed with a 402 — 3,490 of them — mail
 * piled up unsorted, and the only sign was a line in the log. The operator
 * found out by noticing the inbox had gone quiet. This is the same failure
 * the sign-in notice was built for (2026-10-09): the kind that hides as
 * silence.
 *
 * It is read off the usage ledger rather than off the sort, because the
 * ledger already writes a row per call, answered or not, with the provider's
 * own words in `error`. Nothing in the sort path has to change to be watched.
 */

/** The roles that sort mail; a drafter or chat failure is a different thing to say. */
const SORTER_ROLES = ["sorter", "sorter_backlog"];

/**
 * Is this the provider saying "you have not paid", rather than a timeout, a
 * bad request or a model that fell over?
 *
 * Anchored at the front (review, 2026-11-08). `\b402\b` anywhere matched the
 * body too, and the body is 200 characters of the provider's arbitrary text:
 * `jev 500: {"retry_after": 402}` would have told the operator to go and
 * top up an account that was fully paid. The adapters all write
 * `<name> <status>: <body>`, so the status is the second word or nothing.
 */
export function isBillingError(error: string | null | undefined): boolean {
  if (!error) return false;
  if (/^[a-z][\w-]* 402\b/i.test(error)) return true;
  // The words providers use when they say it in prose rather than in a status.
  return /billing_error|no available[^.]*credits|credit balance is too low|insufficient[_ ]?(funds|credits|quota)|exceeded your current quota/i.test(error);
}

export interface CreditsState {
  /** The newest sorter call was refused for want of credits. */
  out: boolean;
  /** The newest sorter call was answered: whatever was wrong is over. */
  working: boolean;
  /** When that call was, so a caller can tell a live outage from a stale row. */
  at: number | null;
  /** How many calls in a row have been refused. A floor when `capped`. */
  failures: number;
  /** When the run of refusals began. A ceiling when `capped` — it began at least this early. */
  since: number | null;
  /** The run is longer than one window: `failures` and `since` are bounds, not facts. */
  capped: boolean;
  /** Which provider refused, so the notice can name the right console. */
  provider: string | null;
  /** What the provider said, trimmed, for the log — never for the lock screen. */
  message: string | null;
}

export const CREDITS_UNKNOWN: CreditsState = {
  out: false,
  working: false,
  at: null,
  failures: 0,
  since: null,
  capped: false,
  provider: null,
  message: null,
};

export const CREDITS_OK: CreditsState = { ...CREDITS_UNKNOWN, working: true };

interface LedgerRow {
  at: number;
  error: string | null;
  provider?: string | null;
}

/**
 * The run of refusals at the head of the ledger. Pure, so the shape of the
 * answer can be tested without a database.
 *
 * Three answers, not two (review, 2026-11-08). A newest call that worked is
 * `working`; one that was refused is `out`; anything else — an empty ledger,
 * a timeout, a 500 — is neither, and the caller must hold whatever it
 * already believed. Collapsing that third case into "fine" made one dropped
 * connection in the middle of an outage look like a recovery, and the next
 * refusal then buzzed the phone again.
 */
export function creditsStateOf(rows: LedgerRow[], windowSize = rows.length): CreditsState {
  const head = rows[0];
  if (!head) return CREDITS_UNKNOWN;
  if (!head.error) return { ...CREDITS_OK, at: head.at, provider: head.provider ?? null };
  if (!isBillingError(head.error)) return { ...CREDITS_UNKNOWN, at: head.at, provider: head.provider ?? null };
  let failures = 0;
  let since = head.at;
  for (const row of rows) {
    if (!isBillingError(row.error)) break;
    failures++;
    since = row.at;
  }
  return {
    out: true,
    working: false,
    at: head.at,
    failures,
    since,
    // Every row read was a refusal, so the run runs off the end of what was
    // read: the count is a floor and `since` is as early as this can prove.
    capped: failures >= windowSize && windowSize > 0,
    provider: head.provider ?? null,
    message: head.error.slice(0, 160),
  };
}

/**
 * How many of the newest calls are read. Large enough that a short outage
 * reports an exact count, small enough to stay a cheap query on every tick
 * of the mail clock; the verdict itself only needs the first row, and a run
 * longer than this says so with `capped` rather than guessing.
 */
export const CREDITS_WINDOW = 500;

/** The sorter's credit state, read from the usage ledger. */
export function creditsState(db: Db, limit = CREDITS_WINDOW): CreditsState {
  const rows = db
    .select({ at: modelCalls.at, error: modelCalls.error, provider: modelCalls.provider })
    .from(modelCalls)
    .where(inArray(modelCalls.role, SORTER_ROLES))
    .orderBy(desc(modelCalls.at))
    .limit(limit)
    .all();
  return creditsStateOf(rows, limit);
}

/**
 * How long a refusal at the head of the ledger still counts as live.
 *
 * The head row only moves when a sort is attempted, and a sort is only
 * attempted when mail arrives — so an outage that ended hours ago can still
 * be the newest thing in the ledger. Without this, topping up and then
 * restarting the server (a deploy, a crash) buzzed the phone about an outage
 * that was already over, because the memory of having said it lives in the
 * process and the stale row does not (review, 2026-11-08).
 *
 * Long enough to cover a quiet evening between two pieces of mail, short
 * enough that yesterday's refusal is not treated as today's.
 */
export const CREDITS_FRESH_MS = 30 * 60_000;

/** Is this refusal recent enough to be happening now rather than to have happened? */
export function creditsLive(state: CreditsState, now: number = nowMs()): boolean {
  return state.out && state.at !== null && now - state.at <= CREDITS_FRESH_MS;
}

