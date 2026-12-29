/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  guardCardContrast,
  parseCssColor,
  readableColor,
  textContrast,
  type Rgba,
} from '../src/ui/cardContrast';

/**
 * #262: imported template text unreadable in dark mode. The dark
 * overrides force the card root's colour light, but colours set on
 * descendants by note-type CSS or inline styles beat inheritance, so a
 * template designed for a white card kept near-black text on the
 * near-black surface. The guard must adjust only text that fails WCAG
 * AA against its effective background, leaving nightMode-aware
 * templates, dark text on an ancestor's light panel, and spoilers a
 * template hides on purpose exactly as made.
 */

// The study card face in dark mode (--card in styles.css).
const DARK_SURFACE: Rgba = { r: 28, g: 28, b: 30, a: 1 };
const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };

describe('parseCssColor', () => {
  it('parses the rgb()/rgba() forms computed styles serialise to', () => {
    expect(parseCssColor('rgb(22, 22, 22)')).toEqual({ r: 22, g: 22, b: 22, a: 1 });
    expect(parseCssColor('rgba(0, 0, 0, 0)')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseCssColor('rgb(139 0 0 / 50%)')).toEqual({ r: 139, g: 0, b: 0, a: 0.5 });
    expect(parseCssColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
  });

  it('parses hex and hsl() forms', () => {
    expect(parseCssColor('#8b0000')).toEqual({ r: 139, g: 0, b: 0, a: 1 });
    expect(parseCssColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor('hsl(0, 100%, 50%)')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
  });

  it('returns undefined for notations it does not understand', () => {
    expect(parseCssColor('oklch(0.2 0.1 20)')).toBeUndefined();
    expect(parseCssColor('currentcolor')).toBeUndefined();
    expect(parseCssColor('')).toBeUndefined();
  });
});

describe('contrast math', () => {
  it('matches the WCAG ratio endpoints', () => {
    expect(contrastRatio(BLACK, WHITE)).toBeCloseTo(21, 5);
    expect(contrastRatio(WHITE, WHITE)).toBeCloseTo(1, 5);
  });

  it('measures the reported failure as effectively invisible', () => {
    // Near-black word, dark-red reading, dark-grey secondary text on
    // the dark card face, as in the live import that filed #262.
    expect(textContrast({ r: 22, g: 22, b: 22, a: 1 }, DARK_SURFACE)).toBeLessThan(1.1);
    expect(textContrast({ r: 139, g: 0, b: 0, a: 1 }, DARK_SURFACE)).toBeLessThan(1.8);
    expect(textContrast({ r: 85, g: 85, b: 85, a: 1 }, DARK_SURFACE)).toBeLessThan(2.4);
  });

});

describe('readableColor', () => {
  it('leaves already-readable colours alone', () => {
    // A nightMode-aware template's colour and the built-in cloze colour.
    expect(readableColor({ r: 255, g: 214, b: 10, a: 1 }, DARK_SURFACE, 4.5)).toBeUndefined();
    expect(readableColor({ r: 173, g: 216, b: 230, a: 1 }, DARK_SURFACE, 4.5)).toBeUndefined();
    // Dark text on an ancestor's white panel.
    expect(readableColor({ r: 17, g: 17, b: 17, a: 1 }, WHITE, 4.5)).toBeUndefined();
  });

  it('lightens near-black text on the dark surface to AA', () => {
    const fixed = readableColor({ r: 22, g: 22, b: 22, a: 1 }, DARK_SURFACE, 4.5)!;
    expect(textContrast(fixed, DARK_SURFACE)).toBeGreaterThanOrEqual(4.5);
    // Minimal blend: still a grey, not blown out to white.
    expect(fixed.r).toBe(fixed.g);
    expect(fixed.r).toBeLessThan(200);
  });

  it('preserves hue when lightening a dark red', () => {
    const fixed = readableColor({ r: 139, g: 0, b: 0, a: 1 }, DARK_SURFACE, 4.5)!;
    expect(textContrast(fixed, DARK_SURFACE)).toBeGreaterThanOrEqual(4.5);
    expect(fixed.r).toBeGreaterThan(fixed.g);
    expect(fixed.g).toBe(fixed.b);
    // Softened toward white, not a neon red on black.
    expect(fixed.g).toBeGreaterThan(80);
  });

  it('darkens light-grey text on a white panel instead of lightening it', () => {
    const fixed = readableColor({ r: 170, g: 170, b: 170, a: 1 }, WHITE, 4.5)!;
    expect(textContrast(fixed, WHITE)).toBeGreaterThanOrEqual(4.5);
    expect(fixed.r).toBeLessThan(170);
  });

  it('accounts for opacity when measuring and adjusting', () => {
    const muted: Rgba = { r: 236, g: 236, b: 241, a: 1 };
    expect(textContrast(muted, DARK_SURFACE, 0.35)).toBeLessThan(4.5);
    // Even white cannot reach 4.5 at 35% opacity on this surface, so
    // the endpoint comes back and the DOM guard raises opacity.
    const fixed = readableColor(muted, DARK_SURFACE, 4.5, 0.35)!;
    expect(fixed).toEqual(WHITE);
    expect(textContrast(fixed, DARK_SURFACE, 0.35)).toBeLessThan(4.5);
  });
});

/** Builds a card inside a host on the dark app surface, as CardView does. */
function fixture(html: string): { card: HTMLElement; host: HTMLElement } {
  document.body.innerHTML = '';
  const face = document.createElement('div');
  face.style.backgroundColor = 'rgb(28, 28, 30)';
  const host = document.createElement('div');
  const card = document.createElement('div');
  card.className = 'card nightMode night_mode';
  card.innerHTML = html;
  host.appendChild(card);
  face.appendChild(host);
  document.body.appendChild(face);
  return { card, host };
}

const inlineColor = (el: Element) => (el as HTMLElement).style.getPropertyValue('color');

describe('guardCardContrast', () => {
  it('adjusts template and inline dark colours on the dark surface', () => {
    const { card, host } = fixture(
      '<div class="word" style="color:#161616;font-size:36px;font-weight:700">serendipity</div>' +
        '<div style="color:#8b0000;font-size:22px">reading</div>' +
        '<div style="color:#555555;font-size:15px">secondary</div>' +
        '<div style="color:#444444;font-size:15px">answer grey</div>',
    );
    expect(guardCardContrast(card, host)).toBe(4);
    for (const el of card.querySelectorAll('div')) {
      const fixed = parseCssColor(inlineColor(el))!;
      expect(textContrast(fixed, DARK_SURFACE)).toBeGreaterThanOrEqual(4.5);
      expect((el as HTMLElement).style.getPropertyPriority('color')).toBe('important');
    }
    // The dark red stays red.
    const reading = parseCssColor(inlineColor(card.children[1]))!;
    expect(reading.r).toBeGreaterThan(reading.g);
  });

  it('leaves nightMode-aware colours and ancestor-panel text untouched', () => {
    const { card, host } = fixture(
      '<div style="color:#ffd60a;font-size:20px">nightMode-aware</div>' +
        '<div style="background:#ffffff"><span style="color:#111111;font-size:20px">ancestor white panel</span></div>' +
        '<div style="color:#ececf1;font-size:20px">plain light text</div>',
    );
    expect(guardCardContrast(card, host)).toBe(0);
    expect(inlineColor(card.children[0])).toBe('rgb(255, 214, 10)');
    expect(inlineColor(card.querySelector('span')!)).toBe('rgb(17, 17, 17)');
  });

  it('fixes a parent once and lets inheriting children follow', () => {
    const { card, host } = fixture(
      '<div style="color:#202020;font-size:20px">outer <span>inner</span></div>',
    );
    expect(guardCardContrast(card, host)).toBe(1);
    expect(inlineColor(card.querySelector('span')!)).toBe('');
  });

  it('holds large display text to the same target as small text', () => {
    // #777777 on the dark surface is about 3.8:1, over the WCAG
    // large-text minimum but dim enough to invert a card's hierarchy:
    // the main word ended up fainter than its secondary text.
    const { card, host } = fixture(
      '<div style="color:#777777;font-size:36px;font-weight:700">large word</div>' +
        '<div style="color:#777777;font-size:15px">small note</div>',
    );
    expect(guardCardContrast(card, host)).toBe(2);
    for (const el of card.children) {
      expect(textContrast(parseCssColor(inlineColor(el))!, DARK_SURFACE)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('does not reveal intentionally transparent or hidden text', () => {
    const { card, host } = fixture(
      '<div style="color:transparent;font-size:20px">spoiler</div>' +
        '<div style="display:none;color:#111111;font-size:20px">hidden</div>' +
        '<div style="opacity:0;color:#111111;font-size:20px">faded out</div>',
    );
    expect(guardCardContrast(card, host)).toBe(0);
  });

  it('does not reveal camouflage spoilers matched to their panel', () => {
    // The classic Anki spoiler: text in its panel's colour, revealed
    // by a hover rule. An inline !important colour would defeat the
    // hover reveal permanently, so both forms stay exactly as made,
    // with no inline colour added beyond the template's own.
    const { card, host } = fixture(
      '<div style="background:#000000;color:#000000;font-size:20px">black on black</div>' +
        '<div style="background:#ffffff"><span style="color:#ffffff;font-size:20px">white on white</span></div>',
    );
    expect(guardCardContrast(card, host)).toBe(0);
    expect((card.children[0] as HTMLElement).style.getPropertyPriority('color')).toBe('');
    expect((card.querySelector('span') as HTMLElement).style.getPropertyPriority('color')).toBe('');
  });

  it('still fixes failing text on a panel it does not match', () => {
    // The camouflage exemption is narrow: a dark-red reading on a
    // black ancestor panel is the #262 failure on a panel, not a
    // spoiler, and near-black text with no panel at all stays fixed.
    const { card, host } = fixture(
      '<div style="background:#000000"><span style="color:#8b0000;font-size:20px">reading</span></div>' +
        '<div style="color:#161616;font-size:20px">word</div>',
    );
    expect(guardCardContrast(card, host)).toBe(2);
    const reading = parseCssColor(inlineColor(card.querySelector('span')!))!;
    expect(textContrast(reading, BLACK)).toBeGreaterThanOrEqual(4.5);
    expect(reading.r).toBeGreaterThan(reading.g);
  });

  it('does not treat text as camouflaged when a layer sits over the matching panel', () => {
    // Black text over a translucent white layer over a black panel
    // renders on dark grey, not on the black it matches, so it is
    // unreadable template text rather than a spoiler.
    const { card, host } = fixture(
      '<div style="background:#000000"><div style="background:rgba(255, 255, 255, 0.2)">' +
        '<span style="color:#000000;font-size:20px">layered</span></div></div>',
    );
    expect(guardCardContrast(card, host)).toBe(1);
    expect((card.querySelector('span') as HTMLElement).style.getPropertyPriority('color')).toBe('important');
  });

  it('does not reveal near-transparent or near-zero-opacity text', () => {
    const { card, host } = fixture(
      '<div style="color:rgba(17, 17, 17, 0.05);font-size:20px">near-transparent</div>' +
        '<div style="color:#111111;opacity:0.05;font-size:20px">near-zero opacity</div>' +
        '<div style="color:rgba(255, 255, 255, 0.05);font-size:20px">faint white</div>',
    );
    expect(guardCardContrast(card, host)).toBe(0);
    for (const el of card.children) {
      expect((el as HTMLElement).style.getPropertyPriority('color')).toBe('');
      expect((el as HTMLElement).style.getPropertyPriority('opacity')).toBe('');
    }
  });

  it('measures an ancestor panel inside an opacity group as rendered', () => {
    // CSS composites the whole group (white panel and black text
    // together) over the dark surface: at 50% group opacity the
    // rendered pixels are about rgb(14) on rgb(142), roughly 5.9:1,
    // so the text passes untouched. Applying opacity only to the
    // text against a full-alpha white panel would measure about
    // 4.0:1 and rewrite it.
    const { card, host } = fixture(
      '<div style="background:#ffffff;opacity:0.5"><span style="color:#000000;font-size:20px">panel text</span></div>',
    );
    expect(guardCardContrast(card, host)).toBe(0);
    expect((card.querySelector('span') as HTMLElement).style.getPropertyPriority('color')).toBe('');
  });

  it('writes nothing when a faded ancestor panel caps contrast below target', () => {
    // At 35% group opacity the rendered black-on-white panel is
    // about 3.5:1 and no text colour can reach 4.5:1: the group caps
    // both pixels. Black is already the most readable colour there,
    // so the guard must not write a useless inline !important.
    const { card, host } = fixture(
      '<div style="background:#ffffff;opacity:0.35"><span style="color:#000000;font-size:20px">panel text</span></div>',
    );
    expect(guardCardContrast(card, host)).toBe(0);
    const span = card.querySelector('span') as HTMLElement;
    expect(span.style.getPropertyPriority('color')).toBe('');
    expect(inlineColor(span)).toBe('rgb(0, 0, 0)');
  });

  it('raises own opacity when the panel is inside the element group', () => {
    // Same 35% group, but the opacity is the element's own, so
    // raising it lifts panel and text together to a passing ratio;
    // the colour itself is already the best available and is not
    // rewritten.
    const { card, host } = fixture(
      '<div style="background:#ffffff;color:#000000;opacity:0.35;font-size:20px">own panel</div>',
    );
    expect(guardCardContrast(card, host)).toBe(1);
    const el = card.children[0] as HTMLElement;
    expect(parseFloat(el.style.getPropertyValue('opacity'))).toBeGreaterThan(0.35);
    expect(el.style.getPropertyPriority('color')).toBe('');
  });

  it('leaves text over a background image or gradient alone', () => {
    const { card, host } = fixture(
      '<div style="background-image:linear-gradient(#ffffff,#ffffff);color:#111111;font-size:20px">on gradient</div>',
    );
    expect(guardCardContrast(card, host)).toBe(0);
  });

  it('fails open on colour notations it cannot measure', () => {
    // Chrome and Safari preserve oklch() in computed styles instead
    // of serialising to rgb(); an oklch panel or text colour is left
    // as rendered rather than measured against a guessed backdrop.
    const { card, host } = fixture(
      '<div style="background:oklch(0.95 0.02 90);color:#111111;font-size:20px">oklch panel</div>' +
        '<div style="color:oklch(0.2 0.1 20);font-size:20px">oklch text</div>',
    );
    expect(guardCardContrast(card, host)).toBe(0);
  });

  it('raises opacity when colour alone cannot reach the target', () => {
    const { card, host } = fixture(
      '<div style="color:#ececf1;opacity:.35;font-size:15px">muted secondary</div>',
    );
    expect(guardCardContrast(card, host)).toBe(1);
    const el = card.children[0] as HTMLElement;
    const opacity = parseFloat(el.style.getPropertyValue('opacity'));
    expect(opacity).toBeGreaterThan(0.35);
    expect(textContrast(parseCssColor(inlineColor(el))!, DARK_SURFACE, opacity)).toBeGreaterThanOrEqual(4.5);
  });

  it('is idempotent, so re-running after math typesetting changes nothing', () => {
    const { card, host } = fixture('<div style="color:#161616;font-size:20px">word</div>');
    expect(guardCardContrast(card, host)).toBe(1);
    const afterFirst = (card.children[0] as HTMLElement).getAttribute('style');
    expect(guardCardContrast(card, host)).toBe(0);
    expect((card.children[0] as HTMLElement).getAttribute('style')).toBe(afterFirst);
  });
});
