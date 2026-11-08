import { describe, it, expect, vi } from "vitest";
import { CREDITS_FRESH_MS, type CreditsState } from "@messaging-agent/core";
import { announceCredits, CREDITS_GRACE_MS, creditsNotice, creditsWorthSaying, forHowLong, providerSaid, type CreditsSaid } from "../lib/creditsPush";

/**
 * Jev's credits ran out on 2026-11-06 at 14:15 and nothing said so for
 * forty-four hours (operator, 2026-11-08). The mail clock ticks every two
 * minutes, so the hard part is saying it exactly once.
 */
const NOW = 1_762_600_000_000;

/** Mid-outage: refused just now, having been refused for hours. */
const out = (over: Partial<CreditsState> = {}): CreditsState => ({
  out: true,
  working: false,
  at: NOW - 60_000,
  failures: 412,
  since: NOW - 6 * 3_600_000,
  capped: false,
  provider: "typesafe",
  message: "jev 402: billing_error",
  ...over,
});

const working: CreditsState = { out: false, working: true, at: NOW, failures: 0, since: null, capped: false, provider: "typesafe", message: null };
/** Neither: a timeout at the head of the ledger says nothing about money. */
const unknown: CreditsState = { ...working, working: false, message: "fetch failed" };

const sent = () => vi.fn(async () => ({ sent: 1, gone: 0 }));
const swallowed = () => vi.fn(async () => ({ sent: 0, gone: 0 }));

describe("deciding it is worth a buzz", () => {
  it("holds a refusal that is seconds old", () => {
    expect(creditsWorthSaying(out({ since: NOW - 30_000 }), NOW)).toBe(false);
  });

  it("says one that has stood past the grace", () => {
    expect(creditsWorthSaying(out({ since: NOW - CREDITS_GRACE_MS }), NOW)).toBe(true);
  });

  it("says nothing when the sorter is working", () => {
    expect(creditsWorthSaying(working, NOW)).toBe(false);
  });

  /**
   * The restart case (review, 2026-11-08). The head of the ledger only moves
   * when a sort is attempted, so an outage that ended last night can still
   * be the newest row. Topping up and then deploying must not buzz about it.
   */
  it("ignores a refusal too old to be happening now", () => {
    const stale = out({ at: NOW - CREDITS_FRESH_MS - 60_000, since: NOW - 40 * 3_600_000 });
    expect(creditsWorthSaying(stale, NOW)).toBe(false);
  });
});

describe("saying it once", () => {
  it("buzzes the first time", async () => {
    const said: CreditsSaid = { out: false };
    const send = sent();
    expect(await announceCredits(said, out(), send, NOW)).toEqual({ announced: true, delivered: true });
    expect(said.out).toBe(true);
  });

  it("stays quiet for the next seven hundred ticks", async () => {
    const said: CreditsSaid = { out: false };
    const send = sent();
    await announceCredits(said, out(), send, NOW);
    for (let tick = 1; tick <= 700; tick++) await announceCredits(said, out({ at: NOW + tick * 120_000 }), send, NOW + tick * 120_000);
    expect(send).toHaveBeenCalledOnce();
  });

  /**
   * The failure the sign-in notice was rebuilt to avoid (review, 2026-10-09):
   * a push service answering 500 must not swallow the whole outage.
   */
  it("keeps trying while nothing receives it", async () => {
    const said: CreditsSaid = { out: false };
    const send = swallowed();
    expect(await announceCredits(said, out(), send, NOW)).toEqual({ announced: true, delivered: false });
    expect(said.out).toBe(false);
    await announceCredits(said, out(), send, NOW + 120_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("reaches a phone that subscribed after the credits ran out", async () => {
    const said: CreditsSaid = { out: false };
    const send = vi.fn().mockResolvedValueOnce({ sent: 0, gone: 0 }).mockResolvedValueOnce({ sent: 1, gone: 0 });
    await announceCredits(said, out(), send, NOW);
    await announceCredits(said, out(), send, NOW + 120_000);
    expect(said.out).toBe(true);
  });

  /** Two ticks overlapping on a slow push must not both send (review, 2026-11-08). */
  it("does not send twice when a tick overtakes the one before it", async () => {
    const said: CreditsSaid = { out: false };
    let release: () => void = () => {};
    const send = vi.fn(() => new Promise<{ sent: number; gone: number }>((r) => { release = () => r({ sent: 1, gone: 0 }); }));
    const first = announceCredits(said, out(), send, NOW);
    const second = await announceCredits(said, out(), send, NOW + 120_000);
    expect(second).toEqual({ announced: false, delivered: false });
    release();
    await first;
    expect(send).toHaveBeenCalledOnce();
  });

  it("lets the next tick send after a send that threw", async () => {
    const said: CreditsSaid = { out: false };
    const send = vi.fn().mockRejectedValueOnce(new Error("push down")).mockResolvedValueOnce({ sent: 1, gone: 0 });
    await expect(announceCredits(said, out(), send, NOW)).rejects.toThrow("push down");
    expect(said.sending).toBe(false);
    expect((await announceCredits(said, out(), send, NOW + 120_000)).delivered).toBe(true);
  });
});

describe("after the top-up", () => {
  it("forgets, so the next outage is news again", async () => {
    const said: CreditsSaid = { out: false };
    const send = sent();
    await announceCredits(said, out(), send, NOW);
    await announceCredits(said, working, send, NOW + 60_000);
    expect(said.out).toBe(false);
    const later = NOW + 60_000 + CREDITS_GRACE_MS;
    await announceCredits(said, out({ at: later, since: NOW + 60_000 }), send, later);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("says nothing on the recovery itself: a fixed thing is not news", async () => {
    const said: CreditsSaid = { out: true };
    const send = sent();
    expect(await announceCredits(said, working, send, NOW)).toEqual({ announced: false, delivered: false });
    expect(send).not.toHaveBeenCalled();
  });

  /**
   * Hysteresis (review, 2026-11-08). One dropped connection in the middle of
   * an outage is not a recovery, and treating it as one buzzed the phone a
   * second time for the same outage.
   */
  it("is not re-armed by a timeout in the middle of an outage", async () => {
    const said: CreditsSaid = { out: false };
    const send = sent();
    await announceCredits(said, out(), send, NOW);
    await announceCredits(said, unknown, send, NOW + 120_000);
    expect(said.out).toBe(true);
    await announceCredits(said, out({ at: NOW + 240_000 }), send, NOW + 240_000);
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("what the lock screen reads", () => {
  it("says what stopped, not what the provider called it", () => {
    const notice = creditsNotice(out(), NOW);
    expect(notice.title).toBe("Celeste has stopped sorting your mail");
    expect(notice.body).not.toMatch(/402|billing_error/);
    expect(notice.body).toContain("out of credits");
  });

  it("says the mail is not lost, which is the first thing they will wonder", () => {
    expect(creditsNotice(out(), NOW).body).toContain("Nothing is lost");
  });

  it("names Jev's console when Jev is the sorter", () => {
    const notice = creditsNotice(out(), NOW);
    expect(notice.body).toContain("Jev is out of credits");
    expect(notice.body).toContain("console.typesafe.ai");
    expect(notice.url).toBe("/usage");
  });

  /** The detector watches whichever model holds the sorter role, so the notice must follow it. */
  it("does not send them to TypeSafe when Anthropic was the one that refused", () => {
    const notice = creditsNotice(out({ provider: "anthropic" }), NOW);
    expect(notice.body).toContain("Claude is out of credits");
    expect(notice.body).not.toContain("typesafe");
  });

  it("names no console for a provider it does not know", () => {
    const notice = creditsNotice(out({ provider: "someone-else" }), NOW);
    expect(notice.body).toContain("someone-else");
    expect(notice.body).not.toContain("console.");
  });

  it("replaces itself rather than stacking", () => {
    expect(creditsNotice(out(), NOW).tag).toBe("celeste-credits");
  });

  it("says how long and how many", () => {
    const body = creditsNotice(out(), NOW).body;
    expect(body).toContain("412 sorts failed in the last 6 hours");
  });

  it("reads right for a single failure", () => {
    expect(creditsNotice(out({ failures: 1, since: NOW - 600_000 }), NOW).body).toContain("1 sort failed");
  });

  /**
   * A run longer than the window read: the count and the start are bounds.
   * Saying "500 sorts in the last 6 hours" in the thirty-eighth hour of an
   * outage is a true number and a false impression (review, 2026-11-08).
   */
  it("says 'at least' rather than a number it cannot stand behind", () => {
    const body = creditsNotice(out({ capped: true, failures: 500 }), NOW).body;
    expect(body).toContain("at least 500 sorts have failed");
    expect(body).not.toContain("in the last");
  });
});

describe("which console", () => {
  it("knows the two the operator could be on", () => {
    expect(providerSaid("typesafe")).toEqual({ name: "Jev", topUp: "console.typesafe.ai" });
    expect(providerSaid("anthropic")).toEqual({ name: "Claude", topUp: "console.anthropic.com" });
  });

  it("falls back to no promise at all", () => {
    expect(providerSaid(null).topUp).toBe(null);
  });
});

describe("how long it has been", () => {
  it("counts in minutes under an hour", () => {
    expect(forHowLong(25 * 60_000)).toBe("25 minutes");
    expect(forHowLong(60_000)).toBe("1 minute");
  });

  it("counts in hours up to two days", () => {
    expect(forHowLong(3 * 3_600_000)).toBe("3 hours");
    expect(forHowLong(47 * 3_600_000)).toBe("47 hours");
  });

  it("counts in days past that", () => {
    expect(forHowLong(50 * 3_600_000)).toBe("2 days");
  });
});

describe("the freshness window", () => {
  it("is long enough to span a quiet evening, short enough to drop yesterday", () => {
    expect(CREDITS_FRESH_MS).toBeGreaterThanOrEqual(15 * 60_000);
    expect(CREDITS_FRESH_MS).toBeLessThanOrEqual(4 * 3_600_000);
  });
});
