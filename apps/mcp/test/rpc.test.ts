import { describe, expect, it } from "vitest";
import { handle, negotiate, splitLines, METHOD_NOT_FOUND, PARSE_ERROR, PROTOCOL_VERSIONS, type Handlers } from "../src/rpc";
import { ArgError } from "../src/args";

function handlers(overrides: Partial<Handlers> = {}): Handlers {
  return {
    info: { name: "celeste", version: "0.0.1" },
    listTools: () => [{ name: "celeste_search_messages" }],
    callTool: async (name) => `ran ${name}`,
    ...overrides,
  };
}

const call = (obj: unknown, h: Handlers = handlers()) => handle(JSON.stringify(obj), h);

describe("splitLines", () => {
  it("keeps the unfinished tail for the next chunk", () => {
    expect(splitLines('{"a":1}\n{"b":2')).toEqual({ lines: ['{"a":1}'], rest: '{"b":2' });
  });

  it("yields nothing when no line is complete", () => {
    expect(splitLines('{"a"')).toEqual({ lines: [], rest: '{"a"' });
  });

  it("drops the blank lines between messages", () => {
    expect(splitLines("{}\n\n{}\n").lines).toEqual(["{}", "{}"]);
  });
});

describe("negotiate", () => {
  it("answers with the version the client asked for when it is one we speak", () => {
    expect(negotiate("2024-11-05")).toBe("2024-11-05");
  });

  it("answers with our newest when the client asks for one we do not speak", () => {
    expect(negotiate("1999-01-01")).toBe(PROTOCOL_VERSIONS[0]);
    expect(negotiate(undefined)).toBe(PROTOCOL_VERSIONS[0]);
  });
});

describe("handle", () => {
  it("answers initialize with the tools capability and who we are", async () => {
    const res = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(res).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "celeste", version: "0.0.1" } },
    });
  });

  it("answers a notification with nothing", async () => {
    expect(await call({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
  });

  it("does not run a tool for a message with no id, and does not answer it", async () => {
    let ran = false;
    const h = handlers({ callTool: async (n) => { ran = true; return `ran ${n}`; } });
    const res = await call({ jsonrpc: "2.0", method: "tools/call", params: { name: "celeste_confirm_send", arguments: { token: "t" } } }, h);
    expect(res).toBeNull();
    expect(ran).toBe(false);
  });

  it("treats an explicit null id the same way", async () => {
    let ran = false;
    const h = handlers({ callTool: async (n) => { ran = true; return `ran ${n}`; } });
    expect(await call({ jsonrpc: "2.0", id: null, method: "tools/call", params: { name: "celeste_list_drafts" } }, h)).toBeNull();
    expect(ran).toBe(false);
  });

  it("lists the tools", async () => {
    const res = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(res).toMatchObject({ id: 2, result: { tools: [{ name: "celeste_search_messages" }] } });
  });

  it("answers ping, so the connection is not thought dead", async () => {
    expect(await call({ jsonrpc: "2.0", id: 3, method: "ping" })).toEqual({ jsonrpc: "2.0", id: 3, result: {} });
  });

  it("returns a tool's answer as text content", async () => {
    const res = await call({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "celeste_list_drafts", arguments: {} } });
    expect(res).toMatchObject({ id: 4, result: { content: [{ type: "text", text: "ran celeste_list_drafts" }] } });
  });

  it("hands a refusing tool back as content the model can read, not a protocol error", async () => {
    const h = handlers({
      callTool: () => Promise.reject(new ArgError("At least one To recipient is required.")),
    });
    const res = await call({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "celeste_prepare_send", arguments: {} } }, h);
    expect(res).toMatchObject({
      id: 5,
      result: { isError: true, content: [{ type: "text", text: "At least one To recipient is required." }] },
    });
    expect(res).not.toHaveProperty("error");
  });

  it("keeps an internal error off the model, and says nothing was sent", async () => {
    const h = handlers({ callTool: () => Promise.reject(new Error("SqliteError: no such table: drafts at /Users/someone/secret/path.sqlite")) });
    const res = await call({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "celeste_list_drafts", arguments: {} } }, h);
    const text = (res as { result: { content: { text: string }[] } }).result.content[0]!.text;
    expect(text).not.toContain("secret/path");
    expect(text).not.toContain("SqliteError");
    expect(text).toContain("nothing was sent");
  });

  it("survives a throw that is not an Error", async () => {
    const h = handlers({ callTool: () => Promise.reject("just a string") });
    const res = await call({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "celeste_list_drafts", arguments: {} } }, h);
    const text = (res as { result: { content: { text: string }[] } }).result.content[0]!.text;
    expect(typeof text).toBe("string");
    expect(text.length).toBeGreaterThan(0);
  });

  it("refuses a tools/call with no tool named", async () => {
    const res = await call({ jsonrpc: "2.0", id: 6, method: "tools/call", params: {} });
    expect(res).toMatchObject({ id: 6, error: { message: "tools/call needs a tool name" } });
  });

  it("reports a line that is not JSON", async () => {
    const res = await handle("{not json", handlers());
    expect(res).toMatchObject({ id: null, error: { code: PARSE_ERROR } });
  });

  it("reports a method it does not have", async () => {
    const res = await call({ jsonrpc: "2.0", id: 7, method: "resources/list" });
    expect(res).toMatchObject({ id: 7, error: { code: METHOD_NOT_FOUND } });
  });

  it("refuses a message with no method", async () => {
    expect(await call({ jsonrpc: "2.0", id: 8 })).toMatchObject({ id: 8, error: { message: "method is required" } });
  });
});
