import DOMPurify from 'dompurify';
import { useEffect, useRef } from 'preact/hooks';
import { sanitizeCss } from './cardCss';
import { cssMediaNames, fontFaceBlocks, rewriteFontFace } from '../core/cssMedia';
import { guardCardContrast } from './cardContrast';
import { hasMath, renderMath } from './math';
import { col, isDark } from './state';
import type { TtsSpec } from '../core/template';
import { availableVoices, onVoicesReady, speakTts, ttsAvailable } from './tts';

const BASE_CSS = `
:host { display: block; }
/* border-box: min-height:100% fills the host exactly. With content-box
   the 62px of vertical padding sat on top of the 100%, so the host
   always reported 62px of phantom scroll and a short card could be
   dragged 62px instead of grading.
   align-content centres a short card's content in the fixed-height
   study card instead of leaving the whole slack as an empty area
   below it (#263). On a block container it keeps normal flow (no
   flex/grid blockification of inline template markup), and "safe"
   falls back to the top when the content is taller than the card, so
   nothing is pushed out of scroll reach. Centring only ever splits
   slack that already exists, so the occlusion height cap's answer
   reserve (#214) still holds: a capped image leaves no slack, and a
   smaller one keeps half the slack below the toggle. Note-type CSS
   comes after this and can override it. Older browsers without
   block align-content (pre-2024) keep the top-aligned layout. */
.card { min-height: 100%; padding: 22px 18px 40px; box-sizing: border-box; zoom: var(--card-scale, 1); overflow-wrap: anywhere; align-content: safe center; }
.card img { max-width: 100%; height: auto; }
/* Large card images get a plate (#263): rounded corners and a soft
   shadow so a white-background diagram reads as a deliberate picture
   on the card instead of a harsh white rectangle, and in dark mode a
   slight dim plus an off-white backing so transparent dark line art
   stays legible without a pure-white glare. setupCardImages adds the
   class only to large images the template has not already styled
   (its own filter/radius/shadow/background, or a coloured panel
   around the image), so templates that style their own images and
   small inline images are left exactly as made. */
:where(.card) img.app-card-image { border-radius: 12px; box-shadow: 0 1px 2px rgba(16, 16, 40, .08), 0 10px 28px rgba(16, 16, 40, .12); }
:where(.card.nightMode) img.app-card-image { background: #f2f2f4; filter: brightness(.92) contrast(.97); box-shadow: 0 0 0 1px rgba(255, 255, 255, .07), 0 10px 28px rgba(0, 0, 0, .38); }
.card hr#answer { border: 0; border-top: 1px solid #8884; margin: 18px 0; }
.card pre, .card code { white-space: pre-wrap; }
.card details.hint summary { color: #2563eb; cursor: pointer; }
.card .missing { color: #c00; font-size: .8em; }
.card table { border-collapse: collapse; margin: 0 auto; }
.card td, .card th { border: 1px solid #8886; padding: 4px 8px; }
/* Type-in-the-answer ({{type:Field}}): input on the question side,
   comparison on the answer side. The selectors here (code#typeans,
   .typeGood/.typeBad/.typeMissed, hr#answer above, the occlusion ids
   below) are names card templates and generated card HTML rely on,
   so they are retained as a compatibility surface; the rules and
   values are this app's own, and note-type CSS comes after this and
   can override them. */
.card input#typeans { display: block; width: 100%; max-width: 32em; box-sizing: border-box; margin: .6em auto; padding: .5em .7em; font: inherit; text-align: center; color: inherit; background: transparent; border: 1px solid #8889; border-radius: 10px; }
.card code#typeans { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.card .typeGood { background-color: rgba(46, 125, 50, .3); }
.card .typeBad { background-color: rgba(198, 40, 40, .38); }
.card .typeMissed { background-color: rgba(120, 120, 120, .35); }
/* Text-to-speech ({{tts …:Field}}): a round speaker button where the tag
   sits, matching the study screen's Listen button: filled accent with a
   white icon, so it stays easy to find on the dark card (#264). 44px
   keeps it a comfortable touch target on phones; note-type CSS can
   override. */
.card button.tts-btn { display: inline-grid; place-content: center; width: 44px; height: 44px; margin: .15em; padding: 0; border: 0; border-radius: 50%; background: var(--accent-bright, #5856d6); color: var(--on-accent, #fff); cursor: pointer; vertical-align: middle; -webkit-tap-highlight-color: transparent; }
.card button.tts-btn svg { width: 22px; height: 22px; }
.card button.tts-btn:active { transform: scale(.97); }
.card button.tts-btn.speaking { animation: ttsPulse 1s ease-in-out infinite; }
@keyframes ttsPulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.1); } }
.card .tts-voices { text-align: left; font-size: .85em; white-space: pre-line; }
/* Image occlusion: setupImageOcclusion below sizes the container to
   the image as displayed; the image and the mask canvas then fill
   that box exactly, stacked. The container and canvas ids and the
   toggle button id are the names occlusion templates (this app's
   built-in and imported ones alike) use, so those selectors are
   retained for template compatibility; the layout rules are written
   for this app. The max-height is only a pre-script fallback:
   setupImageOcclusion caps the image to the study card's height so
   the mask toggle and Back Extra stay in view (#214), and that cap
   is the tighter of the two. */
.card #image-occlusion-container { position: relative; margin-inline: auto; max-height: calc(100dvh - 24px); }
.card #image-occlusion-container img,
.card #image-occlusion-canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
/* The occlusion image is sized and masked by setupImageOcclusion;
   the plate above never applies to it. */
.card #image-occlusion-container img { max-width: none; max-height: none; border-radius: 0; box-shadow: none; filter: none; background: transparent; }
/* min-height keeps the mask toggle a comfortable touch target. */
.card button#toggle { margin: .6em auto; padding: .5em 1.1em; min-height: 44px; font: inherit; font-size: .85em; color: inherit; background: transparent; border: 1px solid #8889; border-radius: 999px; cursor: pointer; }
.card .math-display { display: block; overflow-x: auto; overflow-y: hidden; padding: .2em 0; }
.card .math-error { color: #c00; white-space: pre-wrap; }
.card .io-missing { padding: 18px 14px; border: 1px dashed #8889; border-radius: 10px; font-size: .85em; opacity: .8; }
.card .missing-media { display: block; margin: .5em auto; padding: 14px; border: 1px dashed #8889; border-radius: 10px; font-size: .85em; line-height: 1.45; opacity: .85; }
`;

const OVERRIDES_LIGHT = `.card { background: transparent !important; }`;
const OVERRIDES_DARK = `.card { background: transparent !important; color: #ececf1 !important; }
.card a { color: #7fb0ff; }`;

const mediaUrls = new Map<string, string>();

async function mediaUrl(name: string): Promise<string | undefined> {
  const cached = mediaUrls.get(name);
  if (cached) return cached;
  if (!col.mediaNames.has(name)) return undefined;
  const blob = await col.getMedia(name);
  if (!blob) return undefined;
  const url = URL.createObjectURL(blob);
  mediaUrls.set(name, url);
  return url;
}

/**
 * Placeholder for card media that is not stored on this device (#327).
 * Media is local-only by design, so a deck synced from another device
 * arrives with image/audio references whose files stayed behind; a
 * broken-image icon or a dead audio control explains none of that.
 * Built with DOM APIs and textContent: the file name comes from card
 * HTML and must never be parsed as markup.
 */
export function missingMediaPlaceholder(kind: string, name: string): HTMLElement {
  const note = document.createElement('span');
  note.className = 'missing-media';
  note.setAttribute('role', 'note');
  note.textContent =
    `${kind} not on this device: ${name}. Images, audio and fonts do not sync — ` +
    'they stay on the device that imported them. To bring this file here, ' +
    'export the deck from that device and import the package on this one.';
  return note;
}

const installedFontFaces = new Set<string>();

/**
 * Installs a deck's bundled fonts (#281). @font-face does not take
 * effect inside the shadow root (the reason KaTeX faces are hoisted in
 * math.ts), so each rule from the note-type CSS — or a template <style>
 * block, which sanitize() strips from the card HTML — is rewritten to
 * the stored media's blob URL and registered once on the document.
 * rewriteFontFace drops remote/data sources and reserved family names,
 * so a deck font can neither fetch anything nor restyle the app
 * chrome. A font that is not on this device is simply not installed;
 * the card falls back, and a later render retries.
 */
async function installFontFaces(texts: string[]): Promise<void> {
  for (const block of texts.flatMap(fontFaceBlocks)) {
    const resolved = new Map<string, string>();
    await Promise.all(
      cssMediaNames(block).map(async (name) => {
        const url = await mediaUrl(name);
        if (url) resolved.set(name, url);
      }),
    );
    const rewritten = rewriteFontFace(block, (name) => resolved.get(name));
    if (!rewritten || installedFontFaces.has(rewritten)) continue;
    installedFontFaces.add(rewritten);
    const style = document.createElement('style');
    style.dataset.deckFont = '';
    style.textContent = rewritten;
    document.head.appendChild(style);
  }
}

function soundTags(html: string, withControls: boolean): string {
  return html.replace(
    /\[sound:([^\]]+)\]/g,
    (_m, f: string) =>
      `<audio${withControls ? ' controls' : ''} preload="none" src="${f.replace(/"/g, '&quot;')}"></audio>`,
  );
}

export function sanitize(html: string, opts?: { audioControls?: boolean }): string {
  return DOMPurify.sanitize(soundTags(html, opts?.audioControls !== false), {
    ADD_TAGS: ['audio', 'source', 'details', 'summary', 'ruby', 'rb', 'rt'],
    ADD_ATTR: ['controls', 'preload', 'data-cloze', 'data-typeans', 'data-tts', 'data-tts-voices', 'target'],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'style', 'link', 'meta'],
  });
}


type MaskRole = 'active' | 'inactive' | 'highlight';

interface MaskShape {
  role: MaskRole;
  type: string;
  left: number;
  top: number;
  angle: number;
  width: number;
  height: number;
  rx: number;
  ry: number;
  points: { x: number; y: number }[];
  text: string;
  scale: number;
  fontSize: number;
  fill?: string;
  occludeInactive: boolean;
}

function maskShapes(card: HTMLElement): MaskShape[] {
  const shapes: MaskShape[] = [];
  card.querySelectorAll('div.cloze[data-shape], div.cloze-inactive[data-shape], div.cloze-highlight[data-shape]').forEach((el) => {
    const d = (el as HTMLElement).dataset;
    const type = d.shape ?? '';
    if (type !== 'rect' && type !== 'ellipse' && type !== 'polygon' && type !== 'text') return;
    const n = (v: string | undefined) => {
      const parsed = Number(v);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    shapes.push({
      role: el.classList.contains('cloze-highlight') ? 'highlight' : el.classList.contains('cloze-inactive') ? 'inactive' : 'active',
      type,
      left: n(d.left),
      top: n(d.top),
      // Stored as ten-thousandths of a full turn, as in Anki.
      angle: ((n(d.angle) % 10000) / 10000) * 360,
      width: n(d.width),
      height: n(d.height),
      rx: n(d.rx),
      ry: n(d.ry),
      points: (d.points ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .map((pair) => {
          const [x, y] = pair.split(',');
          return { x: n(x), y: n(y) };
        }),
      text: d.text ?? '',
      scale: n(d.scale) || 1,
      fontSize: n(d.fontSize),
      fill: d.fill || undefined,
      occludeInactive: d.occludeinactive === '1',
    });
  });
  return shapes;
}

function drawMask(ctx: CanvasRenderingContext2D, shape: MaskShape, w: number, h: number, fill: string, border: string, borderWidth: number) {
  const left = shape.left * w;
  const top = shape.top * h;
  ctx.fillStyle = fill;
  ctx.strokeStyle = border;
  ctx.lineWidth = borderWidth;
  const rotate = () => {
    if (!shape.angle) return false;
    ctx.save();
    ctx.translate(left, top);
    ctx.rotate((shape.angle * Math.PI) / 180);
    ctx.translate(-left, -top);
    return true;
  };
  if (shape.type === 'rect') {
    const rotated = rotate();
    ctx.fillRect(left, top, shape.width * w, shape.height * h);
    if (borderWidth) ctx.strokeRect(left, top, shape.width * w, shape.height * h);
    if (rotated) ctx.restore();
  } else if (shape.type === 'ellipse') {
    const rotated = rotate();
    ctx.beginPath();
    ctx.ellipse(left + shape.rx * w, top + shape.ry * h, shape.rx * w, shape.ry * h, 0, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    if (borderWidth) ctx.stroke();
    if (rotated) ctx.restore();
  } else if (shape.type === 'polygon' && shape.points.length) {
    // Points are image fractions; left/top is the bounding-box origin,
    // so the polygon is offset by the difference, as in Anki.
    const minX = Math.min(...shape.points.map((p) => p.x));
    const minY = Math.min(...shape.points.map((p) => p.y));
    ctx.save();
    ctx.translate((shape.left - minX) * w, (shape.top - minY) * h);
    ctx.beginPath();
    shape.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x * w, p.y * h) : ctx.lineTo(p.x * w, p.y * h)));
    ctx.closePath();
    ctx.fill();
    if (borderWidth) ctx.stroke();
    ctx.restore();
  } else if (shape.type === 'text' && shape.text) {
    const rotated = rotate();
    // Anki stores fs normalized by image height (Text.toNormal), so
    // the displayed size is fs * displayed height, times shape scale.
    const fontSize = (shape.fontSize ? shape.fontSize * h : 40 * (h / 1000)) * shape.scale;
    ctx.font = `${fontSize}px Arial, sans-serif`;
    ctx.textBaseline = 'top';
    const lines = shape.text.split('\n');
    const lineHeight = fontSize * 1.2;
    const textWidth = Math.max(...lines.map((line) => ctx.measureText(line).width));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(left, top, textWidth + 10, lines.length * lineHeight + 10);
    ctx.fillStyle = shape.fill ?? '#000000';
    lines.forEach((line, i) => ctx.fillText(line, left + 5, top + 5 + i * lineHeight));
    if (rotated) ctx.restore();
  }
}

/**
 * Space kept below the occlusion image inside a height-constrained
 * card (the study screen), in card layout units: the mask-toggle
 * block (44px button plus its .6em margins at the stock 20px card
 * font, about 68px) and one line of Back Extra (about 30px), so both
 * are visible without scrolling inside the card and a longer Back
 * Extra starts in view, making the scroll obvious (#214). Reserved
 * on the question side too, even though the controls only render on
 * the answer side, so the image never shrinks when the card flips
 * (the question host is the shorter of the two: the flip hint and
 * Listen button sit below it only).
 */
export const OCCLUSION_ANSWER_RESERVE = 98;

/**
 * Height cap for the occlusion image. Anki caps it at 95vh, which is
 * taller than this app's fixed-height study card, so a typical
 * diagram pushed the mask toggle and Back Extra below the card's fold.
 * When the card sits in a height-constrained scroller (`hostHeight`
 * given, in card layout units), the image also fits the host minus
 * what sits above it (`above`: card top padding plus the Header)
 * and the answer-controls reserve. Without a constrained host (the
 * editor preview, which scrolls with the page) only the viewport
 * cap applies. The 80px floor keeps a very short window's image
 * recognisable; the mask toggle may then need a scroll, which no cap
 * can avoid once the card itself is that short.
 */
export function occlusionMaxHeight(viewportHeight: number, hostHeight: number | undefined, above: number): number {
  const viewportCap = Math.max(160, viewportHeight * 0.95 - 40);
  if (!hostHeight) return viewportCap;
  return Math.min(viewportCap, Math.max(80, hostHeight - above - OCCLUSION_ANSWER_RESERVE));
}

/**
 * Height taken up above the occlusion image inside the card: the
 * card's top padding plus every preceding sibling of the container
 * and of each ancestor up to the card. The built-in template puts
 * the Header outside the stage section that wraps the container, so
 * counting only the container's own siblings would miss it and the
 * image cap would push the answer controls below the fold (#214).
 * Imported templates that place the Header beside the container are
 * counted the same way. Hidden siblings (the cloze shape divs) and
 * empty ones (the error slot) contribute nothing.
 */
export function occlusionAboveHeight(card: HTMLElement, container: HTMLElement): number {
  let above = parseFloat(getComputedStyle(card).paddingTop) || 0;
  for (let node: HTMLElement | null = container; node && node !== card; node = node.parentElement) {
    for (let el = node.previousElementSibling; el; el = el.previousElementSibling) {
      const siblingStyle = getComputedStyle(el);
      if (siblingStyle.display === 'none') continue;
      above +=
        ((el as HTMLElement).offsetHeight || 0) +
        (parseFloat(siblingStyle.marginTop) || 0) +
        (parseFloat(siblingStyle.marginBottom) || 0);
    }
  }
  return above;
}

/**
 * Whether a rendered card image is large enough for the plate in
 * BASE_CSS (#263). Small inline images (icons, glyphs, flags in a
 * sentence) keep the template's exact presentation; a wide banner or
 * a tall diagram both count.
 */
export function isLargeCardImage(width: number, height: number): boolean {
  return (width >= 120 && height >= 48) || height >= 120;
}

function isTransparentColour(colour: string): boolean {
  return colour === '' || colour === 'transparent' || /^rgba\(0, 0, 0, 0\)$/.test(colour);
}

/**
 * Whether the app plate may be applied to this image (#263). A
 * template that styles its own images — a filter, radius, shadow, or
 * background on the image, or a coloured panel around it — has
 * already decided how the image should sit on the card, so it is
 * left alone. The occlusion image is managed by
 * setupImageOcclusion and never plated. Checked from computed style
 * before the class is added, when only note-type CSS and inline
 * styles can have styled the image (BASE_CSS sets none of these
 * properties on a plain img).
 */
export function shouldPlateCardImage(img: HTMLImageElement, card: HTMLElement): boolean {
  if (img.closest('#image-occlusion-container')) return false;
  if (!isLargeCardImage(img.clientWidth, img.clientHeight)) return false;
  const style = getComputedStyle(img);
  // Browsers report unset filter/shadow as 'none'; jsdom reports
  // '' and 'currentcolor none'.
  const shadow = style.boxShadow;
  if ((style.filter && style.filter !== 'none') || (shadow && shadow !== 'none' && !shadow.endsWith(' none'))) return false;
  if (!isTransparentColour(style.backgroundColor)) return false;
  if ((parseFloat(style.borderTopLeftRadius) || 0) > 0) return false;
  for (let node = img.parentElement; node && node !== card; node = node.parentElement) {
    if (!isTransparentColour(getComputedStyle(node).backgroundColor)) return false;
  }
  return true;
}

/**
 * Adds the plate class to large, template-unstyled card images once
 * each has loaded and its rendered size is known (media arrives by
 * blob-URL swap after first render). Returns a cleanup function.
 */
function setupCardImages(card: HTMLElement): () => void {
  const cleanups: (() => void)[] = [];
  card.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
    const apply = () => {
      // Once plated, computed style carries the plate's own filter
      // and shadow, so the template-styled check would read its own
      // work; only the size can un-plate it (rotation, resize).
      if (img.classList.contains('app-card-image')) {
        if (!isLargeCardImage(img.clientWidth, img.clientHeight)) img.classList.remove('app-card-image');
      } else if (shouldPlateCardImage(img, card)) {
        img.classList.add('app-card-image');
      }
    };
    if (img.complete && img.naturalWidth) apply();
    else {
      img.addEventListener('load', apply);
      cleanups.push(() => img.removeEventListener('load', apply));
    }
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(apply);
      observer.observe(img);
      cleanups.push(() => observer.disconnect());
    }
  });
  return () => cleanups.forEach((fn) => fn());
}

/**
 * Draws image-occlusion masks over the card image, as Anki's reviewer
 * does (anki.imageOcclusion.setup): active masks in the active colour,
 * inactive masks covered only in Hide All mode, the answer side's
 * active mask revealed with a highlight outline, and a mask-toggle
 * button on the answer side when inactive masks are covered. Card
 * scripts are stripped, so this runs here instead. Returns a cleanup
 * function, or undefined when the card has no occlusion container.
 */
function setupImageOcclusion(card: HTMLElement, host: HTMLElement): (() => void) | undefined {
  const container = card.querySelector<HTMLElement>('#image-occlusion-container');
  if (!container) return undefined;
  const img = container.querySelector<HTMLImageElement>('img');
  if (!img) {
    const note = document.createElement('div');
    note.className = 'io-missing';
    note.textContent =
      "This note has no image, so its masks cannot be shown. Choose an image in the editor.";
    container.appendChild(note);
    const toggle = card.querySelector<HTMLButtonElement>('button#toggle');
    if (toggle) toggle.style.display = 'none';
    return undefined;
  }
  let canvas = container.querySelector<HTMLCanvasElement>('#image-occlusion-canvas');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'image-occlusion-canvas';
    container.appendChild(canvas);
  }
  const shapes = maskShapes(card);
  let masksHidden = false;
  let lastWidth = 0;
  let lastHostHeight = 0;
  let missingShown = false;
  // Media is local-only, so a synced note's image may not be on this
  // device. Say so instead of collapsing to a blank gap with no masks.
  const showMissing = () => {
    if (missingShown) return;
    missingShown = true;
    img.style.display = 'none';
    canvas!.style.display = 'none';
    container.style.width = '';
    container.style.height = '';
    const note = document.createElement('div');
    note.className = 'io-missing';
    note.textContent =
      "This note's image is not on this device, so its masks cannot be shown. Images do not sync; import the package here or choose the image again in the editor.";
    container.appendChild(note);
    const toggle = card.querySelector<HTMLButtonElement>('button#toggle');
    if (toggle) toggle.style.display = 'none';
  };
  const initialSrc = img.getAttribute('src') ?? '';
  if (!initialSrc) showMissing();
  else if (!/^(https?:|data:|blob:)/i.test(initialSrc)) {
    let mediaName = initialSrc;
    try {
      mediaName = decodeURIComponent(initialSrc);
    } catch {
      // Bare % in an imported filename; try the raw name.
    }
    if (!col.mediaNames.has(mediaName)) showMissing();
    else {
      // Listed but the blob is gone (storage eviction): the media
      // swap will find nothing, so explain instead of blanking.
      void col
        .getMedia(mediaName)
        .then((blob) => {
          if (!blob) showMissing();
        })
        .catch(() => showMissing());
    }
  }

  const draw = () => {
    if (!img.naturalWidth || !img.naturalHeight) return;
    const cardStyle = getComputedStyle(card);
    const available =
      card.clientWidth - parseFloat(cardStyle.paddingLeft) - parseFloat(cardStyle.paddingRight);
    if (available <= 0) return;
    // In the study screen the host is the card's fixed-height
    // scroller; cap the image to it so the answer controls stay in
    // view (#214). Elsewhere (editor preview) the host grows with
    // the content and only the viewport cap applies. The card is
    // zoomed by the font-size setting, so convert the host height
    // into card layout units.
    const hostOverflow = getComputedStyle(host).overflowY;
    const zoom = parseFloat((cardStyle as CSSStyleDeclaration & { zoom?: string }).zoom ?? '') || 1;
    const hostHeight =
      (hostOverflow === 'auto' || hostOverflow === 'scroll') && host.clientHeight > 0
        ? host.clientHeight / zoom
        : undefined;
    const above = occlusionAboveHeight(card, container);
    const maxHeight = occlusionMaxHeight(window.innerHeight, hostHeight, above);
    const ratio = Math.min(available / img.naturalWidth, maxHeight / img.naturalHeight);
    const width = Math.floor(img.naturalWidth * ratio);
    const height = Math.floor(img.naturalHeight * ratio);
    container.style.width = `${width}px`;
    container.style.height = `${height}px`;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas!.width = Math.round(width * dpr);
    canvas!.height = Math.round(height * dpr);
    const ctx = canvas!.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    const style = getComputedStyle(canvas!);
    const colour = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
    const border = (name: string, fallbackWidth: number, fallbackColour: string) => {
      const parts = colour(name, '').split(/\s+/).filter(Boolean);
      const parsed = parseFloat(parts[0]);
      return { width: Number.isFinite(parsed) ? parsed : fallbackWidth, colour: parts[1] ?? fallbackColour };
    };
    const activeBorder = border('--active-shape-border', 1, '#3a3a3a');
    const inactiveBorder = border('--inactive-shape-border', 1, '#3a3a3a');
    const highlightBorder = border('--highlight-shape-border', 2, '#c0392b');
    // Anki's draw order: active, then inactive, then highlight, so
    // the answer outline is never covered by an overlapping mask.
    const ordered = [
      ...shapes.filter((shape) => shape.role === 'active'),
      ...shapes.filter((shape) => shape.role === 'inactive'),
      ...shapes.filter((shape) => shape.role === 'highlight'),
    ];
    for (const shape of ordered) {
      if (masksHidden && shape.type !== 'text') continue;
      if (shape.role === 'active') {
        drawMask(ctx, shape, width, height, colour('--active-shape-color', '#ef7d7d'), activeBorder.colour, activeBorder.width);
      } else if (shape.role === 'inactive' && shape.occludeInactive) {
        drawMask(ctx, shape, width, height, shape.fill ?? colour('--inactive-shape-color', '#f9d976'), inactiveBorder.colour, inactiveBorder.width);
      } else if (shape.role === 'highlight') {
        drawMask(ctx, shape, width, height, colour('--highlight-shape-color', 'rgba(192, 57, 43, 0)'), highlightBorder.colour, highlightBorder.width);
      }
    }
    lastWidth = available;
    lastHostHeight = host.clientHeight;
  };

  const onLoad = () => draw();
  const onError = () => {
    // The initial relative filename 404s before the media swap; only
    // a failed blob/data/http source means the image is really absent.
    if (/^(https?:|data:|blob:)/i.test(img.getAttribute('src') ?? '')) showMissing();
  };
  img.addEventListener('load', onLoad);
  img.addEventListener('error', onError);
  if (img.complete) draw();

  const toggle = card.querySelector<HTMLButtonElement>('button#toggle');
  let onKeyDown: ((e: KeyboardEvent) => void) | undefined;
  if (toggle) {
    if (shapes.some((shape) => shape.occludeInactive)) {
      const flip = () => {
        masksHidden = !masksHidden;
        draw();
      };
      toggle.addEventListener('pointerdown', (e) => e.stopPropagation());
      toggle.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        flip();
      });
      // Anki's reviewer toggles masks with the M key.
      onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'M' && toggle.style.display !== 'none') flip();
      };
      window.addEventListener('keydown', onKeyDown);
    } else {
      toggle.style.display = 'none';
    }
  }

  const observer =
    typeof ResizeObserver === 'undefined'
      ? undefined
      : new ResizeObserver(() => {
    const cardStyle = getComputedStyle(card);
    const available = card.clientWidth - parseFloat(cardStyle.paddingLeft) - parseFloat(cardStyle.paddingRight);
          // Height matters as well as width now: rotating the phone
          // or resizing the window changes the host height the image
          // is capped to, even at the same width.
          if (Math.abs(available - lastWidth) > 1 || Math.abs(host.clientHeight - lastHostHeight) > 1) draw();
        });
  observer?.observe(host);
  return () => {
    img.removeEventListener('load', onLoad);
    img.removeEventListener('error', onError);
    if (onKeyDown) window.removeEventListener('keydown', onKeyDown);
    observer?.disconnect();
  };
}

/**
 * Plays audio elements one after another, in the order given (#345
 * part 2): a side can hold several recordings — an original plus an
 * added take — and the plain rule is field order, each starting when
 * the previous ends, as Anki plays a side's audio queue. Starting a
 * new sequence pauses whatever the old one was playing and stops its
 * queue from advancing, so Listen tapped again, or flipping to a side
 * whose audio autoplays, never overlaps two clips. A clip that fails
 * to load is skipped, not a dead end for the rest.
 */
let audioSequence = 0;
let sequencePlaying: HTMLAudioElement | null = null;
const sequenceDoneListeners = new Set<() => void>();

function finishAudioSequence(): void {
  sequencePlaying = null;
  const listeners = [...sequenceDoneListeners];
  sequenceDoneListeners.clear();
  for (const listener of listeners) listener();
}

/**
 * Calls `listener` once the current audio queue finishes — every
 * clip ended, skipped, or superseded by a new queue. Template speech
 * waits on this instead of one element's `ended`, which never fires
 * for a clip the queue skips (missing media, rejected play()).
 * Returns an unsubscribe function.
 */
export function whenAudioSequenceDone(listener: () => void): () => void {
  sequenceDoneListeners.add(listener);
  return () => sequenceDoneListeners.delete(listener);
}

/**
 * Stops the current audio queue outright (#350): the sequence is
 * superseded, so a clip paused from outside — silencing card audio
 * to record, say — cannot advance the queue when its pending play()
 * rejects, and a late `ended` cannot start the next clip either.
 * Queue-done listeners fire, as for a superseding queue.
 */
export function stopAudioSequence(): void {
  audioSequence++;
  if (sequencePlaying && !sequencePlaying.paused) sequencePlaying.pause();
  finishAudioSequence();
}

export function playAudioSequence(audios: HTMLAudioElement[]): void {
  const sequence = ++audioSequence;
  // Silence the old queue before starting the new one: pausing only
  // the tracked element is not enough if a clip was started outside
  // a sequence (native controls), so pause the incoming list too.
  if (sequencePlaying && !sequencePlaying.paused) sequencePlaying.pause();
  for (const audio of audios) if (!audio.paused) audio.pause();
  sequencePlaying = null;
  const playAt = (index: number) => {
    if (sequence !== audioSequence) return;
    if (index >= audios.length) {
      finishAudioSequence();
      return;
    }
    const audio = audios[index];
    if (!audio.isConnected) {
      playAt(index + 1);
      return;
    }
    let advanced = false;
    const advance = () => {
      if (advanced) return;
      advanced = true;
      audio.removeEventListener('ended', advance);
      audio.removeEventListener('error', advance);
      // A superseded queue never advances — not on `ended`, not on
      // the rejection an external pause causes (#350) — and never
      // clears the tracking of the queue that replaced it.
      if (sequence !== audioSequence) return;
      if (sequencePlaying === audio) sequencePlaying = null;
      playAt(index + 1);
    };
    audio.addEventListener('ended', advance);
    audio.addEventListener('error', advance);
    sequencePlaying = audio;
    audio.currentTime = 0;
    const p = audio.play();
    // A rejected play() (autoplay policy, unsupported codec) skips
    // to the next clip, but only if the element is not in fact
    // playing: a rejection can also land for a clip that started.
    if (p && typeof p.catch === 'function')
      p.catch(() => {
        if (audio.paused) advance();
      });
  };
  playAt(0);
}

/**
 * Audio elements on a rendered card face that playback should use:
 * every recording in field order except ones the template hides on
 * purpose (spoiler or day/night variants). Only hiding inside the
 * card counts — the study screen hides the whole back face outside
 * the shadow root, and its audio still plays when flipped to.
 */
export function audiosOnFace(host: HTMLElement | undefined): HTMLAudioElement[] {
  if (!host?.shadowRoot) return [];
  return [...host.shadowRoot.querySelectorAll('audio')].filter((audio) => {
    for (let node: Element | null = audio; node; node = node.parentElement) {
      if ((node as HTMLElement).hidden) return false;
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  });
}

/** Renders card HTML in a shadow root so note type CSS cannot leak into the app. */
export function CardView(props: {
  html: string;
  css: string;
  className?: string;
  autoplay?: boolean;
  /**
   * Whether [sound:] tags render a native audio control. True everywhere
   * except the study card, where the Listen button is the only control.
   */
  audioControls?: boolean;
  /**
   * Type-in-the-answer input for a `{{type:…}}` slot in the HTML. Only
   * the study screen passes this; previews render no box, as in Anki.
   * The input element is created here with DOM APIs, never from card
   * HTML: sanitize() forbids `input`, so imported cards cannot inject
   * their own fields.
   */
  typeAnswer?: {
    value: string;
    disabled?: boolean;
    onInput: (value: string) => void;
    onSubmit: () => void;
  };
  /**
   * Speech requests for the `{{tts …}}` slots in the HTML, indexed by
   * each slot's `data-tts`. Slots without a spec (or on a browser with
   * no speech synthesis) are removed rather than shown dead.
   */
  tts?: TtsSpec[];
  /**
   * Checked at the moment autoplay would start, not when the card
   * renders: the study screen uses it to keep card audio out of a
   * practice recording that began after the card appeared.
   */
  autoplayGate?: () => boolean;
  /**
   * Called when a template speaker button is tapped, before speech.
   * Returning false vetoes the speech (the study screen does this
   * while a practice recording is live).
   */
  onTtsTap?: () => boolean | void;
}) {
  const host = useRef<HTMLDivElement>(null);
  // Latest type-answer props for the input's listeners, so typing (which
  // re-renders the study screen) never rebuilds the shadow DOM and the
  // input keeps focus and caret.
  const typeAnswerRef = useRef(props.typeAnswer);
  typeAnswerRef.current = props.typeAnswer;
  const autoplayGateRef = useRef(props.autoplayGate);
  autoplayGateRef.current = props.autoplayGate;
  const onTtsTapRef = useRef(props.onTtsTap);
  onTtsTapRef.current = props.onTtsTap;
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const root = el.shadowRoot ?? el.attachShadow({ mode: 'open' });
    const dark = isDark();
    // Build the shadow DOM with DOM APIs, never innerHTML, for the style
    // element: note-type CSS is untrusted (imported .apkg decks, the
    // user-editable CSS field), and interpolating it into an innerHTML
    // template let a `</style>` sequence break out into HTML that never
    // passed through sanitize() (stored XSS). A text node cannot close the
    // <style> element; sanitizeCss() is a second layer that neutralises
    // `</style` sequences in the CSS string itself. The card HTML path
    // below is unchanged: it still goes through sanitize().
    root.replaceChildren();
    const style = document.createElement('style');
    style.textContent = `${BASE_CSS}\n${sanitizeCss(props.css)}\n${dark ? OVERRIDES_DARK : OVERRIDES_LIGHT}`;
    root.appendChild(style);
    const card = document.createElement('div');
    card.className = `card ${dark ? 'nightMode night_mode' : ''} ${props.className ?? ''}`;
    card.innerHTML = sanitize(props.html, { audioControls: props.audioControls });
    root.appendChild(card);
    void installFontFaces([props.css, props.html]).catch(() => undefined);
    let cancelled = false;
    // LaTeX (#41): typesets \(...\)/\[...\] in the sanitized DOM;
    // a no-op (and no KaTeX download) when the card has no math. The
    // dark-mode contrast guard below runs again afterwards only when
    // the card actually has math, because typesetting replaces the
    // math text with new elements a template could colour directly
    // (e.g. a .katex rule); a non-math card's DOM does not change, so
    // it does not pay for a second guard walk.
    const mathPresent = hasMath(card.textContent ?? '');
    void renderMath(card, root)
      .then(() => {
        if (dark && mathPresent && !cancelled) guardCardContrast(card, el);
      })
      .catch(() => undefined);
    const cleanupOcclusion = setupImageOcclusion(card, el);
    const cleanupCardImages = setupCardImages(card);
    const slot = card.querySelector('.typeans-slot');
    if (slot && typeAnswerRef.current) {
      const input = document.createElement('input');
      input.id = 'typeans';
      input.type = 'text';
      input.className = 'typeans-input';
      input.value = typeAnswerRef.current.value;
      input.disabled = !!typeAnswerRef.current.disabled;
      input.setAttribute('aria-label', 'Type your answer');
      input.autocomplete = 'off';
      input.autocapitalize = 'off';
      input.spellcheck = false;
      input.enterKeyHint = 'done';
      input.addEventListener('input', () => typeAnswerRef.current?.onInput(input.value));
      input.addEventListener('keydown', (e) => {
        // Enter confirming an IME composition commits the candidate; it
        // must not reveal the answer.
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          typeAnswerRef.current?.onSubmit();
        }
      });
      slot.replaceWith(input);
      if (!input.disabled) input.focus({ preventScroll: true });
    }
    // Text-to-speech slots become speaker buttons, created with DOM
    // APIs like the type-answer input: card HTML never supplies the
    // button or the spoken text. Without speech synthesis the slot is
    // removed, so the card shows no dead control.
    card.querySelectorAll('.tts-slot').forEach((slotEl) => {
      const spec = props.tts?.[Number(slotEl.getAttribute('data-tts'))];
      if (!spec || !ttsAvailable()) {
        slotEl.remove();
        return;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tts-btn';
      button.setAttribute('aria-label', spec.lang ? `Listen (${spec.lang})` : 'Listen');
      // Speaker path: Feather Icons volume-2 (MIT, Cole Bemis), the
      // same literal as `speaker` in components.tsx; see
      // THIRD_PARTY_NOTICES.md ("Icons").
      button.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H2v6h4l5 4V5zM15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
      button.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (onTtsTapRef.current?.() === false) return;
        button.classList.add('speaking');
        const stop = () => {
          button.classList.remove('speaking');
        };
        if (!speakTts([spec], stop)) stop();
      });
      button.addEventListener('pointerdown', (e) => e.stopPropagation());
      slotEl.replaceWith(button);
    });
    card.querySelectorAll('.tts-voices-slot').forEach((slotEl) => {
      const list = document.createElement('div');
      list.className = 'tts-voices';
      const fill = () => {
        const voices = availableVoices();
        list.textContent = voices.length
          ? voices.map((v) => `${v.name} (${v.lang.replace(/-/g, '_')})`).join('\n')
          : 'No text-to-speech voices are available in this browser.';
      };
      fill();
      // Chrome reports voices asynchronously; refill when they arrive,
      // unless this card has already been replaced.
      if (!availableVoices().length) onVoicesReady(() => list.isConnected && fill());
      slotEl.replaceWith(list);
    });
    root.querySelectorAll('a[href]').forEach((a) => {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    });
    // Dark mode (#262): the dark overrides force the card root's colour
    // light, but a colour set on a descendant by note-type CSS or an
    // inline style beats inheritance, so an imported template designed
    // for a white card rendered near-black text on the near-black
    // surface. The guard adjusts only text that fails WCAG AA against
    // its effective background; nightMode-aware templates and dark text
    // on an ancestor's light panel already pass and are left exactly
    // as made, as are spoilers a template hides on purpose.
    // Light mode is the surface imported templates were designed for,
    // so it is not guarded.
    if (dark) guardCardContrast(card, el);
    const media = root.querySelectorAll<
      HTMLImageElement | HTMLAudioElement | HTMLVideoElement | HTMLSourceElement
    >('img[src], audio[src], video[src], source[src]');
    const faceAudios: HTMLAudioElement[] = [];
    // A template may hide media on purpose (spoiler/hint images,
    // day/night variants). Replacing a hidden element with a visible
    // placeholder would reveal what the template withheld, so hidden
    // media stays hidden. Only ancestors inside the card count: the
    // study screen hides the whole back face outside the shadow root,
    // and its media still needs the placeholder when flipped to.
    const hiddenInCard = (el: Element): boolean => {
      for (let node: Element | null = el; node && node !== card; node = node.parentElement) {
        if ((node as HTMLElement).hidden) return true;
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return true;
      }
      return false;
    };
    media.forEach((m) => {
      const src = (m.getAttribute('src') ?? '').trim();
      if (!src || /^(https?:|data:|blob:|\/\/)/i.test(src)) return;
      let name = src;
      try {
        name = decodeURIComponent(src);
      } catch {
        // Bare % in an imported filename; try the raw name.
      }
      const settle = (url: string | undefined) => {
        if (cancelled) return;
        if (url) {
          m.setAttribute('src', url);
          return;
        }
        // Not stored here (#327): explain instead of leaving a broken
        // image or dead audio control. The occlusion image already
        // gets its own explanation from setupImageOcclusion. A
        // <source> is replaced through its player/picture element,
        // once, and only when no sibling source can play instead.
        if (m.closest('#image-occlusion-container')) return;
        const target =
          m instanceof HTMLSourceElement ? m.parentElement : m;
        if (!target || !target.isConnected || hiddenInCard(target)) return;
        if (m instanceof HTMLSourceElement) {
          const siblings = [...target.querySelectorAll('source[src]')].filter((o) => o !== m);
          const fallback = siblings.some((o) => {
            const other = (o.getAttribute('src') ?? '').trim();
            if (/^(https?:|data:|blob:|\/\/)/i.test(other)) return true;
            try {
              return col.mediaNames.has(decodeURIComponent(other));
            } catch {
              return col.mediaNames.has(other);
            }
          });
          if (fallback) return;
        }
        const kind =
          target instanceof HTMLImageElement || target instanceof HTMLPictureElement
            ? 'Image'
            : target instanceof HTMLVideoElement
              ? 'Video'
              : 'Audio';
        target.replaceWith(missingMediaPlaceholder(kind, name));
      };
      // A storage read failure lands in the same placeholder as a
      // genuinely absent file; either way the file cannot play here,
      // and the rejection must not go unhandled.
      void mediaUrl(name).then(settle, () => settle(undefined));
      if (m instanceof HTMLAudioElement && !hiddenInCard(m)) faceAudios.push(m);
    });
    if (props.autoplay && faceAudios.length) {
      const attempt = (retriesLeft: number) => {
        // A missing recording has been replaced by its placeholder by
        // now; playing a detached element would fetch the raw file
        // name relative to the page for nothing. The sequence skips
        // detached elements, so one missing take does not silence
        // the recordings that are on this device.
        if (cancelled || !faceAudios.some((a) => a.isConnected)) return;
        if (autoplayGateRef.current && !autoplayGateRef.current()) {
          // The gate is usually a practice recording in its final
          // flush after a flip; retry briefly instead of silently
          // eating this side's audio. A recording still running after
          // the retries keeps its silence.
          if (retriesLeft > 0) setTimeout(() => attempt(retriesLeft - 1), 300);
          return;
        }
        playAudioSequence(faceAudios);
      };
      setTimeout(() => attempt(3), 50);
    }
    return () => {
      cancelled = true;
      cleanupOcclusion?.();
      cleanupCardImages();
    };
  }, [props.html, props.css, props.className, props.autoplay, props.audioControls, props.tts]);
  // Keep the live input in step without rebuilding the shadow DOM:
  // clearing between cards, and disabling + blurring on reveal so the
  // 1-4 grading keys reach the study screen instead of the hidden box.
  const typeValue = props.typeAnswer?.value;
  const typeDisabled = props.typeAnswer?.disabled;
  const typeWasDisabled = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    const input = host.current?.shadowRoot?.querySelector<HTMLInputElement>('input#typeans');
    if (!input) return;
    if (typeValue !== undefined && input.value !== typeValue) input.value = typeValue;
    input.disabled = !!typeDisabled;
    if (typeDisabled) input.blur();
    // Re-enabled for the next card: when its HTML is identical to the
    // last card's, the shadow DOM is not rebuilt, so refocus here or
    // keyboard typing goes nowhere until a tap/click.
    else if (typeWasDisabled.current) input.focus({ preventScroll: true });
    typeWasDisabled.current = !!typeDisabled;
  }, [typeValue, typeDisabled]);
  return <div ref={host} class="card-host" />;
}

/**
 * Plays the audio on the given face of the card again, every
 * recording on that face in field order. `face` 0 is the front, 1
 * the back; the study card renders both faces, so the caller picks
 * the visible one.
 */
export function replayAudio(container: HTMLElement | null, face = 0): boolean {
  const hosts = container?.querySelectorAll('.card-host');
  const host = hosts?.[face] as HTMLElement | undefined;
  const audios = audiosOnFace(host);
  if (!audios.length) return false;
  playAudioSequence(audios);
  return true;
}
