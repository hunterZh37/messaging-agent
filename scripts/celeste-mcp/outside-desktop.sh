#!/bin/bash
# The launcher Claude Desktop runs. Install it with:
#   cp scripts/celeste-mcp/outside-desktop.sh ~/.local/bin/celeste-mcp
#
# It has to live outside ~/Desktop. Claude Desktop holds a Desktop-folder
# grant, but the processes it starts hold none of it, so exec'ing a file from
# the repository fails before any of this code runs:
#   /bin/bash: .../scripts/celeste-mcp/run.sh: Operation not permitted
# Execing node from ~/.nvm instead works, because node only *reads* the
# repository, and reading is the access Claude Desktop does hold.
#
# Every start writes one block to /tmp/celeste-mcp-diag.log, so the next
# failure of this kind says which step failed instead of "couldn't start".
set -u

# This copy runs from ~/.local/bin, so it cannot find the repository by its own
# location the way run.sh does. CELESTE_ROOT names it; the default is where it
# lives on the machine this was written for.
ROOT="${CELESTE_ROOT:-$HOME/Desktop/messaging-agent}"
APP="$ROOT/apps/mcp"
TSX="$APP/node_modules/tsx/dist/cli.mjs"
DIAG="/tmp/celeste-mcp-diag.log"

# Newest nvm node, then anything on PATH. Pinning a version here means a
# routine `nvm install` breaks the connector silently.
NODE="$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -1)"
[ -x "${NODE:-}" ] || NODE="$(command -v node || true)"
[ -x "${NODE:-}" ] || NODE=/opt/homebrew/bin/node

{
  echo "--- $(date '+%F %T') pid $$ ---"
  echo "node: ${NODE:-(none found)}"
  [ -r "$TSX" ] && echo "read tsx cli: yes" || echo "read tsx cli: NO ($TSX)"
  [ -r "$APP/src/main.ts" ] && echo "read main.ts: yes" || echo "read main.ts: NO"
} >> "$DIAG" 2>&1

if [ ! -x "${NODE:-}" ]; then
  echo "celeste-mcp: no node found. Looked in ~/.nvm, on PATH, and /opt/homebrew/bin." >&2
  exit 1
fi
if [ ! -r "$TSX" ]; then
  echo "celeste-mcp: cannot read $TSX. Either run 'pnpm install' at $ROOT, or macOS is blocking this process from ~/Desktop." >&2
  exit 1
fi

cd "$APP" || exit 1
exec "$NODE" "$TSX" "$APP/src/main.ts"
