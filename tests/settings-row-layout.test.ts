import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Settings rows clipping at mobile width (#267). jsdom has no layout
// engine, so these pin the CSS invariants the fix relies on, the same
// source-pin pattern as redesign-pr4.test.ts. The measured behaviour
// (390px/512px/desktop, dark/light, guest and signed-in rows) was
// verified in headless Chromium against the production build.
const css = readFileSync(join(process.cwd(), 'src/styles.css'), 'utf8');

describe('Settings row layout (#267)', () => {
  it('the number input keeps its 90px width against the global form rule', () => {
    // input[type='number'] { width: 100% } outranks a lone .set-number
    // class; the element-qualified selector ties it and wins by order.
    // Without this the input took the whole row and crushed the label
    // column to 0px ("Next day starts at (hour)" one word per line).
    expect(css).toContain('input.set-number {');
    expect(css).toContain('width: 90px; flex: none;');
    expect(css).not.toMatch(/^\.set-number \{/m);
    expect(css).toContain('select.set-select {');
  });

  it('long unbreakable values wrap instead of clipping at the group edge', () => {
    // A long signed-in email in the account title / sync description
    // overflowed the text column and was cut by .group's
    // overflow: hidden, reading as truncated text.
    expect(css).toMatch(/\.set-text \.t \{[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\.set-text \.d \{[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\.set-value \{[^}]*max-width: 45%; overflow-wrap: anywhere;/);
  });

  it('rows wrap the control below the text instead of crushing it', () => {
    expect(css).toMatch(/\.set-row \{\n {2}display: flex; flex-wrap: wrap;/);
    // The text column's minimum basis is what forces the wrap on very
    // narrow screens; flex: 1 (basis 0) let it shrink to nothing.
    expect(css).toContain('.set-text { flex: 1 1 40px; min-width: 0; }');
    expect(css).toContain('.set-row:has(.set-text .d) .set-text { flex-basis: 110px; }');
  });

  it('sole-target controls are at least 44px tall', () => {
    // Segmented/stepper/select/number rows are static: the control is
    // the only tap target. Switch rows toggle from anywhere in the
    // row, so the switch visual stays compact.
    expect(css).toMatch(/\.segmented button \{\n {2}flex: 1; min-height: 44px;/);
    expect(css).toContain('width: 44px; height: 44px;');
    expect(css).toMatch(/select\.set-select \{[^}]*min-height: 44px;/);
    expect(css).toMatch(/input\.set-number \{[^}]*min-height: 44px;/);
  });
});
