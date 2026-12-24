// LaTeX rendering for card content (#41), matching Anki's MathJax
// delimiters: \(...\) inline and \[...\] display. Dollar delimiters
// are not math in Anki and stay literal here too. Anki's legacy
// [latex]/[$]/[$$] forms run a local TeX install on desktop and
// generate images; this app renders them best-effort through the
// same engine instead (see the spec comment on #41).
//
// KaTeX (MIT) is loaded lazily: cards without a math delimiter never
// download or parse it. The chunk and its woff2 fonts are precached
// by the service worker, so math works offline.

export interface MathSpan {
  /** Index of the opening delimiter in the scanned text. */
  start: number;
  /** Index just past the closing delimiter. */
  end: number;
  /** TeX source between the delimiters (legacy forms unwrapped). */
  tex: string;
  display: boolean;
  /** The full matched text, delimiters included (error fallback). */
  raw: string;
}

const DELIMITERS: { open: string; close: string; display: boolean; legacy?: boolean }[] = [
  { open: '\\(', close: '\\)', display: false },
  { open: '\\[', close: '\\]', display: true },
  { open: '[$$]', close: '[/$$]', display: true },
  { open: '[$]', close: '[/$]', display: false },
  { open: '[latex]', close: '[/latex]', display: true, legacy: true },
];

// Cheap pre-check so non-math cards never load KaTeX.
const MATH_HINT = /\\\(|\\\[|\[\$\$?\]|\[latex\]/;

export function hasMath(text: string): boolean {
  return MATH_HINT.test(text);
}

/** Unwrap a [latex] body: math/displaymath environments set the mode. */
function unwrapLatex(body: string): { tex: string; display: boolean } {
  const trimmed = body.trim();
  const math = /^\\begin\{math\}([\s\S]*)\\end\{math\}$/.exec(trimmed);
  if (math) return { tex: math[1], display: false };
  const display = /^\\begin\{displaymath\}([\s\S]*)\\end\{displaymath\}$/.exec(trimmed);
  if (display) return { tex: display[1], display: true };
  return { tex: trimmed, display: true };
}

/**
 * Find math spans in plain text. An opener with no closer (or with
 * only whitespace between) is literal text, as is anything the
 * caller separated with the \0 sentinel (block/skipped elements).
 */
export function findMath(text: string): MathSpan[] {
  const spans: MathSpan[] = [];
  // Delimiters whose closer is known absent from some index on, so a
  // card full of unclosed openers stays linear instead of quadratic.
  const noCloserFrom = new Map<string, number>();
  let i = 0;
  while (i < text.length) {
    let best: { at: number; delim: (typeof DELIMITERS)[number] } | null = null;
    for (const delim of DELIMITERS) {
      const at = text.indexOf(delim.open, i);
      if (at !== -1 && (best === null || at < best.at)) best = { at, delim };
    }
    if (!best) break;
    const { at, delim } = best;
    const bodyStart = at + delim.open.length;
    const exhausted = noCloserFrom.get(delim.close);
    const closeAt =
      exhausted !== undefined && bodyStart >= exhausted
        ? -1
        : text.indexOf(delim.close, bodyStart);
    if (closeAt === -1) noCloserFrom.set(delim.close, bodyStart);
    const body = closeAt === -1 ? '' : text.slice(bodyStart, closeAt);
    if (closeAt === -1 || !body.trim() || body.includes('\0')) {
      // Not math: leave the opener literal and scan past it.
      i = bodyStart;
      continue;
    }
    const end = closeAt + delim.close.length;
    const { tex, display } = delim.legacy
      ? unwrapLatex(body)
      : { tex: body, display: delim.display };
    spans.push({ start: at, end, tex, display, raw: text.slice(at, end) });
    i = end;
  }
  return spans;
}

// Elements whose text MathJax never typesets, plus block elements:
// math does not join across a block boundary in Anki either.
const SKIP_TAGS = new Set([
  'PRE', 'CODE', 'SCRIPT', 'STYLE', 'TEXTAREA', 'ANNOTATION', 'ANNOTATION-XML',
]);
const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL',
  'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4',
  'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'SECTION',
  'TABLE', 'TD', 'TH', 'TR', 'UL',
]);

interface Segment {
  node: Node | null; // null for a \0 sentinel
  start: number;
  text: string;
}

function collectSegments(root: Node): { text: string; segments: Segment[] } {
  const segments: Segment[] = [];
  let text = '';
  const push = (node: Node | null, segmentText: string) => {
    segments.push({ node, start: text.length, text: segmentText });
    text += segmentText;
  };
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        push(child, child.textContent ?? '');
      } else if (child.nodeType === 1) {
        const el = child as Element;
        if (SKIP_TAGS.has(el.tagName)) {
          push(null, '\0');
        } else if (el.tagName === 'BR') {
          // Shift+Enter inside an equation: a space to TeX.
          push(el, '\n');
        } else if (BLOCK_TAGS.has(el.tagName)) {
          push(null, '\0');
          walk(el);
          push(null, '\0');
        } else {
          walk(el);
        }
      }
    }
  };
  walk(root);
  return { text, segments };
}

function locate(segments: Segment[], index: number): { node: Node; offset: number } | null {
  for (const segment of segments) {
    if (!segment.node) continue;
    if (index >= segment.start && index < segment.start + segment.text.length) {
      return { node: segment.node, offset: index - segment.start };
    }
  }
  return null;
}

let fontFacesInstalled = false;

/**
 * Typeset every math span under `card` (already sanitized by the
 * caller). Math source comes from DOM text nodes, so it cannot
 * inject markup; KaTeX runs with trust off and escapes its input.
 * Invalid or unsupported TeX falls back to the original delimited
 * source as plain text. `shadow` receives KaTeX's stylesheet;
 * @font-face rules are registered once on the document because they
 * do not take effect from inside a shadow root.
 */
export async function renderMath(card: HTMLElement, shadow: ShadowRoot): Promise<void> {
  if (!hasMath(card.textContent ?? '')) return;
  const { text, segments } = collectSegments(card);
  const spans = findMath(text);
  if (!spans.length) return;

  const [{ default: katex }, , { default: katexCss }] = await Promise.all([
    import('katex'),
    // Registers \ce (mhchem), which Anki's MathJax includes.
    import('katex/contrib/mhchem'),
    import('katex/dist/katex.min.css?inline'),
  ]);

  if (!fontFacesInstalled) {
    const faces = katexCss.match(/@font-face\{[^}]*\}/g)?.join('\n');
    if (faces) {
      fontFacesInstalled = true;
      const style = document.createElement('style');
      style.textContent = faces;
      document.head.appendChild(style);
    }
  }
  if (!shadow.querySelector('style[data-katex]')) {
    const style = document.createElement('style');
    style.dataset.katex = '';
    style.textContent = katexCss;
    shadow.appendChild(style);
  }

  const doc = card.ownerDocument;
  // Replace last-to-first so earlier segment offsets stay valid.
  for (const span of [...spans].reverse()) {
    const from = locate(segments, span.start);
    const to = locate(segments, span.end - 1);
    if (!from || !to) continue;
    const el = doc.createElement('span');
    try {
      // KaTeX output is generated by a trusted renderer from plain
      // text with trust off; DOMPurify would strip the MathML and
      // inline styles it needs, so it is inserted as generated.
      el.innerHTML = katex.renderToString(span.tex, {
        displayMode: span.display,
        throwOnError: true,
        trust: false,
        strict: 'ignore',
        // Cap \rule/\hspace sizes from imported decks so one card
        // cannot blow up the study layout.
        maxSize: 50,
      });
      el.className = span.display ? 'math-display' : 'math-inline';
    } catch {
      el.className = 'math-error';
      el.textContent = span.raw;
    }
    const range = doc.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset + 1);
    range.deleteContents();
    range.insertNode(el);
  }
}
