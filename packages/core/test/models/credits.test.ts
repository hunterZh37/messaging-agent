import { describe, it, expect } from "vitest";
import { CREDITS_FRESH_MS, CREDITS_OK, CREDITS_UNKNOWN, creditsLive, creditsState, creditsStateOf, isBillingError } from "../../src/models/credits";
import { createJevSorter } from "../../src/models/jev";
import { openDb } from "../../src/db/client";
import { modelCalls } from "../../src/db/schema";

/**
 * Jev ran out of credits on 2026-11-06 at 14:15 and nothing said so. For
 * forty-four hours every sort failed with a 402 — 3,490 of them — and the
 * only sign was that the inbox had gone quiet (operator, 2026-11-08).
 */
const REAL = 'jev 402: {"detail":{"error_type":"billing_error","message":"Your organization has no available TypeSafe API credits. Please add more credits and/or set up auto-reload at https://console.typesafe.ai/settings/bi';

describe("telling a refusal from a failure", () => {
  it("knows the one the operator actually hit", () => {
    expect(isBillingError(REAL)).toBe(true);
  });

  it("knows the status on its own", () => {
    expect(isBillingError("jev 402: ")).toBe(true);
  });

  it("knows another provider saying it in prose", () => {
    expect(isBillingError("anthropic 400: your credit balance is too low")).toBe(true);
    expect(isBillingError("openai 429: You exceeded your current quota")).toBe(true);
  });

  it("does not read a timeout or a server fault as unpaid", () => {
    // None of these is fixed by topping up, and a notice that cries wolf is
    // one that gets swiped away.
    for (const err of ["jev 500: upstream error", "fetch failed", "jev 429: slow down", "AbortError: timed out"]) {
      expect(isBillingError(err), err).toBe(false);
    }
  });

  /**
   * The regex used to be `\b402\b` against the whole string, and the string
   * carries 200 characters of the provider's own body (review, 2026-11-08).
   */
  it("is not fooled by a 402 inside somebody else's body", () => {
    for (const err of ['jev 500: {"retry_after": 402}', "jev 503: upstream took 402 ms", "jev 400: request id req-402-xyz"]) {
      expect(isBillingError(err), err).toBe(false);
    }
  });

  it("is not fooled by a 402 inside a longer number", () => {
    expect(isBillingError("jev 4021: nonsense")).toBe(false);
  });

  it("says nothing of a call that worked", () => {
    expect(isBillingError(null)).toBe(false);
  });
});

describe("the state the ledger is in", () => {
  it("knows nothing from an empty ledger", () => {
    expect(creditsStateOf([])).toEqual(CREDITS_UNKNOWN);
  });

  it("is working when the newest call worked", () => {
    const state = creditsStateOf([{ at: 300, error: null }, { at: 200, error: REAL }]);
    expect(state.working).toBe(true);
    expect(state.out).toBe(false);
  });

  /**
   * Three answers, not two. A timeout at the head says nothing about money,
   * and reading it as "fine" let one dropped connection mid-outage re-arm
   * the notice (review, 2026-11-08).
   */
  it("knows nothing from a failure of another kind", () => {
    const state = creditsStateOf([{ at: 300, error: "fetch failed" }]);
    expect(state.out).toBe(false);
    expect(state.working).toBe(false);
  });

  it("is out when the newest call was refused", () => {
    const state = creditsStateOf([{ at: 300, error: REAL }, { at: 200, error: REAL }, { at: 100, error: null }]);
    expect(state.out).toBe(true);
    expect(state.failures).toBe(2);
    expect(state.since).toBe(200);
    expect(state.at).toBe(300);
    expect(state.capped).toBe(false);
  });

  it("counts only back to the last call that worked", () => {
    const state = creditsStateOf([{ at: 500, error: REAL }, { at: 400, error: null }, { at: 300, error: REAL }]);
    expect(state.failures).toBe(1);
    expect(state.since).toBe(500);
  });

  it("stops at a failure of another kind, which is a different outage", () => {
    const state = creditsStateOf([{ at: 500, error: REAL }, { at: 400, error: "jev 500: upstream" }, { at: 300, error: REAL }]);
    expect(state.failures).toBe(1);
  });

  /**
   * A run that fills the window is longer than the window: the count is a
   * floor and `since` is as early as this can prove, so the notice says
   * "at least" rather than a number it cannot stand behind.
   */
  it("says when the run runs off the end of what it read", () => {
    const rows = Array.from({ length: 4 }, (_, i) => ({ at: 400 - i * 100, error: REAL }));
    expect(creditsStateOf(rows, 4).capped).toBe(true);
    expect(creditsStateOf(rows, 8).capped).toBe(false);
  });

  it("carries the provider, so the notice names the right console", () => {
    expect(creditsStateOf([{ at: 1, error: REAL, provider: "typesafe" }]).provider).toBe("typesafe");
  });

  it("does not put the provider's words on the lock screen uncut", () => {
    expect(creditsStateOf([{ at: 1, error: REAL }]).message!.length).toBeLessThanOrEqual(160);
  });
});

/**
 * The head of the ledger only moves when a sort is attempted, and a sort is
 * only attempted when mail arrives — so an outage that ended last night can
 * still be the newest row this morning (review, 2026-11-08).
 */
describe("whether a refusal is still happening", () => {
  const NOW = 1_762_600_000_000;
  const out = (at: number) => ({ ...CREDITS_UNKNOWN, out: true, at, failures: 1, since: at });

  it("counts one from a minute ago", () => {
    expect(creditsLive(out(NOW - 60_000), NOW)).toBe(true);
  });

  it("does not count one from before the window", () => {
    expect(creditsLive(out(NOW - CREDITS_FRESH_MS - 1), NOW)).toBe(false);
  });

  it("is false whenever the sorter is not out", () => {
    expect(creditsLive(CREDITS_OK, NOW)).toBe(false);
    expect(creditsLive(CREDITS_UNKNOWN, NOW)).toBe(false);
  });
});

describe("read off a real ledger", () => {
  const db = () => openDb(":memory:");
  function call(d: ReturnType<typeof db>, id: string, at: number, role: string, error: string | null, provider = "typesafe") {
    d.insert(modelCalls)
      .values({ id, at, role, provider, model: "jev-latest", kind: "structured", inputTokens: 0, outputTokens: 0, latencyMs: 1, error })
      .run();
  }

  it("knows nothing from an empty ledger", () => {
    expect(creditsState(db())).toEqual(CREDITS_UNKNOWN);
  });

  it("reads the newest sorter call, whatever order it was written in", () => {
    const d = db();
    call(d, "a", 100, "sorter", null);
    call(d, "c", 300, "sorter", REAL);
    call(d, "b", 200, "sorter", null);
    expect(creditsState(d).out).toBe(true);
  });

  /**
   * The drafter and the chat run on a different provider and a different
   * key; one of them failing says nothing about whether mail can be sorted.
   */
  it("ignores the roles that are not the sorter", () => {
    const d = db();
    call(d, "a", 100, "sorter", null);
    call(d, "b", 200, "drafter", REAL);
    call(d, "c", 300, "chat", REAL);
    expect(creditsState(d).out).toBe(false);
  });

  it("counts the backlog sorter as the sorter", () => {
    const d = db();
    call(d, "a", 100, "sorter_backlog", REAL);
    expect(creditsState(d).out).toBe(true);
  });

  it("comes back the moment one call is answered", () => {
    const d = db();
    call(d, "a", 100, "sorter", REAL);
    call(d, "b", 200, "sorter", REAL);
    expect(creditsState(d).out).toBe(true);
    call(d, "c", 300, "sorter", null);
    expect(creditsState(d).working).toBe(true);
  });

  it("caps a run longer than the window it was given", () => {
    const d = db();
    for (let i = 0; i < 6; i++) call(d, `f${i}`, 100 + i, "sorter", REAL);
    expect(creditsState(d, 3).capped).toBe(true);
    expect(creditsState(d, 10).capped).toBe(false);
  });
});

/**
 * The detector matches what the sorter actually writes, not what this test
 * file thinks it writes (review, 2026-11-08): the `jev <status>: <body>`
 * format was only ever checked by eye.
 */
describe("against a refusal the real sorter wrote", () => {
  it("reads a 402 from Jev as out of credits", async () => {
    const db = openDb(":memory:");
    const body = '{"detail":{"error_type":"billing_error","message":"Your organization has no available TypeSafe API credits."}}';
    const sorter = createJevSorter({
      apiKey: "test-key",
      fetchImpl: async () => new Response(body, { status: 402 }),
      ledger: { db, ctx: { role: "sorter" } },
    });
    await expect(
      sorter.sort("criteria", [], [], {
        fromAddress: "a@b.test",
        fromName: null,
        subject: "hello",
        bodyText: "hello",
        sentAt: 1,
        attachmentNames: [],
      }),
    ).rejects.toThrow(/402/);
    const state = creditsState(db);
    expect(state.out).toBe(true);
    expect(state.provider).toBe("typesafe");
  });

  it("reads a 500 from Jev as something else entirely", async () => {
    const db = openDb(":memory:");
    const sorter = createJevSorter({
      apiKey: "test-key",
      fetchImpl: async () => new Response("upstream fell over", { status: 500 }),
      ledger: { db, ctx: { role: "sorter" } },
    });
    await expect(
      sorter.sort("criteria", [], [], { fromAddress: "a@b.test", fromName: null, subject: "x", bodyText: "x", sentAt: 1, attachmentNames: [] }),
    ).rejects.toThrow(/500/);
    const state = creditsState(db);
    expect(state.out).toBe(false);
    expect(state.working).toBe(false);
  });
});
