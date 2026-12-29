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
 * surface behind the card, with opacity groups composited as CSS
 * composites them: a whole group, panel and text together, over what is
 * beneath it), and leaves every element that already meets WCAG AA
 * contrast exactly as the template made it. Only a failing element is
 * adjusted, by blending its colour the smallest amount toward white or
 * black, whichever contrasts with its background, until it passes;
 * blending preserves hue, so a dark-red reading becomes a readable red
 * rather than plain white. Dark text on an ancestor's light panel inside
 * the dark card therefore stays as made, and a nightMode-aware template
 * is untouched.
 *
 * Deliberately not guessed at: text over a background image or gradient
 * (the backdrop is unknowable from computed styles), text a template is
 * hiding on purpose (fully or near-transparent, near-zero opacity, or
 * camouflaged in the colour of its own or an ancestor's panel, the
 * classic hover-reveal spoiler), and colours in a notation
 * parseCssColor does not understand. Those are left as rendered, so a
 * spoiler's hover reveal still works.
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
 * Parses rgb()/rgba() (including the space-and-slash form), plus the
 * hex and hsl() forms jsdom can hand back for inline styles. Computed
 * styles do not always serialise to rgb(): Chrome and Safari preserve
 * oklch(), lab(), and color() as written, and those return undefined
 * here, which the guard treats as "leave it" (fail open) rather than
 * guessing at a colour it cannot measure.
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
  return readableColorFor(fg, target, (c) => textContrast(c, bg, opacity));
}

/**
 * readableColor against an arbitrary contrast evaluator, so the DOM
 * guard can measure a candidate colour through CSS group-opacity
 * compositing instead of against a single flat background. The
 * evaluator receives the colour as rendered (the original, alpha
 * included, for the pass check; opaque blends after that).
 */
function readableColorFor(fg: Rgba, target: number, evaluate: (c: Rgba) => number): Rgba | undefined {
  if (evaluate(fg) >= target) return undefined;
  const white: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  const black: Rgba = { r: 0, g: 0, b: 0, a: 1 };
  const end = evaluate(white) >= evaluate(black) ? white : black;
  const blend = (t: number): Rgba => ({
    r: fg.r + (end.r - fg.r) * t,
    g: fg.g + (end.g - fg.g) * t,
    b: fg.b + (end.b - fg.b) * t,
    a: 1,
  });
  // Round outward to whole channels so the serialised colour still
  // passes after the browser rounds it.
  const rounded = (c: Rgba): Rgba => {
    const round = end === white ? Math.ceil : Math.floor;
    return { r: clamp255(round(c.r)), g: clamp255(round(c.g)), b: clamp255(round(c.b)), a: 1 };
  };
  // A translucent colour may pass as soon as its alpha is dropped,
  // with no hue change at all; that is the smallest adjustment there is.
  if (evaluate(blend(0)) >= target) return rounded(blend(0));
  if (evaluate(blend(1)) < target) return blend(1);
  // Contrast is V-shaped along the blend with its minimum where the
  // text matches the background; starting from a failing colour, the
  // pass/fail predicate is monotonic toward the chosen endpoint.
  let fail = 0;
  let pass = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (fail + pass) / 2;
    if (evaluate(blend(mid)) >= target) pass = mid;
    else fail = mid;
  }
  return rounded(blend(pass));
}

/**
 * WCAG AA contrast for normal text, applied to all card text including
 * large display words: the large-text minimum of 3:1 left the main word
 * of an imported card dimmer than its own secondary text, which inverts
 * the hierarchy a study card depends on.
 */
const CONTRAST_TARGET = 4.5;

/**
 * Effective alpha at or below this is intentional concealment, not
 * muted text: rgba(...,0.05) text or opacity:0.05 is a spoiler waiting
 * for a hover rule, and even white at 10% over the dark surface is
 * under 1.6:1. Muted secondary text lives well above this (the guard
 * still fixes 35% opacity), so the threshold only spares text that is
 * effectively invisible by design.
 */
const CONCEALMENT_ALPHA = 0.1;

function hasDirectText(el: Element): boolean {
  for (const node of el.childNodes) {
    if (node.nodeType === 3 && node.textContent?.trim()) return true;
  }
  return false;
}

/**
 * The app surface behind the card: the host element's and its ancestors'
 * background layers composited until one is opaque (the study card face
 * or the editor preview panel). Undefined when a background image, or a
 * colour notation parseCssColor does not understand, sits above every
 * opaque layer, so the backdrop is unknowable; falls back to black, the
 * dark theme's page background, when nothing is opaque. Opacity on the
 * host's ancestors is not modelled: that is app chrome, not template,
 * and the surface behind the card is opaque in practice.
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
    if (!layer && style.backgroundColor.trim()) return undefined;
    if (layer && layer.a > 0) {
      layers.push(layer);
      if (layer.a >= 1) break;
    }
  }
  let bg: Rgba = { r: 0, g: 0, b: 0, a: 1 };
  for (let i = layers.length - 1; i >= 0; i--) bg = compositeOver(layers[i], bg);
  return bg;
}

/** One element on the path from a text element up to the card root. */
interface ChainNode {
  /** Its background colour layer, when it paints one we can measure. */
  layer?: Rgba;
  opacity: number;
  /** A background image/gradient or an unmeasurable background colour. */
  unknownPaint: boolean;
}

/**
 * Whether chain[i]'s paint is fully covered by an opaque layer closer
 * to the text. Coverage needs the covering layer opaque and every
 * opacity group between it and chain[i] (the covering element's own
 * included) at full opacity; a translucent group lets what is beneath
 * show through, so the paint underneath still counts.
 */
function coveredByDescendant(chain: ChainNode[], i: number): boolean {
  for (let j = 0; j < i; j++) {
    if (!chain[j].layer || chain[j].layer!.a < 1) continue;
    let full = true;
    for (let k = j; k < i; k++) if (chain[k].opacity < 1) full = false;
    if (full) return true;
  }
  return false;
}

/** Premultiplied colour, the form group compositing arithmetic needs. */
interface Premult {
  r: number;
  g: number;
  b: number;
  a: number;
}

const premultiply = (c: Rgba): Premult => ({ r: c.r * c.a, g: c.g * c.a, b: c.b * c.a, a: c.a });
const TRANSPARENT: Premult = { r: 0, g: 0, b: 0, a: 0 };

function over(src: Premult, dst: Premult): Premult {
  const rest = 1 - src.a;
  return { r: src.r + dst.r * rest, g: src.g + dst.g * rest, b: src.b + dst.b * rest, a: src.a + dst.a * rest };
}

/**
 * The rendered text pixel and the rendered background pixel beside it,
 * compositing the chain the way CSS does: an element with opacity
 * below 1 renders its whole subtree (its panel and the text on it) as
 * one group, then composites that group at its opacity over what is
 * beneath. Compositing the panel at full alpha and applying opacity
 * only to the text mismeasures exactly the panel-inside-a-faded-group
 * case: a white panel at 35% group opacity with black text is 3.5:1
 * as rendered, not the 2.4:1 that model gives, and no text colour can
 * push it to 4.5:1 because the group caps both pixels' distance from
 * the backdrop. `ownOpacity` overrides the text element's own opacity
 * so the caller can ask what raising it would do.
 */
function renderedPixels(
  chain: ChainNode[],
  backdrop: Rgba,
  fg: Rgba,
  ownOpacity: number,
): { text: Rgba; background: Rgba } {
  const ownLayer = chain[0].layer ? premultiply(chain[0].layer) : TRANSPARENT;
  let text = over(premultiply(fg), ownLayer);
  let background = ownLayer;
  for (let i = 0; i < chain.length; i++) {
    const o = i === 0 ? ownOpacity : chain[i].opacity;
    text = { r: text.r * o, g: text.g * o, b: text.b * o, a: text.a * o };
    background = { r: background.r * o, g: background.g * o, b: background.b * o, a: background.a * o };
    const beneath =
      i + 1 < chain.length
        ? chain[i + 1].layer
          ? premultiply(chain[i + 1].layer!)
          : TRANSPARENT
        : premultiply(backdrop);
    text = over(text, beneath);
    background = over(background, beneath);
  }
  return { text: { ...text, a: 1 }, background: { ...background, a: 1 } };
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
    if (!fg) continue;

    // The chain from the element up to the card root: every background
    // layer and opacity on the way. Layers under an opaque descendant
    // still belong in the chain, because a translucent opacity group
    // above them lets them show through.
    const chain: ChainNode[] = [];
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
      const parsedOpacity = parseFloat(nodeStyle.opacity);
      const layer = parseCssColor(nodeStyle.backgroundColor);
      chain.push({
        layer: layer && layer.a > 0 ? layer : undefined,
        opacity: Number.isFinite(parsedOpacity) ? Math.min(1, Math.max(0, parsedOpacity)) : 1,
        // A background image paints above its own element's background
        // colour, and an unmeasurable background colour (oklch and
        // friends, preserved by Chrome/Safari) is just as unknowable;
        // either makes the backdrop unknown unless an opaque layer
        // closer to the text covers it.
        unknownPaint:
          (!!nodeStyle.backgroundImage && nodeStyle.backgroundImage !== 'none') ||
          (!layer && !!nodeStyle.backgroundColor.trim()),
      });
      if (node === card) break;
    }
    if (hidden || !chain.length) continue;
    if (chain.some((node, i) => node.unknownPaint && !coveredByDescendant(chain, i))) continue;

    const ownOpacity = chain[0].opacity;
    const groupOpacity = chain.reduce((product, node) => product * node.opacity, 1);
    // Near-transparent text, or text in a near-zero opacity group, is
    // concealed on purpose (a spoiler revealed by a hover rule).
    // Raising it to readable would reveal it permanently.
    if (fg.a * groupOpacity <= CONCEALMENT_ALPHA) continue;
    // Camouflage: the text colour matches a panel layer from the
    // element itself or an ancestor inside the card (black on a black
    // panel, white on a white one), the classic hover-reveal spoiler.
    // The app surface behind the card does not count: near-black text
    // with no panel at all is the #262 failure and stays fixed. The
    // layer must be near-opaque, not covered by an opaque layer
    // closer to the text, and have no significant layer painted
    // between it and the text, or it is not what the text sits on.
    const camouflaged = chain.some(
      (node, i) =>
        node.layer &&
        node.layer.a >= 0.9 &&
        !coveredByDescendant(chain, i) &&
        !chain.slice(0, i).some((above) => above.layer && above.layer.a > 0.1) &&
        Math.abs(node.layer.r - fg.r) <= 1 &&
        Math.abs(node.layer.g - fg.g) <= 1 &&
        Math.abs(node.layer.b - fg.b) <= 1,
    );
    if (camouflaged) continue;

    const evaluate = (c: Rgba, opacity = ownOpacity): number => {
      const pixels = renderedPixels(chain, backdrop, c, opacity);
      return contrastRatio(pixels.text, pixels.background);
    };
    const before = evaluate(fg);
    if (before >= CONTRAST_TARGET) continue;
    const fixed = readableColorFor(fg, CONTRAST_TARGET, (c) => evaluate(c));
    if (!fixed) continue;

    // Colour alone cannot always reach the target: white text at 35%
    // opacity on the dark surface tops out near 3.2:1, and a panel
    // inside a faded ancestor group caps both pixels. When the
    // element's own opacity is what caps it, raise that opacity the
    // smallest amount that passes. An ancestor's opacity is not
    // touched; it may be fading a whole panel on purpose.
    let raisedOpacity: number | undefined;
    if (evaluate(fixed) < CONTRAST_TARGET && ownOpacity < 1 && evaluate(fixed, 1) >= CONTRAST_TARGET) {
      let lo = ownOpacity;
      let hi = 1;
      for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2;
        if (evaluate(fixed, mid) >= CONTRAST_TARGET) hi = mid;
        else lo = mid;
      }
      // hi passes by construction; the rounded-up value is tidier and
      // passes too unless the curve is perverse, in which case keep hi.
      const rounded = Math.ceil(hi * 1000) / 1000;
      raisedOpacity = evaluate(fixed, rounded) >= CONTRAST_TARGET ? rounded : hi;
    }

    const colorChanges =
      fg.a < 1 ||
      Math.round(fg.r) !== fixed.r ||
      Math.round(fg.g) !== fixed.g ||
      Math.round(fg.b) !== fixed.b;
    // No useless writes: when the target is unreachable and the best
    // colour is the one already there (black text on a white panel in
    // a 35% opacity group is already the most readable it can be), an
    // inline !important would change nothing except defeat the
    // template's own hover and state rules.
    if (!colorChanges && raisedOpacity === undefined) continue;
    if (raisedOpacity === undefined && evaluate(fixed) <= before) continue;
    if (colorChanges) {
      el.style.setProperty('color', `rgb(${fixed.r}, ${fixed.g}, ${fixed.b})`, 'important');
    }
    if (raisedOpacity !== undefined) {
      el.style.setProperty('opacity', String(raisedOpacity), 'important');
    }
    adjusted++;
  }
  return adjusted;
}
