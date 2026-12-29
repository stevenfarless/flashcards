/**
 * Contrast guard for card text in dark mode (#262).
 *
 * The app renders every card on its own dark surface in dark mode: the
 * card root's background is forced transparent and its text colour is
 * forced light (CardView's dark overrides), and templates that style
 * themselves for dark mode through Anki's nightMode/night_mode classes
 * keep working because those classes are on the card root. What that
 * cannot fix is a colour set on a descendant element, by note-type CSS
 * or an inline style in a field: inheritance loses to any direct rule,
 * so an imported template designed for a white card keeps its near-black
 * word, dark-red reading, and dark-grey secondary text on the near-black
 * surface, effectively invisible.
 *
 * Rather than overriding template colours wholesale, which would break
 * templates that intentionally style themselves, this walks the rendered
 * card's text elements, works out each one's effective background (its
 * own and its ancestors' background layers composited over the app
 * surface behind the card), and leaves every element that already meets
 * WCAG AA contrast exactly as the template made it. Only a failing
 * element is adjusted, by blending its colour the smallest amount toward
 * white or black, whichever contrasts with its background, until it
 * passes; blending preserves hue, so a dark-red reading becomes a
 * readable red rather than plain white. An element on its own light
 * panel inside the dark card therefore keeps its dark text, and a
 * nightMode-aware template is untouched.
 *
 * Deliberately not guessed at: text over a background image or gradient
 * (the backdrop is unknowable from computed styles), fully transparent
 * text (a template hiding text on purpose, e.g. a spoiler), and colours
 * in a notation parseCssColor does not understand. Those are left as
 * rendered.
 */

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** 0..1 */
  a: number;
}

const clamp255 = (n: number) => Math.min(255, Math.max(0, n));

/**
 * Parses the colour notations a computed style serialises to in
 * browsers (rgb()/rgba(), including the space-and-slash form), plus the
 * hex and hsl() forms jsdom can hand back for inline styles. Returns
 * undefined for anything else, which the guard treats as "leave it".
 */
export function parseCssColor(value: string): Rgba | undefined {
  const v = value.trim().toLowerCase();
  if (v === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([0-9a-f]{3,8})$/.exec(v);
  if (hex) {
    const h = hex[1];
    if (h.length === 3 || h.length === 4) {
      const [r, g, b, a] = [...h].map((c) => parseInt(c + c, 16));
      return { r, g, b, a: h.length === 4 ? a / 255 : 1 };
    }
    if (h.length === 6 || h.length === 8) {
      const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
      return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
    }
    return undefined;
  }
  const fn = /^(rgba?|hsla?)\((.+)\)$/.exec(v);
  if (!fn) return undefined;
  const body = fn[2].replace('/', ' ');
  const parts = body.split(/[\s,]+/).filter(Boolean);
  if (parts.length < 3) return undefined;
  const alpha = parts.length > 3 ? parseAlpha(parts[3]) : 1;
  if (alpha === undefined) return undefined;
  if (fn[1].startsWith('rgb')) {
    const channels = parts.slice(0, 3).map(parseChannel);
    if (channels.some((c) => c === undefined)) return undefined;
    return { r: channels[0]!, g: channels[1]!, b: channels[2]!, a: alpha };
  }
  const hue = parseFloat(parts[0]);
  const sat = parsePercent(parts[1]);
  const light = parsePercent(parts[2]);
  if (!Number.isFinite(hue) || sat === undefined || light === undefined) return undefined;
  return hslToRgb(hue, sat, light, alpha);
}

/** HSL (hue in degrees, saturation/lightness 0..1) to RGB. */
function hslToRgb(hue: number, sat: number, light: number, a: number): Rgba {
  const h = (((hue % 360) + 360) % 360) / 60;
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = light - c / 2;
  const [r, g, b] =
    h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255, a };
}

function parseChannel(part: string): number | undefined {
  if (part.endsWith('%')) {
    const n = parseFloat(part);
    return Number.isFinite(n) ? clamp255((n / 100) * 255) : undefined;
  }
  const n = parseFloat(part);
  return Number.isFinite(n) ? clamp255(n) : undefined;
}

function parseAlpha(part: string): number | undefined {
  const n = part.endsWith('%') ? parseFloat(part) / 100 : parseFloat(part);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined;
}

function parsePercent(part: string): number | undefined {
  if (!part.endsWith('%')) return undefined;
  const n = parseFloat(part) / 100;
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined;
}

/** WCAG relative luminance of an opaque colour. */
export function relativeLuminance({ r, g, b }: Rgba): number {
  const linear = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** `fg` composited over opaque `bg`, as an opaque colour. */
export function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  };
}

/** WCAG contrast ratio between two opaque colours, 1..21. */
export function contrastRatio(x: Rgba, y: Rgba): number {
  const lx = relativeLuminance(x);
  const ly = relativeLuminance(y);
  const [hi, lo] = lx >= ly ? [lx, ly] : [ly, lx];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Contrast of text in `fg` rendered at `opacity` (the product of the
 * element's and its ancestors' opacity) over opaque `bg`.
 */
export function textContrast(fg: Rgba, bg: Rgba, opacity = 1): number {
  return contrastRatio(compositeOver({ ...fg, a: fg.a * opacity }, bg), bg);
}

/**
 * The smallest blend of `fg` toward white or black that reaches
 * `target` contrast over opaque `bg`, as an opaque colour, or undefined
 * when `fg` already passes and must be left alone. The endpoint is
 * whichever of white/black contrasts more with `bg`, so dark text on the
 * dark surface lightens and light-grey text on a white panel darkens
 * instead. Blending preserves hue while softening saturation, which is
 * how colours designed for a white card sit comfortably on a dark one:
 * a dark-red reading becomes a readable red, not a neon or plain white.
 * When even the endpoint cannot reach the target at the given opacity,
 * the endpoint itself is returned; the caller decides whether raising
 * opacity can close the remaining gap.
 */
export function readableColor(fg: Rgba, bg: Rgba, target: number, opacity = 1): Rgba | undefined {
  if (textContrast(fg, bg, opacity) >= target) return undefined;
  const white: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  const black: Rgba = { r: 0, g: 0, b: 0, a: 1 };
  const end = textContrast(white, bg, opacity) >= textContrast(black, bg, opacity) ? white : black;
  const blend = (t: number): Rgba => ({
    r: fg.r + (end.r - fg.r) * t,
    g: fg.g + (end.g - fg.g) * t,
    b: fg.b + (end.b - fg.b) * t,
    a: 1,
  });
  if (textContrast(blend(1), bg, opacity) < target) return blend(1);
  // Contrast is V-shaped along the blend with its minimum where the
  // text matches the background; starting from a failing colour, the
  // pass/fail predicate is monotonic toward the chosen endpoint.
  let fail = 0;
  let pass = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (fail + pass) / 2;
    if (textContrast(blend(mid), bg, opacity) >= target) pass = mid;
    else fail = mid;
  }
  // Round outward to whole channels so the serialised colour still
  // passes after the browser rounds it.
  const c = blend(pass);
  const round = end === white ? Math.ceil : Math.floor;
  return { r: clamp255(round(c.r)), g: clamp255(round(c.g)), b: clamp255(round(c.b)), a: 1 };
}

/**
 * WCAG AA contrast for normal text, applied to all card text including
 * large display words: the large-text minimum of 3:1 left the main word
 * of an imported card dimmer than its own secondary text, which inverts
 * the hierarchy a study card depends on.
 */
const CONTRAST_TARGET = 4.5;

function hasDirectText(el: Element): boolean {
  for (const node of el.childNodes) {
    if (node.nodeType === 3 && node.textContent?.trim()) return true;
  }
  return false;
}

/**
 * The app surface behind the card: the host element's and its ancestors'
 * background layers composited until one is opaque (the study card face
 * or the editor preview panel). Undefined when a background image sits
 * above every opaque layer, so the backdrop is unknowable; falls back
 * to black, the dark theme's page background, when nothing is opaque.
 */
function backdropBehind(host: HTMLElement, styleOf: (el: Element) => CSSStyleDeclaration): Rgba | undefined {
  const layers: Rgba[] = [];
  for (let el: HTMLElement | null = host; el; el = el.parentElement) {
    const style = styleOf(el);
    // A background image paints above its own element's background
    // colour, so it is part of the backdrop unless an opaque layer
    // closer to the card already covers it.
    if (style.backgroundImage && style.backgroundImage !== 'none') return undefined;
    const layer = parseCssColor(style.backgroundColor);
    if (layer && layer.a > 0) {
      layers.push(layer);
      if (layer.a >= 1) break;
    }
  }
  let bg: Rgba = { r: 0, g: 0, b: 0, a: 1 };
  for (let i = layers.length - 1; i >= 0; i--) bg = compositeOver(layers[i], bg);
  return bg;
}

/**
 * Adjusts every text element inside `card` (the shadow-root card root)
 * whose colour fails WCAG AA against its effective background, in place,
 * with an inline `color … !important` so template rules, including
 * `!important` ones, cannot re-darken it. `host` is the light-DOM
 * element carrying the shadow root, used to find the app surface behind
 * the card. Returns how many elements were adjusted. Safe to run again
 * after late DOM changes (math typesetting): adjusted elements pass and
 * are left alone.
 */
export function guardCardContrast(card: HTMLElement, host: HTMLElement): number {
  const styles = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (el: Element): CSSStyleDeclaration => {
    let style = styles.get(el);
    if (!style) {
      style = getComputedStyle(el);
      styles.set(el, style);
    }
    return style;
  };
  const backdrop = backdropBehind(host, styleOf);
  if (!backdrop) return 0;

  let adjusted = 0;
  // Document order, card root first: fixing a parent before its children
  // means a child that merely inherits the parent's colour is then
  // measured with the fixed colour and needs no adjustment of its own.
  for (const el of [card, ...card.querySelectorAll('*')]) {
    if (!(el instanceof HTMLElement)) continue;
    const isField = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
    if (!isField && !hasDirectText(el)) continue;
    const style = styleOf(el);
    const fontSize = parseFloat(style.fontSize);
    if (!Number.isFinite(fontSize) || fontSize < 1) continue;
    const fg = parseCssColor(style.color);
    // Fully transparent text is a template hiding text on purpose.
    if (!fg || fg.a === 0) continue;

    // Effective background and opacity: walk from the element up to the
    // card root, compositing background layers over the app surface.
    // A background image or gradient that is not covered by an opaque
    // layer above it makes the backdrop unknowable, so the element is
    // left as rendered.
    const layers: Rgba[] = [];
    let opacity = 1;
    let ownOpacity = 1;
    let unknownBackdrop = false;
    let hidden = false;
    for (let node: HTMLElement | null = el; node; node = node.parentElement) {
      const nodeStyle = styleOf(node);
      // A display:none ancestor hides the whole subtree, but visibility
      // can be overridden back to visible by a descendant, so only the
      // element's own computed visibility (which already accounts for
      // inheritance and overrides) decides.
      if (
        nodeStyle.display === 'none' ||
        (node === el && (nodeStyle.visibility === 'hidden' || nodeStyle.visibility === 'collapse'))
      ) {
        hidden = true;
        break;
      }
      const nodeOpacity = parseFloat(nodeStyle.opacity);
      if (Number.isFinite(nodeOpacity)) {
        opacity *= nodeOpacity;
        if (node === el) ownOpacity = nodeOpacity;
      }
      const layer = parseCssColor(nodeStyle.backgroundColor);
      const covered = layers.some((l) => l.a >= 1);
      if (!covered) {
        if (nodeStyle.backgroundImage && nodeStyle.backgroundImage !== 'none') {
          // The element's own background colour paints under its image,
          // so only an opaque layer from a descendant covers the image.
          unknownBackdrop = true;
          break;
        }
        if (layer && layer.a > 0) layers.push(layer);
      }
      if (node === card) break;
    }
    if (hidden || unknownBackdrop || opacity === 0) continue;

    let bg = backdrop;
    for (let i = layers.length - 1; i >= 0; i--) bg = compositeOver(layers[i], bg);

    const fixed = readableColor(fg, bg, CONTRAST_TARGET, opacity);
    if (!fixed) continue;
    el.style.setProperty('color', `rgb(${fixed.r}, ${fixed.g}, ${fixed.b})`, 'important');
    adjusted++;
    // Colour alone cannot always reach the target: white text at 35%
    // opacity on the dark surface tops out near 3.2:1. When the
    // element's own opacity is what caps it, raise that opacity the
    // smallest amount that passes. An ancestor's opacity is not
    // touched; it may be fading a whole panel on purpose, and the
    // endpoint colour is still the most readable it can be.
    if (textContrast(fixed, bg, opacity) < CONTRAST_TARGET && ownOpacity < 1) {
      const restOpacity = ownOpacity > 0 ? opacity / ownOpacity : opacity;
      let lo = ownOpacity;
      let hi = 1;
      if (textContrast(fixed, bg, restOpacity * hi) >= CONTRAST_TARGET) {
        for (let i = 0; i < 24; i++) {
          const mid = (lo + hi) / 2;
          if (textContrast(fixed, bg, restOpacity * mid) >= CONTRAST_TARGET) hi = mid;
          else lo = mid;
        }
        el.style.setProperty('opacity', String(Math.ceil(hi * 1000) / 1000), 'important');
      }
    }
  }
  return adjusted;
}
