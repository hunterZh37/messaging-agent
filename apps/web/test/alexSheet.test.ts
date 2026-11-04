import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { visibleInset } from "../lib/anchored";

/**
 * Add to Alex on a phone (operator, 2026-11-03: a screenshot of the panel
 * half under the status bar and clipped at the right edge). The panel is an
 * anchored dropdown, and on 2026-11-02 its button moved into the More menu —
 * two thirds of the way up the screen, with a 300px-wide, ~350px-tall box
 * opening upward from it. Nothing clamped it to the top of the window and
 * nothing scrolled once it ran past. Under 600px it is now the bottom sheet
 * the app's other dialogs already become.
 */
const css = readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");

/** The stylesheet with every `@media` block taken out, braces balanced. */
function withoutMediaBlocks(sheet: string): string {
  let out = "";
  for (let i = 0; i < sheet.length; ) {
    if (!sheet.startsWith("@media", i)) {
      out += sheet[i++];
      continue;
    }
    const open = sheet.indexOf("{", i);
    if (open < 0) break;
    let depth = 1;
    let j = open + 1;
    for (; j < sheet.length && depth > 0; j++) {
      if (sheet[j] === "{") depth++;
      else if (sheet[j] === "}") depth--;
    }
    i = j;
  }
  return out;
}

/** The body of the one `@media (max-width: 599px)` block that holds the sheet. */
function phoneBlock(): string {
  const blocks = css.split("@media (max-width: 599px) {").slice(1);
  const held = blocks.find((b) => b.includes(".alex-sheet"));
  if (!held) throw new Error("no phone block defines .alex-sheet");
  return held;
}

/** A selector as a literal: `>`, `*`, `[` and `.` all mean something to a regex. */
function literal(selector: string): string {
  return selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ruleIn(block: string, selector: string): string {
  const rule = new RegExp(`\\n\\s*${literal(selector)}\\s*\\{([\\s\\S]*?)\\}`).exec(block);
  if (!rule) throw new Error(`no rule for ${selector}`);
  return rule[1]!;
}

function zIndexOf(selector: string): number {
  const rule = new RegExp(`^${literal(selector)}\\s*\\{([\\s\\S]*?)\\}`, "m").exec(css);
  if (!rule) throw new Error(`no rule for ${selector}`);
  const z = /z-index:\s*(\d+)/.exec(rule[1]!);
  if (!z) throw new Error(`no z-index on ${selector}`);
  return Number(z[1]);
}

describe("the sheet a phone gets instead of a dropdown", () => {
  it("is shaped by the phone breakpoint and nothing else", () => {
    // Every .alex-sheet rule has to sit inside a media query: on a desktop
    // the panel is still placed in the viewport by useAnchoredPanel, and a
    // rule that escaped the breakpoint would fight those inline styles.
    expect(withoutMediaBlocks(css).includes(".alex-sheet")).toBe(false);
  });

  it("leaves a desktop wrapper that draws nothing", () => {
    // The same wrapper element is rendered at every width so that crossing
    // 600px does not remount the form; off a phone it must disappear.
    expect(withoutMediaBlocks(css)).toMatch(/\.alex-loose\s*\{[^}]*display:\s*contents/);
  });

  it("lets go of the dropdown's absolute placement", () => {
    // .switcher-panel is `position: absolute`, which inside the scrim's flex
    // box would take the sheet out of the layout and back off the screen.
    expect(ruleIn(phoneBlock(), ".alex-sheet")).toMatch(/position:\s*static/);
  });

  it("takes the whole width rather than the dropdown's 300px", () => {
    const rule = ruleIn(phoneBlock(), ".alex-sheet");
    expect(rule).toMatch(/width:\s*100%/);
    // .alex-panel caps itself at calc(100vw - 32px); the scrim does that now.
    expect(rule).toMatch(/max-width:\s*none/);
  });

  it("scrolls inside itself instead of running off the top", () => {
    const rule = ruleIn(phoneBlock(), ".alex-sheet");
    expect(rule).toMatch(/max-height:/);
    expect(rule).toMatch(/overflow-y:\s*auto/);
  });

  it("scrolls rather than squashing its own fields", () => {
    // .switcher-panel is a flex column: without this, a form taller than the
    // sheet's max-height compresses every row instead of overflowing.
    expect(ruleIn(phoneBlock(), ".alex-sheet > *")).toMatch(/flex:\s*0 0 auto/);
  });

  it("stays clear of the status bar and the home indicator", () => {
    expect(ruleIn(phoneBlock(), ".alex-scrim")).toMatch(/padding:\s*env\(safe-area-inset-top\)/);
    expect(ruleIn(phoneBlock(), ".alex-sheet")).toMatch(/env\(safe-area-inset-bottom\)/);
  });

  it("gives the keyboard the room the home indicator was keeping", () => {
    // With the keyboard up the indicator is covered, and the sheet needs
    // every pixel; the scrim says so with data-keyboard.
    expect(ruleIn(phoneBlock(), '.alex-scrim[data-keyboard="up"] .alex-sheet')).toMatch(/padding-bottom:\s*14px/);
  });

  it("sits on the bottom edge, where a thumb is", () => {
    expect(ruleIn(phoneBlock(), ".alex-scrim")).toMatch(/align-items:\s*flex-end/);
  });

  /** Phone audit rule: nothing pressable in the sheet is under 44px. */
  it("gives every control a thumb's worth of height", () => {
    const block = phoneBlock();
    for (const selector of [".alex-sheet .field", ".alex-sheet .alex-kinds .chip", ".alex-sheet .alex-check", ".alex-sheet .row .btn"]) {
      const height = /min-height:\s*(\d+)px/.exec(ruleIn(block, selector));
      expect(height, `${selector} sets no min-height`).not.toBe(null);
      expect(Number(height![1]), `${selector} is under 44px`).toBeGreaterThanOrEqual(44);
    }
  });

  it("is a scrim that covers the menu it was opened from", () => {
    // The sheet is a child of .dialog-scrim and the More menu it opens over
    // is a .switcher-panel; the scrim has to be at least as high, or the
    // menu paints through the dimming and still takes presses.
    expect(zIndexOf(".dialog-scrim")).toBeGreaterThanOrEqual(zIndexOf(".switcher-panel"));
  });
});

/**
 * iOS does not shrink the layout viewport when the keyboard comes up, so a
 * sheet pinned to the bottom of it goes behind the keyboard — and Safari
 * pans the window to reveal a focused field, so one pinned to the top goes
 * under the status bar. The visual viewport is the only thing that knows.
 */
describe("the part of the window that can be seen", () => {
  it("is the whole of it when no keyboard is up", () => {
    expect(visibleInset(852, 852, 0)).toEqual({ top: 0, bottom: 0 });
  });

  it("gives up the keyboard's height at the bottom", () => {
    expect(visibleInset(852, 516, 0)).toEqual({ top: 0, bottom: 336 });
  });

  it("gives up the top too when the browser has panned the window", () => {
    // 40px scrolled out of sight above, 296 left below: a scrim inset by
    // both is exactly what is on screen. Inset only at the bottom, the sheet
    // would start 40px above the first visible pixel.
    expect(visibleInset(852, 516, 40)).toEqual({ top: 40, bottom: 296 });
  });

  it("rounds to whole pixels rather than re-placing on a fraction", () => {
    expect(visibleInset(852, 515.6, 0.4)).toEqual({ top: 0, bottom: 336 });
  });

  it("never goes negative at either edge", () => {
    expect(visibleInset(852, 860, 0)).toEqual({ top: 0, bottom: 0 });
    expect(visibleInset(852, 852, -5)).toEqual({ top: 0, bottom: 5 });
  });
});
