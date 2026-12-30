/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { CardView, missingMediaPlaceholder } from '../src/ui/CardView';

// #327: media is local-only, so a deck synced from another device
// references image/audio files this device never imported. The card
// must say so plainly (and how to move the file) instead of showing a
// broken image or a dead audio control.
const tick = () => new Promise<void>((r) => setTimeout(r, 50));

async function renderCard(html: string): Promise<ShadowRoot> {
  const root = document.createElement('div');
  document.body.appendChild(root);
  render(h(CardView, { html, css: '' }), root);
  // Poll instead of a fixed delay: under full-suite parallel load the
  // effect flush can take longer than one tick.
  for (let i = 0; i < 60; i++) {
    const shadow = root.querySelector('.card-host')?.shadowRoot;
    if (shadow?.querySelector('.card')) {
      await tick();
      return shadow;
    }
    await tick();
  }
  throw new Error('card did not render');
}

describe('missing media placeholder (#327)', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('explains a missing image instead of leaving a broken img', async () => {
    const shadow = await renderCard('<div>Front</div><img src="diagram.png">');
    const note = shadow.querySelector('.missing-media');
    expect(note?.textContent).toContain('Image not on this device: diagram.png');
    expect(note?.textContent).toContain('Images and audio do not sync');
    expect(note?.textContent).toContain('export the deck');
    expect(shadow.querySelector('img')).toBeNull();
  });

  it('explains missing audio instead of leaving a dead control', async () => {
    const shadow = await renderCard('<div>Front</div>[sound:pronunciation.mp3]');
    const note = shadow.querySelector('.missing-media');
    expect(note?.textContent).toContain('Audio not on this device: pronunciation.mp3');
    expect(shadow.querySelector('audio')).toBeNull();
  });

  it('leaves remote media alone', async () => {
    const shadow = await renderCard('<img src="https://example.com/diagram.png">');
    expect(shadow.querySelector('.missing-media')).toBeNull();
    expect(shadow.querySelector('img')).not.toBeNull();
  });

  it('never parses the file name as markup', () => {
    const note = missingMediaPlaceholder('Image', '<b>bold</b>.png');
    expect(note.querySelector('b')).toBeNull();
    expect(note.textContent).toContain('<b>bold</b>.png');
  });
});
