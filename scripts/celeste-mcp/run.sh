#!/bin/bash
# Celeste's MCP server, as Claude Desktop starts it (2026-12-02).
#
# Claude Desktop spawns this with a bare PATH, the same way launchd starts the
# always-on server, so node is reached through an absolute PATH rather than
# looked up. Everything this process says that is not protocol goes to stderr,
# where Claude Desktop files it under ~/Library/Logs/Claude; stdout is the
# pipe the protocol runs on and must stay clean.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# The newest node nvm has installed, rather than one version pinned here that
# the next nvm upgrade would strip out from under the connector. CELESTE_PATH
# overrides the lot when a particular node is wanted.
NVM_BIN="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -1)"
export PATH="${CELESTE_PATH:-${NVM_BIN:+$NVM_BIN:}/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin}"
cd "$ROOT/apps/mcp"

if [ ! -x ./node_modules/.bin/tsx ]; then
  echo "celeste-mcp: $ROOT/apps/mcp/node_modules/.bin/tsx is missing. Run 'pnpm install' at $ROOT." >&2
  exit 1
fi

exec ./node_modules/.bin/tsx src/main.ts
