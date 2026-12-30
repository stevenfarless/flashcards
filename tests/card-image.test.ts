/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { CardView, isLargeCardImage, shouldPlateCardImage } from '../src/ui/CardView';

// #263: the answer side showed a large image as a harsh white
// rectangle at the top of a mostly empty dark card. Large images the
// template has not styled get a plate (rounded corners, soft shadow,
// a slight dim and off-white backing in dark mode), and short card
// content is centred in the study card instead of leaving all the
// slack below it.
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const tick = () => new Promise<void>((r) => setTimeout(r, 50));

function stubSize(el: HTMLElement, width: number, height: number) {
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => width });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => height });
}

function cardWith(html: string): { card: HTMLElement; img: HTMLImageElement } {
  const card = document.createElement('div');
  card.className = 'card nightMode';
  card.innerHTML = html;
  document.body.appendChild(card);
  return { card, img: card.querySelector('img')! };
}

describe('card image plate (#263)', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('plates wide and tall images, not small inline ones', () => {
    expect(isLargeCardImage(320, 240)).toBe(true);
    expect(isLargeCardImage(120, 48)).toBe(true);
    expect(isLargeCardImage(80, 200)).toBe(true);
    expect(isLargeCardImage(24, 24)).toBe(false);
    expect(isLargeCardImage(119, 47)).toBe(false);
    expect(isLargeCardImage(0, 0)).toBe(false);
  });

  it('plates a large unstyled image', () => {
    const { card, img } = cardWith('<div>Answer</div><img src="diagram.png">');
    stubSize(img, 320, 240);
    expect(shouldPlateCardImage(img, card)).toBe(true);
  });

  it('leaves a small inline image alone', () => {
    const { card, img } = cardWith('word <img src="glyph.png"> word');
    stubSize(img, 24, 24);
    expect(shouldPlateCardImage(img, card)).toBe(false);
  });

  it('leaves template-styled images exactly as made', () => {
    for (const style of [
      'filter: invert(1)',
      'border-radius: 50%',
      'box-shadow: 0 0 4px #000',
      'background: #123456',
    ]) {
      const { card, img } = cardWith(`<img src="diagram.png" style="${style}">`);
      stubSize(img, 320, 240);
      expect(shouldPlateCardImage(img, card), style).toBe(false);
      card.remove();
    }
  });

  it('leaves an image on a template panel alone', () => {
    const { card, img } = cardWith(
      '<div style="background: #ffffff; padding: 12px"><img src="diagram.png"></div>',
    );
    stubSize(img, 320, 240);
    expect(shouldPlateCardImage(img, card)).toBe(false);
  });

  it('never plates the occlusion image (#214)', () => {
    const { card, img } = cardWith(
      '<div id="image-occlusion-container"><img src="heart.png"></div>',
    );
    stubSize(img, 320, 240);
    expect(shouldPlateCardImage(img, card)).toBe(false);
  });

  it('CardView adds the plate class once a large image loads', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    render(
      h(CardView, { html: '<div>Answer</div><img src="data:image/png;base64,iVBORw0KGgo=">', css: '' }),
      root,
    );
    await tick();
    const host = root.querySelector('.card-host')!;
    const img = host.shadowRoot!.querySelector('img')!;
    stubSize(img, 320, 240);
    img.dispatchEvent(new Event('load'));
    expect(img.classList.contains('app-card-image')).toBe(true);
    render(null, root);
  });

  it('CardView does not plate a template-styled image', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    render(
      h(CardView, {
        html: '<img src="data:image/png;base64,iVBORw0KGgo=" style="border-radius: 50%">',
        css: '',
      }),
      root,
    );
    await tick();
    const host = root.querySelector('.card-host')!;
    const img = host.shadowRoot!.querySelector('img')!;
    stubSize(img, 320, 240);
    img.dispatchEvent(new Event('load'));
    expect(img.classList.contains('app-card-image')).toBe(false);
    render(null, root);
  });

  it('centres short card content and styles the plate in dark mode', () => {
    const cardView = read('src/ui/CardView.tsx');
    // Block align-content: normal flow preserved, safe fallback to
    // the top on overflow, note-type CSS later can override.
    expect(cardView).toContain('align-content: safe center;');
    expect(cardView).toContain(':where(.card) img.app-card-image { border-radius: 12px;');
    expect(cardView).toContain(':where(.card.nightMode) img.app-card-image { background: #f2f2f4; filter: brightness(.92)');
    // The occlusion image keeps its exact box for the mask canvas.
    expect(cardView).toContain(
      '.card #image-occlusion-container img { max-width: none; max-height: none; border-radius: 0; box-shadow: none; filter: none; background: transparent; }',
    );
  });

  it('the study card uses the taller height caps', () => {
    const css = read('src/styles.css');
    expect(css).toContain('max-width: 560px; height: min(560px, 100%); min-height: 330px;');
    expect(css).toContain('.study-card { max-width: 640px; height: min(600px, 100%); }');
  });
});

describe('card image plate cleanup (#263)', () => {
  let root: HTMLElement;
  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
  });
  afterEach(() => {
    render(null, root);
    root.remove();
  });

  it('renders without a plate before the image size is known', async () => {
    // Inline image: a local file name not stored on this device now
    // renders the missing-media placeholder instead (#327).
    render(h(CardView, { html: '<img src="data:image/png;base64,iVBORw0KGgo=">', css: '' }), root);
    await tick();
    const img = root.querySelector('.card-host')!.shadowRoot!.querySelector('img')!;
    expect(img.classList.contains('app-card-image')).toBe(false);
  });
});
