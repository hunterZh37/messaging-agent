import { creditsLive, type CreditsState, type Notice } from "@messaging-agent/core";
import type { SendNotice } from "./signinPush";

/**
 * Telling the phone the sorter has run out of credits (operator, 2026-11-08:
 * "fix the jev credits alerting").
 *
 * Jev's credits ran out on 2026-11-06 at 14:15. For the next forty-four
 * hours every sort failed with a 402 — 3,490 of them — mail piled up
 * unsorted, and nothing said a word. The operator found out by noticing the
 * inbox had gone quiet, which is how they found two locked-out inboxes in
 * October. Silence is this system's worst failure, and this closes the
 * second of its two doors.
 *
 * Built the way the sign-in notice is (`signinPush.ts`), for the same two
 * reasons. The mail clock ticks every two minutes, so an outage lasting two
 * days must buzz once and not seven hundred times. And a notice that was
 * never delivered must not count as said, or a push service answering 500
 * swallows the whole outage.
 */

/** What has been said, held by the caller so a recovery can clear it. */
export interface CreditsSaid {
  /** A phone has received the notice; stop sending until a sort succeeds. */
  out: boolean;
  /** A send has been attempted, delivered or not, so the log says it once. */
  tried?: boolean;
  /** A send is on the wire right now, so two ticks cannot both send. */
  sending?: boolean;
}

/**
 * How long a refusal must have stood before the phone hears about it. A 402
 * is not a blip, but a top-up lands mid-tick often enough that waiting out
 * one cycle of the mail clock costs nothing and spares a buzz that would be
 * stale before it was read.
 */
export const CREDITS_GRACE_MS = 5 * 60_000;

/**
 * Is this worth a buzz? Three things have to hold: the newest sorter call
 * was refused, that call is recent enough to be happening now rather than
 * to have happened (`creditsLive`), and the run has stood past the grace.
 */
export function creditsWorthSaying(state: CreditsState, now: number): boolean {
  return creditsLive(state, now) && state.since !== null && now - state.since >= CREDITS_GRACE_MS;
}

/**
 * One tick's worth of telling them.
 *
 * Only a sort that actually succeeded clears the memory (review,
 * 2026-11-08). A timeout or a 500 at the head of the ledger says nothing
 * about whether the account is paid, and treating it as a recovery meant one
 * dropped connection mid-outage re-armed the notice and buzzed the phone a
 * second time for the same thing.
 *
 * Being out is only remembered once a send reports that something received
 * it; until then every tick tries again, which is also what reaches a phone
 * that subscribes after the credits ran out.
 */
export async function announceCredits(
  said: CreditsSaid,
  state: CreditsState,
  send: SendNotice,
  now: number = Date.now(),
): Promise<{ announced: boolean; delivered: boolean }> {
  if (state.working) {
    said.out = false;
    said.tried = false;
    return { announced: false, delivered: false };
  }
  // A send that outlives its tick must not be started twice: the device
  // collapses them by tag, but two pushes still go out.
  if (said.out || said.sending || !creditsWorthSaying(state, now)) return { announced: false, delivered: false };
  said.sending = true;
  try {
    const { sent } = await send(creditsNotice(state, now));
    said.tried = true;
    if (sent > 0) said.out = true;
    return { announced: true, delivered: sent > 0 };
  } finally {
    said.sending = false;
  }
}

/** "25 minutes", "three hours", "two days": how long this has been going on. */
export function forHowLong(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"}`;
  return `${Math.floor(hours / 24)} days`;
}

/**
 * Which console to send them to. The detector watches whichever model holds
 * the sorter role, so the notice must not promise Jev when Anthropic was the
 * one that refused (review, 2026-11-08): Anthropic has a billing error of
 * its own, and "top up at console.typesafe.ai" would be the wrong door.
 */
export function providerSaid(provider: string | null): { name: string; topUp: string | null } {
  if (provider === "typesafe") return { name: "Jev", topUp: "console.typesafe.ai" };
  if (provider === "anthropic") return { name: "Claude", topUp: "console.anthropic.com" };
  return { name: provider ? `The sorter (${provider})` : "The sorter", topUp: null };
}

/**
 * What the phone shows. It says what has stopped rather than what failed:
 * "402" and "billing_error" are the provider's words and mean nothing on a
 * lock screen, while "your mail is not being sorted" is the thing that is
 * actually true and the reason to get up and fix it. One tag, so a second
 * tick never stacks a second notification.
 *
 * A run longer than the window read says "at least", because the count and
 * the start are then bounds rather than facts (review, 2026-11-08): the
 * first version would have read "500 sorts in the last 6 hours" in the
 * thirty-eighth hour of an outage.
 */
export function creditsNotice(state: CreditsState, now: number = Date.now()): Notice {
  const { name, topUp } = providerSaid(state.provider);
  const howLong = state.since === null ? null : forHowLong(now - state.since);
  const sorts = `${state.failures} sort${state.failures === 1 ? "" : "s"}`;
  const run = state.capped
    ? `at least ${sorts} have failed`
    : howLong
      ? `${sorts} failed in the last ${howLong}`
      : `${sorts} failed`;
  const fix = topUp ? ` Top up at ${topUp}.` : " Top up to start it again.";
  return {
    title: "Celeste has stopped sorting your mail",
    body: `${name} is out of credits — ${run}. Nothing is lost; it sorts again once there are credits.${fix}`,
    url: "/usage",
    tag: "celeste-credits",
  };
}
