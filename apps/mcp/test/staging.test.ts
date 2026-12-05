import { describe, expect, it } from "vitest";
import { STAGING_TTL_MS, Staging } from "../src/staging";

const mail = { draftId: "d1", finalText: "Hi", to: ["a@x.test"], cc: [], bcc: [], fromEmail: "me@x.test", subject: "Re: hi", fingerprint: "fp-1" };

describe("Staging", () => {
  it("hands back exactly what was staged", () => {
    const s = new Staging(() => 1_000, () => "tok");
    const staged = s.put(mail);
    expect(staged.token).toBe("tok");
    expect(s.take("tok")).toMatchObject(mail);
  });

  it("expires a token it staged, and holds nothing after", () => {
    let t = 0;
    const s = new Staging(() => t, () => "tok");
    s.put(mail);
    t = STAGING_TTL_MS + 1;
    expect(() => s.take("tok")).toThrow(/unknown or has expired/);
    expect(s.size).toBe(0);
  });

  it("keeps a token that is exactly one millisecond young enough", () => {
    let t = 0;
    const s = new Staging(() => t, () => "tok");
    s.put(mail);
    t = STAGING_TTL_MS - 1;
    expect(s.take("tok").draftId).toBe("d1");
  });

  it("forgets a token the moment it is taken, so no send happens twice", () => {
    const s = new Staging(() => 1_000, () => "tok");
    s.put(mail);
    s.take("tok");
    expect(s.size).toBe(0);
    expect(() => s.take("tok")).toThrow();
  });

  it("holds two sends apart", () => {
    let n = 0;
    const s = new Staging(() => 1_000, () => `tok-${++n}`);
    s.put(mail);
    s.put({ ...mail, draftId: "d2", to: ["b@x.test"] });
    expect(s.take("tok-2").draftId).toBe("d2");
    expect(s.take("tok-1").draftId).toBe("d1");
  });

  it("peek reads without spending, so a refusal costs nothing", () => {
    const s = new Staging(() => 1_000, () => "tok");
    s.put(mail);
    expect(s.peek("tok").draftId).toBe("d1");
    expect(s.peek("tok").draftId).toBe("d1");
    expect(s.size).toBe(1);
  });

  it("peek refuses an expired token just as take does", () => {
    let t = 0;
    const s = new Staging(() => t, () => "tok");
    s.put(mail);
    t = STAGING_TTL_MS + 1;
    expect(() => s.peek("tok")).toThrow(/unknown or has expired/);
  });

  it("carries the fingerprint of the draft it was made from", () => {
    const s = new Staging(() => 1_000, () => "tok");
    expect(s.put(mail).fingerprint).toBe("fp-1");
  });
});
