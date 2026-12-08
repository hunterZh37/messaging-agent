"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

function MoreIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="more-dots">
      <circle cx="5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="19" cy="12" r="1.6" />
    </svg>
  );
}

/**
 * The rest of the thread's actions, behind one button (operator, 2026-11-02:
 * "make the footer cleaner and visually better structured, remove the
 * unnecessary features"). Delete, Archive and Add to Alex were three of the
 * four quiet buttons on the bar, which wrapped to a second row on a phone and
 * put a destructive control under the thumb. They keep working exactly as they
 * did — this only decides where they are drawn — so nothing is lost and the
 * bar is one row again.
 *
 * Whatever is handed in is stacked full width in the panel, and stays mounted
 * while the menu is shut so that the keyboard shortcuts those controls own go
 * on working. The panel does not shut itself on a press inside it: Add to Alex opens a dialog of its own from
 * in here, and closing underneath it would take that dialog with it. Delete and
 * Archive navigate away, which ends the panel anyway; an outside press or
 * Escape ends it the rest of the time.
 */
export function ThreadMore({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    // Add to Alex paints its dialog at the end of the page rather than inside
    // this panel, so a press in it is not a press in `wrap`: without this, the
    // first tap on that dialog would shut the menu holding it (the same trap
    // the period picker fell into on 2026-09-15).
    const onDown = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (wrap.current?.contains(t) || t?.closest?.(".switcher-panel")) return;
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <div className="thread-more" ref={wrap}>
      <button
        type="button"
        className="btn quiet thread-more-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More actions"
        title="More actions"
        onClick={() => setOpen((v) => !v)}
      >
        <MoreIcon />
      </button>
      {/* Always mounted, hidden rather than absent (operator, 2026-12-08: the
          Delete key did nothing). Delete and Archive carry this thread's
          keyboard shortcuts in their own effects, and children that are not
          rendered attach no listeners: tidying these three controls into a
          menu on 2026-11-02 took ⌫ and + with them, in every folder, and
          nothing said so. `hidden` keeps them out of the tab order and off
          the screen while the menu is shut. */}
      <div className="switcher-panel thread-more-panel" role="menu" aria-label="More actions" hidden={!open}>
        {children}
      </div>
    </div>
  );
}
