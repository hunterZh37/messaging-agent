/**
 * MCP over stdin and stdout: one JSON-RPC message per line (2026-12-02).
 *
 * Hand-rolled rather than taken from the SDK, the same way the client half
 * for the scheduling agent is (packages/core/src/alex/client.ts). The surface
 * a stdio server has to answer is five methods wide, and a dependency that
 * Claude Desktop spawns on every launch is one more thing to keep installed.
 *
 * Everything here is pure, bar one write to stderr for an error the model is
 * not shown: a line of text in, a line of text out. The process itself lives
 * in main.ts, so the protocol can be tested without one.
 */
import { forLog, forModel, speakable } from "./errors";

/** The most one line of stdin may be before it is refused rather than buffered forever. */
export const MAX_LINE_BYTES = 4 * 1024 * 1024;

/** The version of the protocol this server speaks. Claude Desktop sends its own; see `negotiate`. */
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

export interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export type RpcId = string | number | null;

export interface RpcResult {
  jsonrpc: "2.0";
  id: RpcId;
  result: unknown;
}

export interface RpcFailure {
  jsonrpc: "2.0";
  id: RpcId;
  error: { code: number; message: string };
}

export type RpcResponse = RpcResult | RpcFailure;

/** JSON-RPC's own codes, the three a server this small can hit. */
export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;

export interface ServerInfo {
  name: string;
  version: string;
}

export interface Handlers {
  info: ServerInfo;
  listTools: () => unknown[];
  callTool: (name: string, args: unknown) => Promise<string>;
}

/**
 * The version both sides will use: whatever the client asked for when this
 * server knows it, and this server's newest when it does not. Saying our own
 * back is what the spec asks for, and Claude Desktop accepts it.
 */
export function negotiate(asked: unknown): string {
  const first = PROTOCOL_VERSIONS[0];
  if (typeof asked !== "string") return first;
  return (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : first;
}

/**
 * Splits whatever arrived on stdin into whole lines, keeping the unfinished
 * tail for the next chunk. A message can be split across reads at any byte,
 * so the tail is the whole point of this function.
 */
export function splitLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  return { lines: parts.map((l) => l.trim()).filter((l) => l !== ""), rest };
}

function id(message: RpcMessage): RpcId {
  const v = message.id;
  return typeof v === "string" || typeof v === "number" ? v : null;
}

/**
 * One message in, one response out, or null when there is nothing to answer.
 *
 * A notification (no id) is answered with nothing, which is what tells
 * `notifications/initialized` apart from a call. A tool that refuses comes
 * back as a *result* carrying `isError`, not as a JSON-RPC error: the model
 * is meant to read the refusal and act on it, and a protocol error is not
 * shown to it.
 */
export async function handle(line: string, handlers: Handlers): Promise<RpcResponse | null> {
  let message: RpcMessage;
  try {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
    message = parsed as RpcMessage;
  } catch {
    return { jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "could not parse that as a JSON-RPC message" } };
  }

  const method = message.method;
  if (typeof method !== "string") {
    return { jsonrpc: "2.0", id: id(message), error: { code: INVALID_REQUEST, message: "method is required" } };
  }

  // A message with no id is a notification: it gets no answer, and nothing it
  // asks for is carried out (review, 2026-12-02). Returning here rather than
  // only for the `notifications/` prefix is what stops a `tools/call` with no
  // id from running a tool — `celeste_confirm_send` among them — and then
  // replying into the void with `id: null`.
  if (message.id === undefined || message.id === null) return null;

  switch (method) {
    case "initialize": {
      const params = (typeof message.params === "object" && message.params !== null ? message.params : {}) as Record<string, unknown>;
      return {
        jsonrpc: "2.0",
        id: id(message),
        result: {
          protocolVersion: negotiate(params["protocolVersion"]),
          capabilities: { tools: { listChanged: false } },
          serverInfo: handlers.info,
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id: id(message), result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id: id(message), result: { tools: handlers.listTools() } };
    case "tools/call": {
      const params = (typeof message.params === "object" && message.params !== null ? message.params : {}) as Record<string, unknown>;
      const name = params["name"];
      if (typeof name !== "string") {
        return { jsonrpc: "2.0", id: id(message), error: { code: INVALID_REQUEST, message: "tools/call needs a tool name" } };
      }
      try {
        const text = await handlers.callTool(name, params["arguments"]);
        return { jsonrpc: "2.0", id: id(message), result: { content: [{ type: "text", text }] } };
      } catch (err) {
        // A deliberate refusal goes back as content, so the model reads it and
        // can fix the call — a JSON-RPC error would not let it. Anything else
        // is a SQLite, connector or filesystem error carrying hostnames and
        // paths, so only stderr gets that (review, 2026-12-02).
        if (!speakable(err)) process.stderr.write(`celeste-mcp: ${name} failed: ${forLog(err)}\n`);
        return {
          jsonrpc: "2.0",
          id: id(message),
          result: { content: [{ type: "text", text: forModel(err) }], isError: true },
        };
      }
    }
    default:
      return { jsonrpc: "2.0", id: id(message), error: { code: METHOD_NOT_FOUND, message: `no such method: ${method}` } };
  }
}
