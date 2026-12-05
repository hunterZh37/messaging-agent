import { AccountAuthError } from "@messaging-agent/core";
import { ArgError } from "./args";
import { StagingError } from "./staging";

/**
 * Which failures may be repeated to the model, and which may not (review,
 * 2026-12-02).
 *
 * A tool that refuses on purpose should say why, because the model can act on
 * it: a missing argument, an expired token, a draft that moved. Anything else
 * reaching this process is a SQLite error, a connector error or a filesystem
 * error, and those carry server hostnames, absolute paths and sometimes an
 * address. They go to stderr, where Claude Desktop files them for the
 * operator, and the model is told only that the tool failed.
 */
export class ToolFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolFailure";
  }
}

/**
 * `AccountAuthError` is core's own way of saying "this account needs
 * reconnecting", in a sentence written for the operator and naming only their
 * own address. Tried against the real process it was the most useful thing
 * the confirm tool could say, so it is spoken rather than swallowed.
 */
const SPEAKABLE = [ArgError, StagingError, ToolFailure, AccountAuthError] as const;

export function speakable(err: unknown): boolean {
  return SPEAKABLE.some((kind) => err instanceof kind);
}

/**
 * What the model is shown. A non-Error throw is possible (a string, a plain
 * object), so nothing here reads `.message` without checking first — an
 * undefined `text` would be an invalid content block.
 */
export function forModel(err: unknown): string {
  if (speakable(err) && err instanceof Error && err.message) return err.message;
  return "That tool failed. The reason is in Claude Desktop's log for this connector (~/Library/Logs/Claude); nothing was sent.";
}

/** What stderr gets: everything, so the operator can see what the model could not. */
export function forLog(err: unknown): string {
  if (err instanceof Error) return err.stack ?? `${err.name}: ${err.message}`;
  return `non-Error thrown: ${String(err)}`;
}
