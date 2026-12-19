/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { builtinNotetypes, NT_IMAGE_OCCLUSION } from '../src/core/notetypes';
import { renderCard } from '../src/core/template';
import { CardView, sanitize } from '../src/ui/CardView';
import { ImageOcclusionEditor } from '../src/ui/ImageOcclusionEditor';
import { col } from '../src/ui/state';

// #43 UI: mask drawing in CardView and the editor. Fixture field as
// Anki's editor writes it (see tests/image-occlusion.test.ts).
const OCCLUSION =
  '{{c1::image-occlusion:rect:left=.2325:top=.1104:width=.1371:height=.0412:oi=1}}<br>' +
  '{{c2::image-occlusion:rect:left=.5:top=.2:width=.1:height=.05:oi=1}}<br>';
const FIELDS = [OCCLUSION, '<img src="heart.png">', 'Label the heart', 'Extra', ''];
const ioNt = builtinNotetypes(0).find((nt) => nt.id === NT_IMAGE_OCCLUSION)!;

describe('image occlusion sanitizer', () => {
  it('the sanitizer keeps the container, canvas, masks, and toggle, and strips the script', () => {
    const card = renderCard(ioNt, FIELDS, 0, { tags: [], deck: '' });
    const clean = sanitize(card.answer);
    expect(clean).toContain('id="image-occlusion-container"');
    expect(clean).toContain('id="image-occlusion-canvas"');
    expect(clean).toContain('data-shape="rect"');
    expect(clean).toContain('id="toggle"');
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('anki.imageOcclusion');
  });
});

describe('image occlusion UI', () => {
  let root: HTMLElement;
  const tick = () => new Promise<void>((r) => setTimeout(r, 50));

  beforeEach(async () => {
    await col.wipe();
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    render(null, root);
    root.remove();
  });

  it('CardView wires Toggle Masks only when inactive masks are covered', async () => {
    URL.createObjectURL = () => 'blob:mock';
    URL.revokeObjectURL = () => {};
    await col.putMedia('heart.png', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
    const toggleDisplay = () =>
      root.querySelector('.card-host')?.shadowRoot?.querySelector<HTMLButtonElement>('button#toggle')?.style.display;
    const waitFor = async (want: (display: string | undefined) => boolean) => {
      for (let i = 0; i < 40 && !want(toggleDisplay()); i++) await tick();
      expect(want(toggleDisplay())).toBe(true);
    };
    const hideAll = renderCard(ioNt, FIELDS, 0, { tags: [], deck: '' });
    render(h(CardView, { html: hideAll.answer, css: ioNt.css }), root);
    await waitFor((display) => display !== undefined && display !== 'none');
    expect(root.querySelector('.card-host')!.shadowRoot!.querySelector('#image-occlusion-canvas')).not.toBeNull();

    const hideOne = renderCard(ioNt, [OCCLUSION.replaceAll(':oi=1', ''), ...FIELDS.slice(1)], 0, {
      tags: [],
      deck: '',
    });
    render(h(CardView, { html: hideOne.answer, css: ioNt.css }), root);
    await waitFor((display) => display === 'none');
  });

  it('the editor draws a mask by dragging and emits Anki format', async () => {
    URL.createObjectURL = () => 'blob:mock';
    URL.revokeObjectURL = () => {};
    await col.putMedia('heart.png', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
    let occlusion = '';
    let image = '<img src="heart.png">';
    render(
      h(ImageOcclusionEditor, {
        occlusion,
        image,
        onChange: (o: string, i: string) => {
          occlusion = o;
          image = i;
        },
      }),
      root,
    );
    await tick();
    const stage = root.querySelector<HTMLElement>('.io-stage')!;
    expect(stage).not.toBeNull();
    stage.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    stage.setPointerCapture = () => {};
    const pointer = (type: string, x: number, y: number) =>
      stage.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
    // jsdom has no PointerEvent constructor; the handlers only read
    // clientX/clientY/button/pointerId, which MouseEvent carries.
    pointer('pointerdown', 40, 30);
    pointer('pointermove', 140, 90);
    await tick();
    pointer('pointerup', 140, 90);
    await tick();
    expect(occlusion).toBe('{{c1::image-occlusion:rect:left=.1:top=.1:width=.25:height=.2:oi=1}}<br>');
    expect(image).toBe('<img src="heart.png">');
    expect(root.querySelector('.io-mask')).not.toBeNull();
    expect(root.textContent).toContain('Mask on card 1');
  });
});

describe('image occlusion missing image and polygon offset', () => {
  let root: HTMLElement;
  const tick = () => new Promise<void>((r) => setTimeout(r, 50));

  beforeEach(async () => {
    await col.wipe();
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    render(null, root);
    root.remove();
  });

  it('study view explains when the image is not on this device', async () => {
    const card = renderCard(ioNt, FIELDS, 0, { tags: [], deck: '' });
    render(h(CardView, { html: card.question, css: ioNt.css }), root);
    await tick();
    const shadow = root.querySelector('.card-host')!.shadowRoot!;
    expect(shadow.querySelector('.io-missing')?.textContent).toContain('not on this device');
  });

  it('editor draws a moved polygon at its offset position', async () => {
    URL.createObjectURL = () => 'blob:mock';
    URL.revokeObjectURL = () => {};
    await col.putMedia('heart.png', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
    // Polygon drawn at .1,.1 then moved in Anki: left/top changed,
    // points did not. The editor must show it at .3,.4, where the
    // card covers it.
    const occlusion = '{{c1::image-occlusion:polygon:left=.3:top=.4:points=.1,.1 .3,.1 .2,.25:oi=1}}<br>';
    render(
      h(ImageOcclusionEditor, { occlusion, image: '<img src="heart.png">', onChange: () => {} }),
      root,
    );
    await tick();
    const polygon = root.querySelector('polygon')!;
    expect(polygon.getAttribute('points')).toBe('30.0000,40.0000 50.0000,40.0000 40.0000,55.0000');
  });
});

describe('image occlusion editor preservation and keyboard access', () => {
  let root: HTMLElement;
  const tick = () => new Promise<void>((r) => setTimeout(r, 50));

  beforeEach(async () => {
    await col.wipe();
    root = document.createElement('div');
    document.body.appendChild(root);
    URL.createObjectURL = () => 'blob:mock';
    URL.revokeObjectURL = () => {};
    await col.putMedia('heart.png', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
  });

  afterEach(() => {
    render(null, root);
    root.remove();
  });

  it('preserves non-shape Occlusion content across a mask edit', async () => {
    let occlusion = '{{c1::image-occlusion:rect:left=.1:top=.1:width=.2:height=.2:oi=1}}<br>remember this<br>';
    render(
      h(ImageOcclusionEditor, {
        occlusion,
        image: '<img src="heart.png">',
        onChange: (o: string) => (occlusion = o),
      }),
      root,
    );
    await tick();
    const mask = root.querySelector<HTMLElement>('.io-mask')!;
    mask.focus();
    await tick();
    const deleteButton = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Delete mask')!;
    deleteButton.click();
    await tick();
    expect(occlusion).toBe('remember this<br>');
  });

  it('polygon masks are keyboard-focusable and selectable', async () => {
    const occlusion = '{{c1::image-occlusion:polygon:left=.1:top=.1:points=.1,.1 .3,.1 .2,.25:oi=1}}<br>';
    render(
      h(ImageOcclusionEditor, { occlusion, image: '<img src="heart.png">', onChange: () => {} }),
      root,
    );
    await tick();
    const polygon = root.querySelector('polygon')!;
    expect(polygon.getAttribute('role')).toBe('button');
    expect(polygon.getAttribute('tabindex')).toBe('0');
    expect(polygon.getAttribute('aria-label')).toBe('Mask, card 1');
    (polygon as unknown as HTMLElement).focus();
    await tick();
    expect(root.textContent).toContain('Mask on card 1');
  });
});
