/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { CardView } from '../src/ui/CardView';
import { col } from '../src/ui/state';

// #281: a deck's bundled font is installed on the document (an
// @font-face rule inside the shadow root does not take effect), with
// its src rewritten to the stored media's blob URL.
describe('bundled deck fonts in CardView', () => {
  let root: HTMLElement;
  const tick = () => new Promise<void>((r) => setTimeout(r, 50));
  const installed = () =>
    [...document.head.querySelectorAll('style[data-deck-font]')].map((s) => s.textContent ?? '');

  beforeEach(async () => {
    await col.wipe();
    document.head.querySelectorAll('style[data-deck-font]').forEach((s) => s.remove());
    root = document.createElement('div');
    document.body.appendChild(root);
    URL.createObjectURL = () => 'blob:mock-font';
    URL.revokeObjectURL = () => {};
  });

  afterEach(() => {
    render(null, root);
    root.remove();
  });

  it('installs the @font-face rule once, rewritten to the blob URL', async () => {
    await col.putMedia('_Heebo-Bold.ttf', new Blob([new Uint8Array([1, 2, 3])], { type: 'font/ttf' }));
    const css = `@font-face { font-family: Heebo; font-weight: 700; src: url("_Heebo-Bold.ttf"); }
.card { font-family: Heebo; }`;
    render(h(CardView, { html: '<b>shalom</b>', css }), root);
    await tick();
    expect(installed()).toHaveLength(1);
    expect(installed()[0]).toContain('font-family: Heebo');
    expect(installed()[0]).toContain('font-weight: 700');
    expect(installed()[0]).toContain('url("blob:mock-font")');
    expect(installed()[0]).not.toContain('_Heebo-Bold.ttf');

    // The other face of the same card renders the same CSS: no duplicate.
    render(h(CardView, { html: '<b>answer</b>', css }), root);
    await tick();
    expect(installed()).toHaveLength(1);
  });

  it('does not install remote fonts or reserved family names', async () => {
    await col.putMedia('_roboto.ttf', new Blob([new Uint8Array([1])], { type: 'font/ttf' }));
    const css = `@font-face { font-family: Remote; src: url("https://example.com/r.ttf"); }
@font-face { font-family: Roboto; src: url("_roboto.ttf"); }
@font-face { font-family: Missing; src: url("_missing.ttf"); }`;
    render(h(CardView, { html: 'Q', css }), root);
    await tick();
    expect(installed()).toEqual([]);
  });
});
