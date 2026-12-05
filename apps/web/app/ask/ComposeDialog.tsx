"use client";

import { useEffect, useMemo, useState } from "react";
import type { DraftView } from "@messaging-agent/core";
import { composeViewAction } from "../actions";
import { Dialog } from "../Dialog";
import { DraftCard } from "../queue/DraftCard";
import { useDraftQueue } from "../queue/useDraftQueue";

/**
 * The mail Celeste just wrote, over the page, with her beside it (operator,
 * 2026-10-21: "Let it be a pop-up: two panels. On the left it should be this
 * [the card]. And on the right is Celeste, Q&A").
 *
 * Asking her to write to someone used to send the operator to the Drafts
 * folder, which is a different screen in a different place, and left the
 * conversation that produced the mail behind on the one they came from. The
 * two halves of the one job are side by side here instead: the card is the
 * card from the queue, and the panel on the right is the panel itself,
 * portalled in by `AskPanel` so it is the same conversation and not a copy.
 *
 * Nothing is sent by opening this. Send and Delete draft are the card's own,
 * and they go through the gate above the routes like every other send, so the
 * six seconds and the Undo survive the dialog closing on top of them.
 */
export function ComposeDialog({ draftId, onClose, dock }: { draftId: string; onClose: () => void; dock: (el: HTMLDivElement | null) => void }) {
  const [view, setView] = useState<DraftView | null>(null);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    let live = true;
    setView(null);
    setGone(false);
    void composeViewAction(draftId).then((v) => {
      if (!live) return;
      // A draft that is not there any more — sent from another tab, deleted —
      // has no card to show, so the dialog closes rather than sitting empty.
      if (!v) return onClose();
      setView(v);
    });
    return () => {
      live = false;
    };
    // `onClose` is stable enough: a changed identity must not refetch the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftId]);

  return (
    <Dialog
      title="New mail"
      labelledBy="compose-dialog-title"
      className="compose-dialog"
      onClose={onClose}
      // The body, not the × and not To: the address came from the question,
      // and the words are what the operator is here to read.
      focus=".draft-field"
    >
      <div className="compose-dialog-grid">
        <div className="compose-dialog-card">
          {view && !gone ? <Card view={view} onLeave={() => setGone(true)} onClose={onClose} /> : <div className="meta">{gone ? "" : "Writing…"}</div>}
        </div>
        {/* Where the panel puts itself while this is up. Empty in the DOM
            until it does; the portal fills it. */}
        <div className="compose-dialog-ask" ref={dock} />
      </div>
    </Dialog>
  );
}

/**
 * The card itself, with the one draft as its whole queue. Sending or deleting
 * it empties that queue, and an empty queue is nothing left to show: the
 * dialog closes, and whatever the gate has to say it says in its own toast
 * over the page, with the Undo still on it.
 */
function Card({ view, onLeave, onClose }: { view: DraftView; onLeave: () => void; onClose: () => void }) {
  // The queue is one draft, and it has to be the same array every render: the
  // hook re-seeds itself whenever this list changes identity, and a fresh
  // literal each time is an effect that dispatches for ever (caught in the
  // browser, 2026-10-21: "Maximum update depth exceeded").
  const items = useMemo(() => [view], [view]);
  const q = useDraftQueue(items, {
    onLeave: () => {
      onLeave();
      onClose();
    },
  });
  const current = q.items[0];
  if (!current) return null;
  return (
    <DraftCard
      view={current}
      mode={q.mode}
      setMode={q.setMode}
      error={q.errors[current.draft.id]}
      initialEdit={q.edits[current.draft.id]}
      onConfirm={(text, to, cc, bcc) => q.confirmSend(current.draft.id, text, to, cc, bcc)}
      onSkip={(edit) => q.skip(current.draft.id, edit)}
      remaining={1}
      // A composed mail answers nothing, so there is no thread to show above it.
      showThread={false}
    />
  );
}
