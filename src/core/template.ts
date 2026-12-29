import type { Notetype } from './types';
import { parseOcclusionShape, type OcclusionShape } from './imageOcclusion';

/**
 * Cloze deletions, including deletions nested inside other deletions
 * (Anki 2.1.56+; the inner deletion lies entirely within the outer
 * one, with no partial overlaps). A deletion is
 * `{{cN::content}}` or `{{cN::content::hint}}`; the first `::` at a
 * deletion's own nesting level starts its hint, and a hint is plain
 * text up to the closing `}}`, as before nesting was supported.
 *
 * Parsing is a stack scan, not a regex, so nesting balances. Markup
 * that never closes is not a deletion: its opener (and hint marker,
 * if any) stays as literal text, while well-formed deletions inside
 * it still parse. A stray `}}` or `::` outside a deletion is literal
 * text. Nesting deeper than the cap is treated as literal text
 * rather than recursed into; Anki itself supports only a few levels.
 */
type ClozeNode =
  | { t: 'text'; v: string }
  | { t: 'cloze'; num: number; children: ClozeNode[]; hint?: string };

const CLOZE_OPEN_RE = /\{\{c(\d+)::/y;
const MAX_CLOZE_DEPTH = 100;

interface ClozeFrame {
  /** Cloze number, or null for the root frame. */
  num: number | null;
  /** The literal opener, kept so unclosed markup can be restored. */
  opener: string;
  children: ClozeNode[];
  /** Set once the frame's `::` hint marker has been seen. */
  hintStart?: number;
}

function parseCloze(text: string): ClozeNode[] {
  const root: ClozeFrame = { num: null, opener: '', children: [] };
  const frames: ClozeFrame[] = [root];
  const top = () => frames[frames.length - 1];
  let textStart = 0;
  const flushText = (end: number) => {
    if (end > textStart) top().children.push({ t: 'text', v: text.slice(textStart, end) });
  };
  const closeFrame = (hint: string | undefined) => {
    const frame = frames.pop()!;
    top().children.push({ t: 'cloze', num: frame.num!, children: frame.children, hint });
  };

  let i = 0;
  // Openers past the depth cap are literal text; this counts them so
  // their `::` and `}}` do not act on the real frames around them.
  let literalDepth = 0;
  while (i < text.length) {
    const frame = top();
    if (frame.hintStart !== undefined) {
      // A hint is plain text up to the closing `}}`.
      const end = text.indexOf('}}', i);
      if (end === -1) break;
      const hint = text.slice(frame.hintStart, end);
      i = end + 2;
      textStart = i;
      closeFrame(hint);
      continue;
    }
    CLOZE_OPEN_RE.lastIndex = i;
    const open = CLOZE_OPEN_RE.exec(text);
    if (open) {
      if (literalDepth === 0 && frames.length <= MAX_CLOZE_DEPTH) {
        flushText(i);
        frames.push({ num: Number(open[1]), opener: open[0], children: [] });
        textStart = i + open[0].length;
      } else {
        literalDepth++;
      }
      i += open[0].length;
      continue;
    }
    if (literalDepth > 0 && text.startsWith('}}', i)) {
      literalDepth--;
      i += 2;
      continue;
    }
    if (frame.num !== null && text.startsWith('}}', i)) {
      flushText(i);
      i += 2;
      textStart = i;
      closeFrame(undefined);
      continue;
    }
    if (literalDepth === 0 && frame.num !== null && text.startsWith('::', i)) {
      flushText(i);
      frame.hintStart = i + 2;
      i += 2;
      continue;
    }
    i++;
  }
  // Whatever is still open at the end never closed: restore its
  // opener (and hint marker) as literal text around its children.
  const frame = top();
  if (frame.hintStart !== undefined) {
    frame.children.push({ t: 'text', v: `::${text.slice(frame.hintStart)}` });
  } else {
    flushText(text.length);
  }
  while (frames.length > 1) {
    const unclosed = frames.pop()!;
    top().children.push({ t: 'text', v: unclosed.opener }, ...unclosed.children);
  }
  return root.children;
}

/** Deletion contents with all cloze markers and hints removed. */
function flattenCloze(nodes: ClozeNode[]): string {
  return nodes.map((n) => (n.t === 'text' ? n.v : flattenCloze(n.children))).join('');
}

export function clozeNumbers(text: string): number[] {
  const set = new Set<number>();
  const walk = (nodes: ClozeNode[]) => {
    for (const n of nodes) {
      if (n.t === 'cloze') {
        // c0 is an image-occlusion annotation, never a card (Anki
        // excludes ordinal 0 from card generation).
        if (n.num > 0) set.add(n.num);
        walk(n.children);
      }
    }
  };
  walk(parseCloze(text));
  return [...set].sort((a, b) => a - b);
}

/**
 * An image-occlusion shape as Anki renders it (rslib cloze.rs
 * render_image_occlusion): an empty div carrying the shape in data
 * attributes, classed by role. The question side's active mask and
 * c0 annotations are `cloze`, other masks `cloze-inactive`, and the
 * answer side's active mask `cloze-highlight` (revealed, outlined).
 * The card view draws these over the image; values are attribute-
 * escaped here because shape fields come from imported notes.
 */
function renderOcclusionShape(shape: OcclusionShape, question: boolean, active: boolean): string {
  const cls = (question && active) || shape.ordinal === 0 ? 'cloze' : active ? 'cloze-highlight' : 'cloze-inactive';
  const attrs: [string, string][] = [['data-ordinal', String(shape.ordinal)]];
  if (['rect', 'ellipse', 'polygon', 'text'].includes(shape.type)) attrs.push(['data-shape', shape.type]);
  attrs.push(['data-left', String(shape.left)], ['data-top', String(shape.top)]);
  if (shape.angle) attrs.push(['data-angle', String(Math.round((shape.angle / 360) * 10000))]);
  if (shape.fill) attrs.push(['data-fill', shape.fill]);
  if (shape.type === 'rect') {
    if (shape.width) attrs.push(['data-width', String(shape.width)]);
    if (shape.height) attrs.push(['data-height', String(shape.height)]);
  } else if (shape.type === 'ellipse') {
    if (shape.rx) attrs.push(['data-rx', String(shape.rx)]);
    if (shape.ry) attrs.push(['data-ry', String(shape.ry)]);
  } else if (shape.type === 'polygon') {
    if (shape.points?.length) attrs.push(['data-points', shape.points.map((p) => `${p.x},${p.y}`).join(' ')]);
  } else {
    if (shape.text) attrs.push(['data-text', shape.text]);
    if (shape.scale) attrs.push(['data-scale', String(shape.scale)]);
    if (shape.fontSize) attrs.push(['data-font-size', String(shape.fontSize)]);
  }
  if (shape.occludeInactive) attrs.push(['data-occludeInactive', '1']);
  const rendered = attrs.map(([k, v]) => `${k}="${escapeAttr(v)}"`).join(' ');
  return `<div class="${cls}" ${rendered}></div>`;
}

/**
 * Renders cloze deletions for card number `n`. The active deletion
 * hides (question) or highlights (answer) everything inside it,
 * nested deletions included; an inactive deletion shows its contents,
 * so an active deletion nested inside it still hides or highlights.
 * Image-occlusion shapes render as mask divs instead of text.
 */
export function renderCloze(text: string, n: number, question: boolean): string {
  const render = (nodes: ClozeNode[]): string =>
    nodes
      .map((node) => {
        if (node.t === 'text') return node.v;
        const content = flattenCloze(node.children);
        if (content.startsWith('image-occlusion:')) {
          const shape = parseOcclusionShape(node.num, content.slice('image-occlusion:'.length));
          if (shape) return renderOcclusionShape(shape, question, node.num === n);
        }
        if (node.num !== n) return render(node.children);
        if (question) {
          const content = flattenCloze(node.children);
          return `<span class="cloze" data-cloze="${escapeAttr(content)}">[${node.hint ? escapeHtml(node.hint) : '...'}]</span>`;
        }
        return `<span class="cloze">${render(node.children)}</span>`;
      })
      .join('');
  return render(parseCloze(text));
}

function codePoint(n: number): string | undefined {
  return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : undefined;
}

export function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (m, hex: string) => codePoint(parseInt(hex, 16)) ?? m)
    .replace(/&#(\d+);/g, (m, dec: string) => codePoint(Number(dec)) ?? m)
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Named entities `previewText` decodes, as `name:glyph` pairs: the
 * Latin-1 set language decks carry (`&eacute;`, `&ntilde;`), Greek
 * letters, and common punctuation and symbols. `stripHtml` decodes
 * only a handful, which is fine for search text but leaves the rest
 * showing raw in a preview. An entity outside this table stays
 * literal rather than guessed at.
 */
const PREVIEW_ENTITIES: Record<string, string> = Object.fromEntries(
  (
    'amp:& lt:< gt:> quot:" apos:\' nbsp:\u00a0 iexcl:¡ cent:¢ pound:£ curren:¤ yen:¥ brvbar:¦ sect:§ uml:¨ ' +
    'copy:© ordf:ª laquo:« not:¬ shy:\u00ad reg:® macr:¯ deg:° plusmn:± sup2:² sup3:³ acute:´ micro:µ para:¶ ' +
    'middot:· cedil:¸ sup1:¹ ordm:º raquo:» frac14:¼ frac12:½ frac34:¾ iquest:¿ Agrave:À Aacute:Á Acirc:Â ' +
    'Atilde:Ã Auml:Ä Aring:Å AElig:Æ Ccedil:Ç Egrave:È Eacute:É Ecirc:Ê Euml:Ë Igrave:Ì Iacute:Í Icirc:Î ' +
    'Iuml:Ï ETH:Ð Ntilde:Ñ Ograve:Ò Oacute:Ó Ocirc:Ô Otilde:Õ Ouml:Ö times:× Oslash:Ø Ugrave:Ù Uacute:Ú ' +
    'Ucirc:Û Uuml:Ü Yacute:Ý THORN:Þ szlig:ß agrave:à aacute:á acirc:â atilde:ã auml:ä aring:å aelig:æ ' +
    'ccedil:ç egrave:è eacute:é ecirc:ê euml:ë igrave:ì iacute:í icirc:î iuml:ï eth:ð ntilde:ñ ograve:ò ' +
    'oacute:ó ocirc:ô otilde:õ ouml:ö divide:÷ oslash:ø ugrave:ù uacute:ú ucirc:û uuml:ü yacute:ý thorn:þ ' +
    'yuml:ÿ OElig:Œ oelig:œ Scaron:Š scaron:š Yuml:Ÿ fnof:ƒ circ:ˆ tilde:˜ Alpha:Α Beta:Β Gamma:Γ Delta:Δ ' +
    'Epsilon:Ε Zeta:Ζ Eta:Η Theta:Θ Iota:Ι Kappa:Κ Lambda:Λ Mu:Μ Nu:Ν Xi:Ξ Omicron:Ο Pi:Π Rho:Ρ Sigma:Σ ' +
    'Tau:Τ Upsilon:Υ Phi:Φ Chi:Χ Psi:Ψ Omega:Ω alpha:α beta:β gamma:γ delta:δ epsilon:ε zeta:ζ eta:η ' +
    'theta:θ iota:ι kappa:κ lambda:λ mu:μ nu:ν xi:ξ omicron:ο pi:π rho:ρ sigmaf:ς sigma:σ tau:τ upsilon:υ ' +
    'phi:φ chi:χ psi:ψ omega:ω ensp:\u2002 emsp:\u2003 thinsp:\u2009 zwnj:\u200c zwj:\u200d lrm:\u200e rlm:\u200f ndash:– mdash:— lsquo:‘ ' +
    'rsquo:’ sbquo:‚ ldquo:“ rdquo:” bdquo:„ dagger:† Dagger:‡ bull:• hellip:… permil:‰ prime:′ Prime:″ ' +
    'lsaquo:‹ rsaquo:› oline:‾ frasl:⁄ euro:€ larr:← uarr:↑ rarr:→ darr:↓ harr:↔ crarr:↵ forall:∀ exist:∃ ' +
    'empty:∅ nabla:∇ isin:∈ notin:∉ ni:∋ prod:∏ sum:∑ minus:− lowast:∗ radic:√ prop:∝ infin:∞ ang:∠ and:∧ ' +
    'or:∨ cap:∩ cup:∪ int:∫ there4:∴ sim:∼ cong:≅ asymp:≈ ne:≠ equiv:≡ le:≤ ge:≥ perp:⊥ sdot:⋅ check:✓ ' +
    'cross:✗ star:☆'
  )
    .split(' ')
    .map((pair) => {
      const i = pair.indexOf(':');
      return [pair.slice(0, i), pair.slice(i + 1)] as [string, string];
    }),
);

/**
 * One-line plain text for a card or field preview (Browse rows, deck
 * "Up next"): markup a reader would never see on the card must not
 * show raw here either. `[sound:file.mp3]`, `[anki:tts]` blocks and
 * rendered text-to-speech slots become `(audio)`; images become
 * `(image)`, or `(image: alt text)` when the tag carries alt text;
 * audio/video elements become `(audio)`/`(video)`. Cloze markers and
 * hints drop, keeping the deletion contents; image-occlusion masks
 * drop entirely (the image tag beside them still shows). Entities
 * decode in a single pass, so `&amp;eacute;` stays the literal
 * `&eacute;` the card displays. Whitespace collapses to one line.
 *
 * Block-level and structural elements (divs, paragraphs, headings,
 * list items, table cells, a hint's `<summary>` beside the hinted
 * content, ruby readings, …) leave a separator behind, so adjacent
 * template fragments do not run together: a hint preview reads
 * "Show Español caballo", not "Show Españolcaballo". Inline
 * formatting leaves none, so a word split by `<b>`/`<span>`/`<sub>`
 * markup stays one word.
 *
 * This is display-only. Search and sorting keep using `stripHtml`,
 * so searching a media filename still finds its card exactly as
 * before.
 */
export function previewText(html: string): string {
  const media = html
    // A rendered {{tts …}} slot and a raw [anki:tts] block are both
    // speech with no visible text; the block's inner text is spoken,
    // not displayed, so it does not enter the preview either.
    .replace(/<span class="tts-slot"[^>]*><\/span>/g, ' (audio) ')
    .replace(/\[anki:tts[^\]]*\][\s\S]*?\[\/anki:tts\]/gi, ' (audio) ')
    .replace(/\[anki:tts[^\]]*\]/gi, ' (audio) ')
    .replace(/\[\/anki:tts\]/gi, ' ')
    .replace(/\[sound:[^\]]*\]/gi, ' (audio) ')
    .replace(/<(audio|video)\b[^>]*>[\s\S]*?<\/\1>/gi, (_m, tag: string) => ` (${tag.toLowerCase()}) `)
    .replace(/<(audio|video)\b[^>]*\/?>/gi, (_m, tag: string) => ` (${tag.toLowerCase()}) `)
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const alt = /(?:^|\s)alt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
      const text = (alt?.[1] ?? alt?.[2] ?? alt?.[3] ?? '').trim();
      return text ? ` (image: ${text}) ` : ' (image) ';
    });
  const unclozed = (() => {
    const walk = (nodes: ClozeNode[]): string =>
      nodes
        .map((node) => {
          if (node.t === 'text') return node.v;
          if (flattenCloze(node.children).startsWith('image-occlusion:')) return '';
          return walk(node.children);
        })
        .join('');
    return walk(parseCloze(media));
  })();
  const text = unclozed
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    // Separators at block/structural boundaries (opening and closing
    // alike; the collapse below merges runs). Inline tags fall
    // through to the plain strip, keeping split words whole.
    .replace(
      /<\/?(?:address|article|aside|blockquote|br|button|caption|dd|details|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|label|legend|li|main|nav|ol|option|p|pre|rp|rt|section|select|summary|table|tbody|td|textarea|tfoot|th|thead|tr|ul)\b[^>]*>/gi,
      ' ',
    )
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (m, name: string) => {
      if (name.startsWith('#')) {
        const n = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return n === 0 ? '\ufffd' : (codePoint(n) ?? m);
      }
      return PREVIEW_ENTITIES[name] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
  // The separator spaces should not strand punctuation that followed
  // the element or media reference: "caballo (audio) .", "( hola )".
  return text
    .replace(/ ([.,;:!?%…])/g, '$1')
    .replace(/([(\[{]) /g, '$1')
    .replace(/ ([)\]}])/g, '$1');
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}

/** Plain text (as in this project's anki.db) to field HTML. */
export function textToHtml(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br>');
}

export interface RenderContext {
  fields: Record<string, string>;
  tags: string[];
  deck: string;
  cardName: string;
  /** Cloze number (1-based) for cloze notetypes. */
  clozeOrd?: number;
  frontSide?: string;
  /**
   * Collects the card's `{{type:…}}` comparison, if any. Anki allows
   * one typing comparison per card; later `type:` tags render empty.
   */
  onTypeAnswer?: (spec: TypeAnswerSpec) => void;
  /** Renderer-internal: a question-side `type:` tag already claimed the slot. */
  typeAnswerClaimed?: boolean;
  /**
   * Collects a `{{tts …:Field}}` (or `[anki:tts]…[/anki:tts]`) speech
   * request and returns its index, which the rendered slot carries in
   * `data-tts` so the UI can wire the button to the right text. The
   * spoken text itself never enters the card HTML.
   */
  onTts?: (spec: TtsSpec) => number;
}

/** A text-to-speech request found while rendering a card. */
export interface TtsSpec {
  /** Plain text to speak: HTML, media tags, and cloze markers removed. */
  text: string;
  /** BCP 47 language tag (`en-US`), or '' for the browser default. */
  lang: string;
  /** Preferred voice names, in order (matched case-insensitively). */
  voices: string[];
  /** Speech rate multiplier (`speed=`), when the template sets one. */
  speed?: number;
}

/**
 * Placeholder a `{{tts …:Field}}` tag renders as. The card view replaces
 * it with a speaker button when speech synthesis is available and
 * removes it otherwise, so unsupported browsers see no dead control.
 */
export function ttsSlot(index: number): string {
  return `<span class="tts-slot" data-tts="${index}"></span>`;
}

/** Placeholder `{{tts-voices:}}` renders as; the card view lists voices. */
export const TTS_VOICES_SLOT = '<span class="tts-voices-slot" data-tts-voices="1"></span>';

/** A `{{type:Field}}` comparison found while rendering a card. */
export interface TypeAnswerSpec {
  /** Field the template compares against, as written in the template. */
  field: string;
  /** Raw expected value (field HTML, or the cloze text for type:cloze:). */
  expected: string;
  /** False for `type:nc:` — diacritics/combining marks are ignored. */
  combining: boolean;
  /** True for `type:ci:` — case is ignored. */
  ignoreCase: boolean;
}

/**
 * Placeholder a `{{type:…}}` tag renders as. The study screen replaces
 * it with the answer input on the question side and with the comparison
 * on the answer side; previews leave it empty, as Anki's preview does.
 */
export const TYPEANS_SLOT = '<span class="typeans-slot" data-typeans="1"></span>';

/**
 * The text a `{{type:cloze:Field}}` comparison expects: the contents of
 * every deletion for this card's cloze number, hints dropped. Identical
 * deletions collapse to one entry; differing ones join with ", " so the
 * user separates multiple answers with a comma, as in Anki.
 */
function extractClozeForTyping(text: string, clozeOrd: number): string {
  const parts: string[] = [];
  // An active deletion nested inside another active deletion is part
  // of the outer one's text, not a separate answer; an active
  // deletion nested inside an inactive one is this card's answer.
  const walk = (nodes: ClozeNode[]) => {
    for (const n of nodes) {
      if (n.t !== 'cloze') continue;
      if (n.num === clozeOrd) parts.push(flattenCloze(n.children));
      else walk(n.children);
    }
  };
  walk(parseCloze(text));
  if (!parts.length) return '';
  if (parts.every((p) => p === parts[0])) return parts[0];
  return parts.join(', ');
}

/** `en_US` / `zh-Hans-CN` to the BCP 47 tag speech synthesis expects. */
function normalizeLang(raw: string): string {
  return raw
    .split(/[_-]/)
    .filter(Boolean)
    .map((part, i) =>
      i === 0 ? part.toLowerCase() : part.length === 2 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1).toLowerCase(),
    )
    .join('-');
}

/**
 * Parses the arguments of a `tts` filter, Anki's syntax:
 * `tts <locale> [voices=A,B] [speed=0.8]`. The locale is required in
 * Anki; a bare `tts` is accepted here and speaks in the browser's
 * default voice. Unknown arguments are ignored, as other Anki clients
 * ignore options their engine does not support.
 */
function parseTtsArgs(args: string): Omit<TtsSpec, 'text'> {
  let lang = '';
  let voices: string[] = [];
  let speed: number | undefined;
  for (const arg of args.trim().split(/\s+/).filter(Boolean)) {
    const eq = arg.indexOf('=');
    if (eq > 0) {
      const key = arg.slice(0, eq).toLowerCase();
      const value = arg.slice(eq + 1);
      if (key === 'voices') voices = value.split(',').map((v) => v.trim()).filter(Boolean);
      else if (key === 'speed') {
        const n = Number(value);
        if (Number.isFinite(n) && n > 0) speed = n;
      }
    } else if (!lang) {
      lang = normalizeLang(arg);
    }
  }
  return { lang, voices, speed };
}

/** Plain text for speech: markup, media tags, and cloze markers removed. */
function ttsText(html: string): string {
  const withoutMedia = flattenCloze(
    parseCloze(html.replace(/\[sound:[^\]]+\]/gi, ' ').replace(/\[\/?anki:tts[^\]]*\]/gi, ' ')),
  );
  return stripHtml(withoutMedia).replace(/\s+/g, ' ').trim();
}

type Node =
  | { t: 'text'; v: string }
  | { t: 'var'; name: string; filters: string[] }
  | { t: 'section'; name: string; inverted: boolean; children: Node[] };

function parse(tpl: string): Node[] {
  const root: Node[] = [];
  const stack: { name: string; children: Node[] }[] = [{ name: '', children: root }];
  const re = /\{\{([\s\S]+?)\}\}/g;
  let last = 0;
  for (const m of tpl.matchAll(re)) {
    const top = stack[stack.length - 1].children;
    if (m.index! > last) top.push({ t: 'text', v: tpl.slice(last, m.index) });
    last = m.index! + m[0].length;
    const tag = m[1].trim();
    if (tag.startsWith('#') || tag.startsWith('^')) {
      const node: Node = { t: 'section', name: tag.slice(1).trim(), inverted: tag[0] === '^', children: [] };
      top.push(node);
      stack.push({ name: node.name, children: node.children });
    } else if (tag.startsWith('/')) {
      if (stack.length > 1) stack.pop();
    } else if (tag.startsWith('!')) {
      // comment
    } else {
      const parts = tag.split(':');
      const name = parts.pop()!.trim();
      top.push({ t: 'var', name, filters: parts.map((p) => p.trim().toLowerCase()) });
    }
  }
  if (last < tpl.length) stack[stack.length - 1].children.push({ t: 'text', v: tpl.slice(last) });
  return root;
}

function fieldValue(name: string, ctx: RenderContext): string | undefined {
  switch (name) {
    case 'FrontSide':
      return ctx.frontSide ?? '';
    case 'Tags':
      return ctx.tags.join(' ');
    case 'Deck':
      return ctx.deck;
    case 'Subdeck':
      return ctx.deck.split('::').pop() ?? '';
    case 'Card':
      return ctx.cardName;
    case 'CardFlag':
      return '';
  }
  if (name in ctx.fields) return ctx.fields[name];
  const lower = name.toLowerCase();
  for (const k of Object.keys(ctx.fields)) if (k.toLowerCase() === lower) return ctx.fields[k];
  return undefined;
}

function nonEmpty(name: string, ctx: RenderContext): boolean {
  if (/^c\d+$/.test(name) && ctx.clozeOrd !== undefined) return Number(name.slice(1)) === ctx.clozeOrd;
  const v = fieldValue(name, ctx);
  return !!v && stripHtml(v).trim().length > 0;
}

function renderNodes(nodes: Node[], ctx: RenderContext, question: boolean): string {
  let out = '';
  for (const n of nodes) {
    if (n.t === 'text') out += n.v;
    else if (n.t === 'section') {
      if (nonEmpty(n.name, ctx) !== n.inverted) out += renderNodes(n.children, ctx, question);
    } else {
      // {{tts-voices:}} lists the device's voices; it names no field.
      if (n.filters[0] === 'tts-voices') {
        out += TTS_VOICES_SLOT;
        continue;
      }
      let v = fieldValue(n.name, ctx);
      if (v === undefined) {
        out += n.filters.length ? '' : `<span class="missing">{{${escapeHtml(n.name)}}}</span>`;
        continue;
      }
      // {{type:Field}}, with optional nc / ci / cloze modifiers in any
      // order ({{type:nc:ci:Field}}, {{type:cloze:Text}}). Renders the
      // slot the study screen fills; the expected value travels in the
      // spec, never in the question HTML.
      if (n.filters[0] === 'type' && n.filters.slice(1).every((f) => f === 'nc' || f === 'ci' || f === 'cloze')) {
        if (question && ctx.typeAnswerClaimed) continue;
        if (question) ctx.typeAnswerClaimed = true;
        ctx.onTypeAnswer?.({
          field: n.name,
          expected: n.filters.includes('cloze') ? extractClozeForTyping(v, ctx.clozeOrd ?? 1) : v,
          combining: !n.filters.includes('nc'),
          ignoreCase: n.filters.includes('ci'),
        });
        out += TYPEANS_SLOT;
        continue;
      }
      // {{tts <locale> [voices=…] [speed=…]:Field}}, optionally with
      // cloze-only (speak only this card's deletions) or cloze (speak
      // the sentence with deletions filled in) after it. Renders the
      // slot the card view turns into a speaker button; an empty field
      // renders nothing, as there is nothing to speak.
      if (n.filters[0] === 'tts' || /^tts\s/.test(n.filters[0] ?? '')) {
        const rest = n.filters.slice(1);
        const ruby = rest.find((f) => f === 'furigana' || f === 'kanji' || f === 'kana');
        const spoken = rest.includes('cloze-only')
          ? ttsText(extractClozeForTyping(v, ctx.clozeOrd ?? 1))
          : ttsText(
              rest.includes('cloze')
                ? renderCloze(v, ctx.clozeOrd ?? 1, false)
                : ruby
                  ? furigana(v, ruby === 'furigana' ? 'kana' : ruby)
                  : v,
            );
        if (spoken) {
          const spec: TtsSpec = { text: spoken, ...parseTtsArgs(n.filters[0].slice(3)) };
          out += ttsSlot(ctx.onTts?.(spec) ?? -1);
        }
        continue;
      }
      for (const f of [...n.filters].reverse()) {
        if (f === 'cloze') v = renderCloze(v, ctx.clozeOrd ?? 1, question);
        else if (f === 'text') v = escapeHtml(stripHtml(v));
        else if (f === 'type' || f === 'cloze-only' || f.startsWith('tts')) v = '';
        else if (f === 'hint') {
          v = v
            ? `<details class="hint"><summary>Show ${escapeHtml(n.name)}</summary>${v}</details>`
            : '';
        } else if (f === 'furigana' || f === 'kanji' || f === 'kana') {
          v = furigana(v, f);
        }
      }
      out += v;
    }
  }
  return out;
}

function furigana(v: string, mode: string): string {
  return v.replace(/ ?([^ >]+?)\[(.+?)\]/g, (_m, base: string, reading: string) =>
    mode === 'kanji' ? base : mode === 'kana' ? reading : `<ruby><rb>${base}</rb><rt>${reading}</rt></ruby>`,
  );
}

const cache = new Map<string, Node[]>();
function compiled(tpl: string): Node[] {
  let n = cache.get(tpl);
  if (!n) {
    n = parse(tpl);
    if (cache.size > 200) cache.clear();
    cache.set(tpl, n);
  }
  return n;
}

export function renderTemplate(tpl: string, ctx: RenderContext, question: boolean): string {
  ctx.typeAnswerClaimed = false;
  const html = renderNodes(compiled(tpl), ctx, question);
  // [anki:tts lang=en_US]…[/anki:tts] speaks everything inside the
  // tags, static text and field replacements alike (Anki 2.1.50+). It
  // is resolved after field rendering, so the inner HTML is already
  // final; the block itself renders as the same speaker-button slot.
  return html.replace(/\[anki:tts([^\]]*)\]([\s\S]*?)\[\/anki:tts\]/gi, (_all, attrs: string, inner: string) => {
    const text = ttsText(inner);
    if (!text) return '';
    const args = attrs.replace(/\blang=/gi, '').trim();
    const spec: TtsSpec = { text, ...parseTtsArgs(args) };
    return ttsSlot(ctx.onTts?.(spec) ?? -1);
  });
}

// Exact names fieldValue() resolves itself, shadowing any same-named field.
const SPECIAL_NAMES = new Set(['FrontSide', 'Tags', 'Deck', 'Subdeck', 'Card', 'CardFlag']);

/**
 * Which field a template tag name resolves to, mirroring renderer
 * resolution (fieldValue/nonEmpty), or undefined when it resolves to no
 * field: exact special names ({{Tags}}, {{FrontSide}}, ...) and cloze
 * sections ({{#c1}}) never resolve to a field, even a same-named one.
 * Every other name matches a field exactly first, then the first
 * case-insensitive match in field order, so {{extra}} refers to the field
 * Extra unless a field literally named extra exists.
 */
function resolveFieldName(name: string, fields: string[], section: boolean): string | undefined {
  if (SPECIAL_NAMES.has(name)) return undefined;
  if (section && /^c\d+$/.test(name)) return undefined;
  if (fields.includes(name)) return name;
  const lower = name.toLowerCase();
  return fields.find((f) => f.toLowerCase() === lower);
}

/**
 * Removes every reference to `field` from a template, preserving all other
 * text byte-for-byte. Variable tags (with any filters, e.g. {{hint:Field}})
 * are dropped. A {{#Field}} section can never render once the field is
 * gone, so the whole section is dropped; a {{^Field}} section always
 * renders, so it is unwrapped and its children kept. Which tags count as
 * references follows resolveFieldName against `fields` (the note type's
 * field list, defaulting to just `field`).
 */
export function stripFieldReferences(tpl: string, field: string, fields: string[] = [field]): string {
  const frames: { name: string; stripped: boolean; drop: boolean }[] = [{ name: '', stripped: false, drop: false }];
  const dropping = () => frames.some((f) => f.drop);
  const refersToField = (name: string, section: boolean) => resolveFieldName(name, fields, section) === field;
  let out = '';
  let last = 0;
  for (const m of tpl.matchAll(/\{\{([\s\S]+?)\}\}/g)) {
    if (!dropping()) out += tpl.slice(last, m.index);
    last = m.index! + m[0].length;
    const tag = m[1].trim();
    if (tag.startsWith('#') || tag.startsWith('^')) {
      const name = tag.slice(1).trim();
      const stripped = refersToField(name, true);
      if (!stripped && !dropping()) out += m[0];
      frames.push({ name, stripped, drop: stripped && tag[0] === '#' });
    } else if (tag.startsWith('/')) {
      const frame = frames.length > 1 ? frames.pop()! : undefined;
      if (!dropping() && (!frame || !frame.stripped)) out += m[0];
    } else if (!dropping() && (tag.startsWith('!') || !refersToField(tag.split(':').pop()!.trim(), false))) {
      out += m[0];
    }
  }
  if (!dropping()) out += tpl.slice(last);
  return out;
}

/**
 * Rewrites every reference to the field `oldName` in a template to
 * `newName`, preserving all other text byte-for-byte (filters, section
 * markers, and spacing inside tags included). Which tags count as
 * references follows resolveFieldName against `fields` (the note type's
 * field list before the rename): case-variant references such as
 * {{extra}} are rewritten when renaming Extra, while exact special names
 * ({{Tags}}) and cloze sections ({{#c1}}) are left alone even when a
 * same-named field is renamed. Comment tags are never rewritten.
 */
export function renameFieldReferences(tpl: string, fields: string[], oldName: string, newName: string): string {
  return tpl.replace(/\{\{([\s\S]+?)\}\}/g, (whole, inner: string) => {
    const tag = inner.trim();
    if (tag.startsWith('!')) return whole;
    let prefix: string;
    let name: string;
    let suffix: string;
    let section = false;
    if (tag.startsWith('#') || tag.startsWith('^') || tag.startsWith('/')) {
      section = true;
      const m = inner.match(/^(\s*[#^/]\s*)([\s\S]*?)(\s*)$/)!;
      [, prefix, name, suffix] = m;
    } else {
      // Variable tag: the name is the last colon-separated segment, after
      // any filters (mirrors parse()).
      const cut = inner.lastIndexOf(':');
      const m = inner.slice(cut + 1).match(/^(\s*)([\s\S]*?)(\s*)$/)!;
      prefix = inner.slice(0, cut + 1) + m[1];
      name = m[2];
      suffix = m[3];
    }
    if (resolveFieldName(name, fields, section) !== oldName) return whole;
    return `{{${prefix}${newName}${suffix}}}`;
  });
}

export function fieldMap(nt: Notetype, values: string[]): Record<string, string> {
  const fields: Record<string, string> = {};
  nt.fields.forEach((f, i) => (fields[f] = values[i] ?? ''));
  return fields;
}

export interface RenderedCard {
  question: string;
  answer: string;
  /** The card's `{{type:…}}` comparison, when either template has one. */
  typeAnswer?: TypeAnswerSpec;
  /** True when the winning `type:` tag rendered on the question side. */
  typeAnswerInQuestion?: boolean;
  /**
   * Every `{{tts …}}` request on the card, in render order. Slots in
   * the question/answer HTML carry their index into this list. A slot
   * carried into the answer via {{FrontSide}} keeps its question-side
   * index, so it can be replayed there without autoplaying again.
   */
  tts: TtsSpec[];
  /** Indices into `tts` that rendered on the question side. */
  questionTts: number[];
  /** Indices into `tts` that rendered on the answer side itself. */
  answerTts: number[];
}

export function renderCard(
  nt: Notetype,
  values: string[],
  ord: number,
  extras: { tags: string[]; deck: string },
): RenderedCard {
  const tpl = nt.kind === 'cloze' ? nt.templates[0] : nt.templates[ord] ?? nt.templates[0];
  let typeAnswer: TypeAnswerSpec | undefined;
  let typeAnswerInQuestion = false;
  let inQuestion = true;
  const tts: TtsSpec[] = [];
  const questionTts: number[] = [];
  const answerTts: number[] = [];
  const ctx: RenderContext = {
    fields: fieldMap(nt, values),
    tags: extras.tags,
    deck: extras.deck,
    cardName: nt.kind === 'cloze' ? `Cloze ${ord + 1}` : tpl.name,
    clozeOrd: nt.kind === 'cloze' ? ord + 1 : undefined,
    // First type: tag wins: the question side's, or the answer side's
    // when the question has none.
    onTypeAnswer: (spec) => {
      if (!typeAnswer) {
        typeAnswer = spec;
        typeAnswerInQuestion = inQuestion;
      }
    },
    onTts: (spec) => {
      const index = tts.push(spec) - 1;
      (inQuestion ? questionTts : answerTts).push(index);
      return index;
    },
  };
  const question = renderTemplate(tpl.qfmt, ctx, true);
  inQuestion = false;
  const answer = renderTemplate(tpl.afmt, { ...ctx, frontSide: question }, false);
  return { question, answer, typeAnswer, typeAnswerInQuestion, tts, questionTts, answerTts };
}

/** Which card ordinals a note should have. */
export function cardOrdinals(nt: Notetype, values: string[]): number[] {
  if (nt.kind === 'cloze') {
    const fields = fieldMap(nt, values);
    const clozeFields = [...nt.templates[0].qfmt.matchAll(/\{\{[^}]*cloze:([^}]+)\}\}/g)].map((m) => m[1].trim());
    const nums = new Set<number>();
    for (const f of clozeFields.length ? clozeFields : nt.fields) {
      for (const n of clozeNumbers(fields[f] ?? '')) nums.add(n);
    }
    return [...nums].sort((a, b) => a - b).map((n) => n - 1);
  }
  const ords: number[] = [];
  const empty = nt.fields.map(() => '');
  nt.templates.forEach((_t, i) => {
    const ctx = { tags: [], deck: '' };
    const rendered = renderCard(nt, values, i, ctx);
    const filled = stripHtml(rendered.question).replace(/\s+/g, '');
    const blankRendered = renderCard(nt, empty, i, ctx);
    const blank = stripHtml(blankRendered.question).replace(/\s+/g, '');
    // A {{type:Field}} slot renders identically filled or blank (the
    // expected value must not leak into the question), so a non-empty
    // expected field also generates the card — but only when the tag
    // actually rendered on the question side, not when it sits in a
    // false conditional or only in the answer template.
    const typed = rendered.typeAnswerInQuestion
      ? stripHtml(rendered.typeAnswer?.expected ?? '').trim()
      : '';
    // A {{tts …:Field}} slot likewise renders identically filled or
    // blank (the spoken text stays out of the HTML), so a question-side
    // speech request with text also generates the card.
    const spoken = rendered.questionTts.length > blankRendered.questionTts.length;
    if ((filled && filled !== blank) || typed || spoken) ords.push(i);
  });
  return ords;
}
