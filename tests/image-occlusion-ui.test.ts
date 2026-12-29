/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { builtinNotetypes, NT_IMAGE_OCCLUSION } from '../src/core/notetypes';
import { renderCard } from '../src/core/template';
import { CardView, OCCLUSION_ANSWER_RESERVE, occlusionAboveHeight, occlusionMaxHeight, sanitize } from '../src/ui/CardView';
import { ImageOcclusionEditor } from '../src/ui/ImageOcclusionEditor';
import { NoteEditor } from '../src/ui/Editor';
import { DEFAULT_DECK_ID } from '../src/core/collection';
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

// #214: the image height cap must leave the mask toggle and a line of
// Back Extra inside the fixed-height study card. Geometry from
// src/styles.css: the desktop study card caps at 600px tall with 34px
// face padding top and bottom, so the scrolling host is 532px; on a
// phone the stage usually limits the card first (a 460px card gives a
// 392px host). Above the image sit the card's 22px top padding and a
// one-line Header (about 24px at the stock 20px font). Short content
// is centred in the card (#263), which only splits existing slack, so
// the reserve arithmetic is unchanged.
describe('image occlusion answer fold (#214)', () => {
  it('desktop: image plus header plus answer reserve exactly fills the host', () => {
    const cap = occlusionMaxHeight(959, 532, 46);
    expect(cap).toBe(388);
    expect(46 + cap + OCCLUSION_ANSWER_RESERVE).toBe(532);
    // The reserve covers the 44px mask-toggle button with its
    // margins (about 68px) and a line of Back Extra.
    expect(OCCLUSION_ANSWER_RESERVE).toBeGreaterThanOrEqual(68 + 24);
  });

  it('phone 390px: a typical 4:3 diagram is width-limited, not height-capped', () => {
    const cap = occlusionMaxHeight(844, 392, 46);
    expect(cap).toBe(248);
    // Available width at 390px is about 254px (390 - 40 study padding
    // - 60 face padding - 36 card padding); a 4:3 diagram is then
    // about 190px tall, under the cap, so it keeps full width and
    // the mask toggle still fits below it.
    expect(cap).toBeGreaterThan(190);
    expect(46 + 190 + OCCLUSION_ANSWER_RESERVE).toBeLessThanOrEqual(392);
  });

  it('without a constrained host only the viewport cap applies (editor preview)', () => {
    expect(occlusionMaxHeight(959, undefined, 46)).toBeCloseTo(959 * 0.95 - 40);
  });

  it('a very short host still leaves a recognisable image', () => {
    expect(occlusionMaxHeight(400, 200, 46)).toBe(80);
  });
});

// The built-in template puts the Header outside the stage section
// wrapping the container; the height cap's 'above' measurement must
// still count it (#214), or the image grows by the header's height
// and pushes the answer controls below the fold.
describe('occlusion above-height measurement (#214)', () => {
  const stubHeight = (el: Element, height: number) =>
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => height });

  it('counts the Header outside the stage section in the built-in markup', () => {
    const rendered = renderCard(ioNt, FIELDS, 0, { tags: [], deck: '' });
    const card = document.createElement('div');
    card.style.paddingTop = '22px';
    document.body.appendChild(card);
    card.innerHTML = sanitize(rendered.question);
    const container = card.querySelector<HTMLElement>('#image-occlusion-container')!;
    const header = card.querySelector<HTMLElement>('.io-header')!;
    expect(header.parentElement).toBe(card);
    expect(container.parentElement?.className).toBe('io-stage');
    stubHeight(header, 24);
    header.style.marginBottom = '10px';
    const error = card.querySelector<HTMLElement>('#io-error')!;
    stubHeight(error, 0);
    error.style.margin = '0';
    // Card top padding + header height + header bottom margin; the
    // hidden cloze div and empty error slot contribute nothing.
    expect(occlusionAboveHeight(card, container)).toBe(22 + 24 + 10);
    // And the cap that follows from it leaves the answer reserve.
    const cap = occlusionMaxHeight(959, 532, occlusionAboveHeight(card, container));
    expect(occlusionAboveHeight(card, container) + cap + OCCLUSION_ANSWER_RESERVE).toBeLessThanOrEqual(532);
  });

  it('counts a Header beside the container in imported markup', () => {
    const card = document.createElement('div');
    card.style.paddingTop = '22px';
    document.body.appendChild(card);
    card.innerHTML =
      '<div class="imported-header">Label</div>' +
      '<div id="image-occlusion-container"><img src="heart.png"><canvas id="image-occlusion-canvas"></canvas></div>';
    const container = card.querySelector<HTMLElement>('#image-occlusion-container')!;
    stubHeight(card.querySelector('.imported-header')!, 24);
    expect(occlusionAboveHeight(card, container)).toBe(22 + 24);
  });

  it('ignores SVG siblings, which have no offsetHeight', () => {
    const card = document.createElement('div');
    card.style.paddingTop = '22px';
    document.body.appendChild(card);
    card.innerHTML =
      '<svg width="10" height="10"></svg>' +
      '<div id="image-occlusion-container"><img src="heart.png"></div>';
    const container = card.querySelector<HTMLElement>('#image-occlusion-container')!;
    // Without the || 0 guard the SVG's undefined offsetHeight makes
    // the whole measurement NaN and the height cap collapses.
    expect(occlusionAboveHeight(card, container)).toBe(22);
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

  it('CardView wires the mask toggle only when inactive masks are covered', async () => {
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

describe('image occlusion editor shape tools (#212)', () => {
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

  /** Renders the editor on a 400x300 stage; returns the live field. */
  const setup = async (initial = '') => {
    let occlusion = initial;
    render(
      h(ImageOcclusionEditor, {
        occlusion,
        image: '<img src="heart.png">',
        onChange: (o: string) => (occlusion = o),
      }),
      root,
    );
    await tick();
    const stage = root.querySelector<HTMLElement>('.io-stage')!;
    stage.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    stage.setPointerCapture = () => {};
    const pointer = (type: string, x: number, y: number, target: HTMLElement = stage) =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
    const button = (label: string) =>
      [...root.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)!;
    return { stage, pointer, button, field: () => occlusion };
  };

  it('draws an ellipse by dragging and emits Anki format', async () => {
    const { pointer, button, field } = await setup();
    button('Ellipse').click();
    await tick();
    pointer('pointerdown', 40, 30);
    pointer('pointermove', 140, 90);
    await tick();
    expect(root.querySelector('.io-mask.draft.ellipse')).not.toBeNull();
    pointer('pointerup', 140, 90);
    await tick();
    expect(field()).toBe('{{c1::image-occlusion:ellipse:left=.1:top=.1:rx=.125:ry=.1:oi=1}}<br>');
    expect(root.querySelector('.io-mask.ellipse')).not.toBeNull();
  });

  it('draws a polygon point by point and finishes with the button', async () => {
    const { pointer, button, field } = await setup();
    button('Polygon').click();
    await tick();
    pointer('pointerdown', 40, 30);
    pointer('pointerdown', 120, 30);
    await tick();
    expect(button('Finish polygon').disabled).toBe(true);
    pointer('pointerdown', 80, 90);
    await tick();
    expect(root.textContent).toContain('Polygon: 3 points');
    button('Finish polygon').click();
    await tick();
    expect(field()).toBe('{{c1::image-occlusion:polygon:left=.1:top=.1:points=.1,.1 .3,.1 .2,.3:oi=1}}<br>');
  });

  it('closes a polygon by tapping the first point, including taps over a mask', async () => {
    const { pointer, button, field } = await setup(
      '{{c1::image-occlusion:rect:left=.5:top=.5:width=.2:height=.2:oi=1}}<br>',
    );
    button('Polygon').click();
    await tick();
    pointer('pointerdown', 40, 30);
    pointer('pointerdown', 120, 30);
    // The third point lands on the existing mask; it still counts.
    pointer('pointerdown', 80, 90, root.querySelector<HTMLElement>('.io-mask')!);
    await tick();
    pointer('pointerdown', 44, 34);
    await tick();
    expect(field()).toContain('{{c2::image-occlusion:polygon:left=.1:top=.1:points=.1,.1 .3,.1 .2,.3:oi=1}}');
  });

  it('cancels an unfinished polygon without emitting a mask', async () => {
    const { pointer, button, field } = await setup();
    button('Polygon').click();
    await tick();
    pointer('pointerdown', 40, 30);
    pointer('pointerdown', 120, 30);
    await tick();
    button('Cancel polygon').click();
    await tick();
    expect(field()).toBe('');
    expect(button('Finish polygon')).toBeUndefined();
  });

  it('places a text annotation that makes no card', async () => {
    const { pointer, button, field } = await setup();
    button('Text').click();
    await tick();
    pointer('pointerdown', 40, 30);
    await tick();
    const input = root.querySelector<HTMLInputElement>('input[aria-label="Annotation text"]')!;
    expect(input).not.toBeNull();
    input.value = 'Heart';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    button('Add text').click();
    await tick();
    expect(field()).toBe('{{c0::image-occlusion:text:left=.1:top=.1:text=Heart:fs=.04:oi=1}}<br>');
    expect(root.textContent).toContain('Annotation');
    // The selected annotation's text stays editable.
    const edit = root.querySelector<HTMLInputElement>('input[aria-label="Annotation text"]')!;
    edit.value = 'Aorta';
    edit.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    expect(field()).toContain('text=Aorta');
  });

  it('rotates a selected mask by button and keyboard, back to no angle at zero', async () => {
    const { stage, button, field } = await setup(
      '{{c1::image-occlusion:rect:left=.1:top=.1:width=.25:height=.2:oi=1}}<br>',
    );
    root.querySelector<HTMLElement>('.io-mask')!.focus();
    await tick();
    button('Rotate right 15 degrees').click();
    await tick();
    button('Rotate right 15 degrees').click();
    await tick();
    // 30 degrees is 833 ten-thousandths of a turn, as Anki stores it.
    expect(field()).toContain(':angle=833:');
    button('Rotate left 15 degrees').click();
    await tick();
    button('Rotate left 15 degrees').click();
    await tick();
    expect(field()).toBe('{{c1::image-occlusion:rect:left=.1:top=.1:width=.25:height=.2:oi=1}}<br>');
    stage.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    await tick();
    expect(field()).toContain(':angle=139:');
  });

  it('rotates by dragging the rotate handle around the mask corner', async () => {
    const { pointer, field } = await setup(
      '{{c1::image-occlusion:rect:left=.1:top=.1:width=.25:height=.2:oi=1}}<br>',
    );
    root.querySelector<HTMLElement>('.io-mask')!.focus();
    await tick();
    const handle = root.querySelector<HTMLElement>('.io-rotate-handle')!;
    expect(handle).not.toBeNull();
    // Grab directly above the corner (.1,.1) = (40,30)px, drag to
    // directly right of it: a quarter turn clockwise.
    pointer('pointerdown', 40, 0, handle);
    pointer('pointermove', 70, 30);
    await tick();
    pointer('pointerup', 70, 30);
    await tick();
    expect(field()).toContain(':angle=2500:');
  });

  it('offers no rotation for polygon masks', async () => {
    await setup('{{c1::image-occlusion:polygon:left=.1:top=.1:points=.1,.1 .3,.1 .2,.3:oi=1}}<br>');
    (root.querySelector('polygon') as unknown as HTMLElement).focus();
    await tick();
    expect(root.textContent).toContain('Mask on card 1');
    expect(root.textContent).not.toContain('Rotate');
    expect(root.querySelector('.io-rotate-handle')).toBeNull();
  });
  it('keeps the rotate handle clamped inside the stage at any edge', async () => {
    await setup('{{c1::image-occlusion:rect:left=.1:top=.01:width=.8:height=.9:angle=5000:oi=1}}<br>');
    root.querySelector<HTMLElement>('.io-mask')!.focus();
    await tick();
    const handle = root.querySelector<HTMLElement>('.io-rotate-handle')!;
    expect(handle).not.toBeNull();
    // A stage-level overlay, not a child of the rotated mask, with
    // its center clamped a handle-radius inside every edge.
    expect(handle.parentElement?.classList.contains('io-stage')).toBe(true);
    expect(handle.getAttribute('style')).toContain('clamp(24px');
    expect(handle.getAttribute('style')).toContain('100% - 24px');
  });

  it('offers no rotation for unknown imported shape types', async () => {
    await setup('{{c1::image-occlusion:star:left=.5:top=.5:points=.5,.5:oi=1}}<br>');
    root.querySelector<HTMLElement>('.io-mask')!.focus();
    await tick();
    expect(root.textContent).toContain('Mask on card 1');
    expect(root.textContent).not.toContain('Rotate');
    expect(root.querySelector('.io-rotate-handle')).toBeNull();
  });

  it('spaces out cloze delimiters in annotation text', async () => {
    const { pointer, button, field } = await setup();
    button('Text').click();
    await tick();
    pointer('pointerdown', 40, 30);
    await tick();
    const input = root.querySelector<HTMLInputElement>('input[aria-label="Annotation text"]')!;
    input.value = 'a}}}b {{{c1::x}}';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    button('Add text').click();
    await tick();
    expect(field()).toContain('text=a} } }b { { {c1\\:\\:x} }:fs=.04');
  });

  it('refuses a near-invisible polygon', async () => {
    const { pointer, button, field } = await setup();
    button('Polygon').click();
    await tick();
    pointer('pointerdown', 40, 30);
    pointer('pointerdown', 52, 30);
    pointer('pointerdown', 46, 32);
    await tick();
    expect(button('Finish polygon').disabled).toBe(true);
    expect(field()).toBe('');
  });

  it('refuses a zero-area collinear polygon', async () => {
    const { pointer, button, field } = await setup();
    button('Polygon').click();
    await tick();
    pointer('pointerdown', 40, 30);
    pointer('pointerdown', 120, 90);
    pointer('pointerdown', 200, 150);
    await tick();
    expect(button('Finish polygon').disabled).toBe(true);
    expect(field()).toBe('');
  });
  it('Add mask creates the selected tool shape, for keyboard users', async () => {
    const { button, field } = await setup();
    button('Polygon').click();
    await tick();
    button('Add mask').click();
    await tick();
    expect(field()).toBe('{{c1::image-occlusion:polygon:left=.4:top=.4:points=.4,.4 .6,.4 .5,.55:oi=1}}<br>');
    button('Text').click();
    await tick();
    button('Add annotation').click();
    await tick();
    expect(field()).toContain('{{c0::image-occlusion:text:left=.4:top=.4:text=Text:fs=.04:oi=1}}');
  });

  // #218: polygon masks show their card-number badge like rect and
  // ellipse masks do.
  it('shows a numbered badge on a polygon mask', async () => {
    await setup('{{c2::image-occlusion:polygon:left=.1:top=.1:points=.1,.1 .3,.1 .2,.3:oi=1}}<br>');
    const badge = root.querySelector('.io-polygon-badge')!;
    expect(badge).not.toBeNull();
    expect(badge.textContent).toBe('2');
    expect(badge.getAttribute('style')).toContain('calc(10% + 2px)');
  });

  // #218: a text annotation's rotate handle centres over the text
  // box, not on its left edge. jsdom measures no layout, so this
  // pins the estimated box: "Heart" at left=.1 is .03 + 5*.012 = .09
  // wide, centre .145.
  it('centres the rotate handle over a selected text annotation', async () => {
    await setup('{{c0::image-occlusion:text:left=.1:top=.4:text=Heart:fs=.04:oi=1}}<br>');
    root.querySelector<HTMLElement>('.io-mask.text')!.focus();
    await tick();
    const handle = root.querySelector<HTMLElement>('.io-rotate-handle')!;
    expect(handle).not.toBeNull();
    expect(handle.getAttribute('style')).toContain('clamp(24px, 14.5%');
  });

  // #218: dragging diagonally draws an axis-aligned bounding-box
  // ellipse; rotation is only set by the rotate handle/buttons/keys
  // (Anki stores it as the angle property), never by the draw drag.
  it('a diagonal drag draws an ellipse with no rotation', async () => {
    const { pointer, button, field } = await setup();
    button('Ellipse').click();
    await tick();
    pointer('pointerdown', 40, 30);
    pointer('pointermove', 200, 150);
    await tick();
    const draft = root.querySelector<HTMLElement>('.io-mask.draft.ellipse')!;
    expect(draft.getAttribute('style')).not.toContain('rotate');
    pointer('pointerup', 200, 150);
    await tick();
    expect(field()).toBe('{{c1::image-occlusion:ellipse:left=.1:top=.1:rx=.2:ry=.2:oi=1}}<br>');
    expect(field()).not.toContain('angle');
    expect(root.querySelector<HTMLElement>('.io-mask.ellipse')!.getAttribute('style')).not.toContain('rotate');
  });

  // #218: selecting a mask reports its card number for the preview;
  // selecting an annotation reports nothing.
  it('reports the selected mask card number', async () => {
    const reported: number[] = [];
    const occlusion =
      '{{c1::image-occlusion:rect:left=.1:top=.1:width=.2:height=.2:oi=1}}<br>' +
      '{{c2::image-occlusion:ellipse:left=.5:top=.5:rx=.1:ry=.1:oi=1}}<br>' +
      '{{c0::image-occlusion:text:left=.1:top=.8:text=Heart:fs=.04:oi=1}}<br>';
    render(
      h(ImageOcclusionEditor, {
        occlusion,
        image: '<img src="heart.png">',
        onChange: () => {},
        onSelectOrdinal: (ordinal: number) => reported.push(ordinal),
      }),
      root,
    );
    await tick();
    root.querySelector<HTMLElement>('.io-mask.ellipse')!.focus();
    await tick();
    expect(reported).toEqual([2]);
    root.querySelector<HTMLElement>('.io-mask.text')!.focus();
    await tick();
    expect(reported).toEqual([2]);
  });
});

// #218 at the note-editor level: live header card count, preview
// following mask selection, and the formatting toolbar below the
// mask editor instead of above the image.
describe('image occlusion note editor polish (#218)', () => {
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

  const button = (label: string) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)!;
  const cardsValue = () =>
    [...root.querySelectorAll('.row.static')].find((r) => r.textContent?.includes('Cards'))?.querySelector('.value')
      ?.textContent;

  it('header card count updates while adding masks, before save', async () => {
    const note = col.addNote(
      NT_IMAGE_OCCLUSION,
      ['{{c1::image-occlusion:rect:left=.1:top=.1:width=.2:height=.2:oi=1}}<br>', '<img src="heart.png">', '', '', ''],
      [],
      DEFAULT_DECK_ID,
    );
    render(h(NoteEditor, { noteId: note.id, onDone: () => {} }), root);
    await tick();
    expect(cardsValue()).toBe('1');
    button('Add mask').click();
    await tick();
    expect(cardsValue()).toBe('2');
    // Unsaved: the stored note still has one card.
    expect(col.cardsOfNote(note.id)).toHaveLength(1);
  });

  it('preview follows the selected mask card', async () => {
    const note = col.addNote(
      NT_IMAGE_OCCLUSION,
      [OCCLUSION, '<img src="heart.png">', 'Label the heart', 'Extra', ''],
      [],
      DEFAULT_DECK_ID,
    );
    render(h(NoteEditor, { noteId: note.id, onDone: () => {} }), root);
    await tick();
    button('Preview').click();
    await tick();
    expect(root.textContent).toContain('Front · Card 1');
    const masks = root.querySelectorAll<HTMLElement>('.io-mask');
    masks[1].focus();
    await tick();
    expect(root.textContent).toContain('Front · Card 2');
  });

  it('formatting toolbar sits below the mask editor, Preview stays on top', async () => {
    const note = col.addNote(
      NT_IMAGE_OCCLUSION,
      [OCCLUSION, '<img src="heart.png">', 'Label the heart', 'Extra', ''],
      [],
      DEFAULT_DECK_ID,
    );
    render(h(NoteEditor, { noteId: note.id, onDone: () => {} }), root);
    await tick();
    const ioEditor = root.querySelector('.io-editor')!;
    const bold = [...root.querySelectorAll('button')].find((b) => b.title === 'Bold (Ctrl+B)')!;
    const preview = button('Preview');
    // Bold (for Header/Back Extra) comes after the mask editor in
    // document order; Preview comes before it.
    expect(ioEditor.compareDocumentPosition(bold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ioEditor.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });
});
