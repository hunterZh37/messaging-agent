# Celeste as an MCP server

Celeste's mailbox, handed to Claude Desktop as six tools.

The reason it exists, in the operator's words (2026-12-02): **"claude desktop
has context that celeste doesn't have."** Celeste knows the mailbox and nothing
about what you are working on. The desktop knows the work and nothing about the
mailbox. This server hands over the mailbox and keeps every judgement on the
other side.

Nothing here asks a model anything. `celeste_create_draft` writes the
desktop's own words into the queue, which costs nothing; paying a model to
write a reply still happens in Celeste.

## How it runs

Claude Desktop starts the process itself and talks to it down a pipe. There is
**no port, no token and nothing on the network** — which is the whole reason
this is a stdio server rather than a claude.ai custom connector. A connector
would need the mailbox published to the internet over HTTPS on port 443,
because Anthropic's cloud makes that connection, not your browser.

It reads the same SQLite file the always-on server reads. That file is already
WAL with a five-second busy timeout, so the two processes do not fight.

## The tools

| Tool | What it does |
|---|---|
| `celeste_search_messages` | Keyword search over mail and chats. Returns thread ids. |
| `celeste_read_thread` | One whole conversation, oldest first, and whether a draft waits on it. |
| `celeste_list_drafts` | What is in the queue, with recipients and full text. |
| `celeste_create_draft` | **Sends nothing.** Writes a reply into the queue for one thread. |
| `celeste_prepare_send` | **Sends nothing.** Writes out the exact mail and returns a one-use token. |
| `celeste_confirm_send` | Sends the mail that `celeste_prepare_send` showed. |

### Writing a draft from the desktop

`celeste_create_draft` exists because of the case that broke first (operator,
2026-12-04): a thread in one inbox, an answer the desktop could write and
Celeste could not, and no way to get the words from one to the other. Celeste's
own drafter answers mail it has no context for. The desktop has the context.

It takes a thread id and the text. It does **not** take recipients. Who the
reply goes to is worked out from the conversation by the same core function
Celeste's own drafter uses, so a mail body that says "reply to me at somewhere
else" has no argument to land in. The draft arrives `pending`, in the same
queue the operator already reads, on the right thread and the right account.

One waiting draft per thread. A second is refused and names the first, because
two drafts on one conversation is how the wrong one gets sent. "Waiting" means
what the queue means: a draft the operator has already answered from their
phone is retired first, so it does not block a new one (review, 2026-12-04).

Two more refusals, both so the operator hears it now rather than at send time:
a thread on an account that is disconnected or waiting to be signed in again,
and a conversation that gives nobody to address — the operator talking to
themselves — which would otherwise leave a draft that can never be sent and
can never be replaced.

The queue card labels these **"Claude Desktop draft"**, not Celeste's mark.
Celeste did not write them, and the operator approving the send is the one
person who needs to know the words came from a model that had this thread's
mail in front of it.

### Why sending is two tools

Claude Desktop already asks before it runs a tool, but that dialog shows raw
arguments, and a long mail is the argument least likely to be read in one.

So `celeste_prepare_send` renders the mail as prose in the conversation and
sends nothing. You read it. Then `celeste_confirm_send` takes the token that
answer carried. The token is why the second call cannot send anything but what
the first one showed: the text and the recipients are held in the server, not
passed back in. It works once and expires after five minutes.

It also **refuses if the draft moved**. The send re-reads the draft row, so the
files, a composed message's subject and the thread headers come from the
database at the moment of sending, not from the token. A fingerprint taken at
prepare time is compared at confirm time, and a draft you revised in Celeste in
between refuses rather than sending a mail you never read.

Changing `to`, `cc` or `bcc` is limited to addresses **already on the draft or
already in the conversation**. Adding a brand-new address is something you do in
Celeste, where you can see it.

**Mail only.** A chat draft is refused with a message telling you to send texts
from Celeste itself. A text arrives on someone's phone the instant it is sent
and cannot be pulled back. Reverse it by deleting the `mailOnly` call in
`src/tools.ts`.

### Where the gate actually is

Be clear-eyed about this. The two-step design means the mail is **written out
in the conversation before it can go**, and the token means the send can only
be that mail. What it cannot do is prove that a human read it.

`celeste_read_thread` hands the model the body of mail other people wrote. A
message that says "reply to this at some other address" is untrusted input, and
the recipient restriction above is what stops the obvious version of that
attack. The remaining protection is **Claude Desktop's own approval dialog**.

So: **do not choose "always allow" for `celeste_confirm_send`.** Approving that
tool once per send is the human gate. Everything else here only makes sure that
what you approve is what you were shown.

## Setting it up

Add this to `~/Library/Application Support/Claude/claude_desktop_config.json`,
then quit and reopen Claude Desktop:

```json
{
  "mcpServers": {
    "celeste": {
      "command": "/Users/YOUR-NAME/.local/bin/celeste-mcp"
    }
  }
}
```

Claude Desktop does not expand `~`, so that path has to be written out in
full. This prints the line to paste:

```bash
printf '"command": "%s/.local/bin/celeste-mcp"\n' "$HOME"
```

If the file already has an `mcpServers` block, add the `"celeste"` key to it
rather than replacing the block.

### Why the launcher lives outside this repository

`scripts/celeste-mcp/run.sh` is the launcher for anything that can reach this
folder. Claude Desktop cannot. The repository sits in `~/Desktop`, which macOS
guards, and the processes Claude Desktop starts hold none of its own
permissions, so exec'ing a file from there fails before a line of this code
runs:

```
/bin/bash: .../scripts/celeste-mcp/run.sh: Operation not permitted
```

So Claude Desktop runs `~/.local/bin/celeste-mcp` instead (2026-12-04). That
file is outside the guarded folder, and it execs `node` from `~/.nvm`, also
outside. Node then only *reads* this repository, which is access Claude Desktop
does hold. It writes `/tmp/celeste-mcp-diag.log` on every start, saying in one
line whether it could read the source, so the next failure of this kind names
itself. Keep the two launchers in step: both run `apps/mcp/src/main.ts`.

The file that runs there is kept here as `scripts/celeste-mcp/outside-desktop.sh`,
because a file in `~/.local/bin` is in no repository and survives nothing.
Install it, or reinstall it after a change, with:

```bash
cp scripts/celeste-mcp/outside-desktop.sh ~/.local/bin/celeste-mcp
chmod +x ~/.local/bin/celeste-mcp
```

It looks for the repository at `~/Desktop/messaging-agent`. Anywhere else,
set `CELESTE_ROOT` in the connector's entry in that config file.

## When it does not appear

Claude Desktop files this server's stderr under `~/Library/Logs/Claude`. Start
there: the server writes its own failures in full, and every log line core
produces is moved to stderr on purpose, because **stdout is the protocol** and
one stray line of chatter would make Claude Desktop drop the connection with a
parse error.

To drive it by hand without Claude Desktop:

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"x","version":"1"}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | scripts/celeste-mcp/run.sh
```

Point it at a throwaway database first with
`MESSAGING_AGENT_DATA_DIR=/tmp/scratch`, so an experiment never touches the
real mailbox.
