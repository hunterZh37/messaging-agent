#!/usr/bin/env -S npx tsx
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_LINE_BYTES, handle, splitLines, type Handlers } from "./rpc";
import { forLog } from "./errors";
import { Staging } from "./staging";

/**
 * Celeste as a tool Claude Desktop can hold (operator, 2026-12-02: "claude
 * desktop has context that celeste doesn't have").
 *
 * Claude Desktop starts this process itself and talks to it down a pipe, so
 * there is no port, no token and nothing on the network. It reads the same
 * SQLite file the always-on server reads, which is already WAL with a
 * five-second busy timeout, so the two processes do not fight.
 */

const VERSION = "0.0.1";

/**
 * stdout is the protocol, so nothing else may write to it. Core logs plenty
 * on the way up ("sqlite-vec failed to load...", and anything a connector
 * says), and one stray line of that would make Claude Desktop drop the
 * connection with a parse error. Every console channel but `error` is moved
 * to stderr, where Claude Desktop files it in its log and the operator can
 * still read it.
 *
 * This runs before core is loaded at all, which is why core and the tools are
 * imported with `await import` further down rather than at the top of the
 * file (review, 2026-12-02): a static import is evaluated before any
 * statement here, so a single `console.log` added at the top level of any
 * module core pulls in would corrupt the protocol before this could stop it.
 */
function keepStdoutForTheProtocol(): void {
  const toStderr = (...parts: unknown[]): void => {
    process.stderr.write(`${parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ")}\n`);
  };
  console.log = toStderr;
  console.info = toStderr;
  console.warn = toStderr;
  console.debug = toStderr;
}

function loadRepoEnv(): void {
  const here = path.dirname(fileURLToPath(import.meta.url));
  try {
    process.loadEnvFile(path.resolve(here, "../../../.env"));
  } catch {
    /* no root .env: config falls back to its own defaults */
  }
}

async function main(): Promise<void> {
  keepStdoutForTheProtocol();
  loadRepoEnv();

  const { connectorForAccount, loadConfig, openDb, storeSentReply } = await import("@messaging-agent/core");
  const { TOOLS, callTool } = await import("./tools");

  const cfg = loadConfig();
  // better-sqlite3 will not make the folder its file goes in, and says only
  // "Cannot open database because the directory does not exist" when it is
  // missing. On the operator's Mac the server made it long ago; on a fresh
  // one, or a throwaway MESSAGING_AGENT_DATA_DIR, this is the difference
  // between a server that starts and an error Claude Desktop cannot explain.
  mkdirSync(cfg.dataDir, { recursive: true });
  const db = openDb(cfg.dbPath);
  const deps = {
    cfg,
    db,
    // Built per send, not once: a disconnected account throws then, with the
    // reason, which is what the operator needs to read.
    senderFor: (account: Parameters<typeof connectorForAccount>[2]) => connectorForAccount(cfg, db, account).sender,
    staging: new Staging(),
    now: () => Date.now(),
    echo: storeSentReply,
  };

  const handlers: Handlers = {
    info: { name: "celeste", version: VERSION },
    listTools: () => TOOLS,
    callTool: (name, args) => callTool(deps, name, args),
  };

  let buffer = "";
  process.stdin.setEncoding("utf8");

  // Lines are answered one at a time and in order. Claude Desktop does not
  // need two tools running at once here, and a send that overlaps a send is
  // the one thing this server must never do.
  let queue: Promise<void> = Promise.resolve();

  const answer = async (line: string): Promise<void> => {
    try {
      const response = await handle(line, handlers);
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
    } catch (err) {
      // Whatever went wrong, this one message is where it stops. Chaining the
      // next `.then` onto a rejected promise would skip every later message
      // and leave Claude Desktop waiting on a process that is still running
      // and will never answer again (review, 2026-12-02).
      process.stderr.write(`celeste-mcp: could not answer a message: ${forLog(err)}\n`);
      try {
        const id: unknown = (JSON.parse(line) as { id?: unknown }).id;
        if (typeof id === "string" || typeof id === "number") {
          process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: "internal error" } })}\n`);
        }
      } catch {
        /* the line was not parseable either; stderr already has the reason */
      }
    }
  };

  const enqueue = (line: string): void => {
    queue = queue.then(() => answer(line));
  };

  process.stdin.on("data", (chunk: string) => {
    const { lines, rest } = splitLines(buffer + chunk);
    if (rest.length > MAX_LINE_BYTES) {
      // One line that never ends would otherwise grow until the process dies
      // with no explanation at all.
      process.stderr.write(`celeste-mcp: dropping an unterminated line over ${MAX_LINE_BYTES} bytes\n`);
      buffer = "";
    } else {
      buffer = rest;
    }
    for (const line of lines) enqueue(line);
  });

  process.stdin.on("end", () => {
    // A last message with no trailing newline is still a message.
    const tail = buffer.trim();
    buffer = "";
    if (tail) enqueue(tail);
    void queue.then(() => process.exit(0));
  });

  // A thrown promise anywhere must not take the server down mid-conversation:
  // Claude Desktop would show a dead connector and no reason for it.
  process.on("unhandledRejection", (err) => {
    process.stderr.write(`celeste-mcp: unhandled rejection: ${forLog(err)}\n`);
  });
}

void main().catch((err: unknown) => {
  process.stderr.write(`celeste-mcp failed to start: ${forLog(err)}\n`);
  process.exit(1);
});
