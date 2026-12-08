# Claude Desktop can change a draft, and throw one away

Design, 2026-12-08. Short form: this is a small change.

## Why

The operator asked Claude Desktop to add a link and a screenshot to a waiting
draft. It could not, so it wrote a second draft and asked the operator to go
into Celeste and delete the first one by hand. Asked to try again, it hit the
refusal in `apps/mcp/src/tools.ts:469`:

> A draft is already waiting on this thread: `<id>`. Send that one with
> celeste_prepare_send, or change it in Celeste first.

"Change it in Celeste first" is the dead end. **Nothing in Celeste changes a
stored draft.** `drafts.final_text` is written only when a draft is sent or
fails (`packages/core/src/queue/drafts.ts:215`, `:243`). The web's edit box
holds the operator's words in React state and hands them to `sendDraft` at
send time (`apps/web/app/queue/useDraftQueue.ts:59`). Close the tab and the
edit is gone. There is no `reviseDraft` to expose.

So the desktop's only move is a duplicate, and a duplicate on one conversation
is how the wrong one gets sent — which is the reason the refusal exists.

## Goals

1. The desktop changes the text of a waiting draft, and the operator sees the
   change in the queue before they approve anything.
2. The desktop changes the recipients and the subject too. **The operator
   chose this** over text-only, having been told what it costs (below).
3. The desktop throws a draft away, so "delete these three by hand" stops
   being an instruction to the operator.
4. A revision cannot slip past a send the operator already approved.

## Non-goals

- Editing a draft that is not `pending`. Sent is sent.
- Editing attachments. `celeste_attach_file` already adds them; removing one
  is a separate job.
- Changing how the web edit box works. It stays as it is; this adds a stored
  revision beside it, and the card reads the stored text.
- Chat drafts. Mail only, as every other write tool in this server is.

## Anti-goals

What would make this a failure even if it worked:

- **A recipient the operator did not choose, on a mail they approved by
  glancing.** This is the whole risk of the feature. See Constraints.
- A revision that is invisible until send time.
- An edit tool that becomes the way drafts are written, so the queue fills
  with revisions of revisions and the operator loses the thread of what
  changed.

## Constraints

**The injection path this opens, stated plainly.** `celeste_create_draft`
deliberately takes **no** recipients: it works them out from the conversation,
so a mail body that says "reply to me at another address" has no argument to
land in. `celeste_read_thread` feeds that body to a model. An edit tool that
takes `to` hands the argument back.

Three things stand in the way, and they are what this design leans on:

1. `celeste_prepare_send` names every address **the operator has never written
   to** (`neverWrittenTo`), in the text the operator reads before approving.
   With this feature that warning stops being a formality.
2. `celeste_confirm_send` compares a fingerprint taken at prepare time
   (`apps/mcp/src/tools.ts:709`). It covers `updatedAt`, so any revision after
   a preview refuses the send rather than sending words the operator never
   read. **A revision must bump `updatedAt`**; the fingerprint is otherwise
   blind to the text.
3. Claude Desktop's own approval dialog, per call. The server's README already
   says not to choose "always allow" for `celeste_confirm_send`.

**What the operator sees.** The queue card reads `draft.originalText`
(`apps/web/app/queue/DraftCard.tsx:56`) and diffs against it. A revision that
wrote `final_text` would be invisible there. So a revision overwrites
`original_text`.

**No real sends while building.** The operator's standing rule. Tests go
through the spy sender that reaches nobody, as every send test in
`apps/mcp/test/` already does.

## Approaches

**A. A `revise` tool in the MCP server that writes the row itself.**
Smallest diff, and wrong. Every other write in this server goes through a core
function so the web and the desktop cannot drift. The MCP server would own
rules — what may be edited, what gets recorded — that the web would not know
about.

**B. A core `reviseDraft`, and one MCP tool that calls it.** ← chosen.
The rule lives in core where `sendDraft` and `skipDraft` already live. The web
can adopt it later to make its own edit box persist, which is a real bug this
leaves open. One new tool, `celeste_revise_draft`.

**C. B, plus the web's edit box rewritten onto it now.**
The right end state, and more than was asked for. The web's edit box is not
broken in a way the operator has complained about: they edit and send in one
sitting. Left for later, named here so it is not forgotten.

## The design

### Core: `reviseDraft`

`packages/core/src/queue/drafts.ts`, beside `skipDraft`.

```ts
reviseDraft(db, {
  draftId: string,
  text?: string,
  to?: string[], cc?: string[], bcc?: string[],
  subject?: string,          // composed drafts only; a reply's subject is the thread's
  model?: string,            // who revised it, for the card's label
}, clock): DraftView
```

- Refuses a draft that is not `pending`, naming the status.
- Refuses an empty `text`, the same way `sendDraft` does: "an empty message is
  not sent".
- Refuses `subject` on a reply, and refuses a line break in a subject — the
  preview prints the subject above the body, so a break there writes forged
  lines into the block the operator is told to read word for word
  (`apps/mcp/src/tools.ts`, compose).
- Refuses an empty `to` after the change: a draft with nobody to address sits
  pending, refuses to send, and blocks the thread.
- Writes `original_text`, the recipient columns, `subject`, `model`, and
  **always `updated_at`**.
- Records an action so the change is on the record and can be read back:
  `kind: "revise"`, payload `{ before, after }` for each field that changed.
  `"revise"` is added to the `actions.kind` enum in
  `packages/core/src/db/schema.ts:429`. Drizzle's text enum is a type-level
  constraint, so this is expected to need no SQL migration — the builder
  checks with `pnpm db:generate` and commits the migration if one appears.

### MCP: `celeste_revise_draft`

Arguments: `draftId`, and any of `text`, `to`, `cc`, `bcc`, `subject`. At
least one, or it refuses.

- Mail only, as `celeste_create_draft` is.
- Refuses an account that is disconnected or waiting to be signed in.
- Caps: `MAX_DRAFT_CHARS` on the text, `MAX_RECIPIENTS` across To/Cc/Bcc
  deduplicated, `MAX_SUBJECT_CHARS` on the subject. The same caps the compose
  tool enforces, by the same constants.
- **Names every changed address the operator has never written to**, in its
  answer, the same wording `celeste_compose_draft` uses. A warning, not a
  refusal: writing to somebody for the first time is a thing people do, and
  the one who should notice is the operator.
- Its answer ends the way `celeste_create_draft`'s does: show this to the
  operator, and use `celeste_prepare_send` when they want it sent.

### MCP: `celeste_discard_draft`

Arguments: `draftId`. Calls core's existing `skipDraft`, which sets the status
to `skipped` and records a `skip` action. `restoreDraft` already undoes it, so
nothing is destroyed and the operator can bring it back from the queue.

Refuses a draft that is not pending. Its answer says the draft is out of the
queue and can be restored in Celeste, so the model does not report it as
deleted.

### The refusal that started this

`apps/mcp/src/tools.ts:469` changes to point at the new tool:

> A draft is already waiting on this thread: `<id>`. Change it with
> celeste_revise_draft, send it with celeste_prepare_send, or throw it away
> with celeste_discard_draft.

### Tests

In `apps/mcp/test/tools.test.ts` and `packages/core/test/queue/drafts.test.ts`:

- A revision shows in `getDraftView` and in `celeste_list_drafts`.
- A revision bumps `updatedAt`, and a `celeste_confirm_send` holding a token
  taken before it **refuses**. This is the one that matters most.
- A revision of a draft that is not pending refuses.
- An empty text, an empty To, a subject on a reply, a subject with a line
  break, 21 recipients: each refuses.
- An address never written to is named in the answer.
- A discarded draft leaves the queue, `restoreDraft` brings it back, and a new
  draft may then be written on that thread.
- The spy sender records no send in any of them.

## What is left to the builder

- Whether `reviseDraft` takes one `fields` object or named arguments.
- The exact wording of each refusal, in the voice the rest of the file uses.
- Whether the action payload stores the whole before-text or a diff. Whole
  text unless it is over `MAX_DRAFT_CHARS`, which it cannot be.

## Open, and the operator's to answer

Nothing is blocking. One thing to decide later, not now: whether the web's
edit box should write through `reviseDraft` so an edit survives closing the
tab (approach C).
