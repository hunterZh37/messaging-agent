/**
 * Reading a tool's arguments (2026-12-02). Everything here arrives from a
 * model, so nothing is assumed: a missing string, a number where a list
 * belongs and a stray null all come back as the same plain refusal, in words
 * the model can act on rather than a stack trace it will paraphrase.
 */
export class ArgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArgError";
  }
}

export function record(args: unknown): Record<string, unknown> {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) throw new ArgError("arguments must be an object");
  return args as Record<string, unknown>;
}

export function str(args: Record<string, unknown>, name: string): string {
  const v = args[name];
  if (typeof v !== "string" || v.trim() === "") throw new ArgError(`${name} is required and must be a non-empty string`);
  return v;
}

export function optStr(args: Record<string, unknown>, name: string): string | undefined {
  const v = args[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new ArgError(`${name} must be a string`);
  return v;
}

/** A bounded count, so a model asking for 10,000 hits gets the cap, not the mailbox. */
export function optCount(args: Record<string, unknown>, name: string, fallback: number, max: number): number {
  const v = args[name];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new ArgError(`${name} must be a whole number of at least 1`);
  return Math.min(v, max);
}

/**
 * A list of addresses. A bare string is taken as a list of one, because a
 * model writing `"to": "someone@example.test"` means the obvious thing and
 * refusing it teaches it nothing. Blanks are dropped; the caller decides
 * whether empty is allowed.
 */
export function optList(args: Record<string, unknown>, name: string): string[] | undefined {
  const v = args[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v.split(",").map((s) => s.trim()).filter(Boolean);
  if (!Array.isArray(v)) throw new ArgError(`${name} must be an array of strings`);
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string") throw new ArgError(`${name} must be an array of strings`);
    const trimmed = item.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

export function optEnum<T extends string>(args: Record<string, unknown>, name: string, allowed: readonly T[]): T | undefined {
  const v = args[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !allowed.includes(v as T)) throw new ArgError(`${name} must be one of: ${allowed.join(", ")}`);
  return v as T;
}
