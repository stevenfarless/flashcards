import { describe, expect, it } from 'vitest';
import { sanitizeCss } from '../src/ui/cardCss';
import { cssMediaNames, fontFaceBlocks, localMediaName, rewriteFontFace } from '../src/core/cssMedia';

/**
 * Regression tests for the stored-XSS vector via note-type CSS (audit §8):
 * a hostile .apkg deck could put `</style><img src=x onerror=...>` in its
 * note-type CSS, breaking out of the <style> element into HTML that never
 * passed through the card-HTML sanitizer. sanitizeCss() must neutralise
 * every such breakout sequence while leaving legitimate Anki CSS untouched.
 */
describe('sanitizeCss', () => {
  it('neutralises a </style> breakout carrying an img onerror payload', () => {
    const css = '.card { color: red; }\n</style><img src=x onerror=alert(1)>';
    const out = sanitizeCss(css);
    expect(out.toLowerCase()).not.toContain('</style');
    expect(out).toContain('<\\/style>');
    expect(out).toContain('.card { color: red; }');
  });

  it('neutralises a </style> breakout carrying a script payload', () => {
    const css = '</style><script>alert(1)</script>';
    const out = sanitizeCss(css);
    expect(out.toLowerCase()).not.toContain('</style');
    expect(out).toContain('<\\/style>');
  });

  it('neutralises a </style> breakout carrying an svg onload payload', () => {
    const css = '.card { font-size: 20px; }</style><svg onload=alert(1)>';
    const out = sanitizeCss(css);
    expect(out.toLowerCase()).not.toContain('</style');
    expect(out).toContain('.card { font-size: 20px; }');
  });

  it('neutralises mixed-case and whitespace variants of the closing tag', () => {
    const css = '</STYLE><img src=x onerror=alert(1)>\n</StYlE\t><svg onload=alert(2)>\n</style\n><img src=y onerror=alert(3)>';
    const out = sanitizeCss(css);
    expect(out.toLowerCase()).not.toContain('</style');
    expect(out.match(/<\\\/style/gi)?.length).toBe(3);
  });

  it('neutralises repeated breakout attempts', () => {
    const css = '</style><img src=x onerror=a()></style><img src=y onerror=b()>';
    const out = sanitizeCss(css);
    expect(out.toLowerCase()).not.toContain('</style');
    expect(out.match(/<\\\/style/gi)?.length).toBe(2);
  });

  it('keeps a </style> sequence inside a content string inert', () => {
    const css = '.card::before { content: "</style>"; }';
    const out = sanitizeCss(css);
    expect(out.toLowerCase()).not.toContain('</style');
    expect(out).toContain('content: "<\\/style>"');
  });

  it('leaves legitimate Anki card CSS byte-for-byte unchanged', () => {
    const css = `.card {
  font-family: arial;
  font-size: 20px;
  text-align: center;
  color: black;
  background-color: white;
}
.cloze { font-weight: bold; color: blue; }
.card.nightMode { color: #ececf1; }
a { color: #2563eb; }
.card::after { content: "<3"; }`;
    expect(sanitizeCss(css)).toBe(css);
  });

  it('leaves CSS without a closing tag untouched, including empty CSS', () => {
    expect(sanitizeCss('')).toBe('');
    expect(sanitizeCss('.card { color: red; }')).toBe('.card { color: red; }');
  });
});

// #281: bundled deck fonts. The @font-face rule is rewritten to the
// stored media's blob URL and installed on the document; anything that
// is not stored local media must not be installed.
describe('deck font @font-face handling', () => {
  const resolve = (name: string) => (['_Heebo-Regular.ttf', '_Heebo-Bold.ttf', '_x.woff2', '_roboto.ttf'].includes(name) ? `blob:${name}` : undefined);

  it('rewrites a bundled font to its blob URL, keeping weight and format', () => {
    const css = `@font-face { font-family: Heebo; src: url("_Heebo-Regular.ttf"); }
@font-face { font-family: 'Heebo'; font-weight: 700; src: url(_Heebo-Bold.ttf) format('truetype'); }
.card { font-family: Heebo; }`;
    const blocks = fontFaceBlocks(css);
    expect(blocks).toHaveLength(2);
    expect(rewriteFontFace(blocks[0], resolve)).toContain('url("blob:_Heebo-Regular.ttf")');
    const bold = rewriteFontFace(blocks[1], resolve)!;
    expect(bold).toContain('font-weight: 700');
    expect(bold).toContain(`url("blob:_Heebo-Bold.ttf") format('truetype')`);
  });

  it('keeps resolvable sources and drops remote, data and missing ones', () => {
    const block = `@font-face { font-family: X; src: local('X'), url("https://example.com/x.woff2") format('woff2'), url("_x.woff2") format('woff2'), url("_missing.ttf"); }`;
    const out = rewriteFontFace(block, resolve)!;
    expect(out).toContain("local('X')");
    expect(out).toContain('url("blob:_x.woff2")');
    expect(out).not.toContain('example.com');
    expect(out).not.toContain('_missing');
  });

  it('refuses remote-only, local-only and reserved-family rules', () => {
    expect(rewriteFontFace(`@font-face { font-family: X; src: url("https://example.com/x.ttf"); }`, resolve)).toBeUndefined();
    expect(rewriteFontFace(`@font-face { font-family: X; src: local('X'); }`, resolve)).toBeUndefined();
    // A document-level rule for an app/generic family would restyle the
    // app chrome, not just the card.
    expect(rewriteFontFace(`@font-face { font-family: Roboto; src: url("_roboto.ttf"); }`, resolve)).toBeUndefined();
    expect(rewriteFontFace(`@font-face { font-family: sans-serif; src: url("_x.ttf"); }`, resolve)).toBeUndefined();
    expect(rewriteFontFace(`@font-face { src: url("_x.ttf"); }`, resolve)).toBeUndefined();
  });

  it('refuses a reserved family spelled with CSS escapes', () => {
    // \41 is 'A' and \61 is 'a' to the browser, so these claim Arial
    // even though the plain text never says so.
    expect(rewriteFontFace(String.raw`@font-face { font-family: \41 rial; src: url("_x.woff2"); }`, resolve)).toBeUndefined();
    expect(rewriteFontFace(String.raw`@font-face { font-family: Ari\61l; src: url("_x.woff2"); }`, resolve)).toBeUndefined();
    expect(rewriteFontFace(String.raw`@font-face { font-family: "\41rial"; src: url("_x.woff2"); }`, resolve)).toBeUndefined();
    expect(rewriteFontFace(String.raw`@font-face { font-family: KaTeX\5f Main; src: url("_x.woff2"); }`, resolve)).toBeUndefined();
  });

  it('refuses a family that is not a single strict family name', () => {
    // Each of these is an invalid descriptor in the browser, so
    // installing the rule would let an earlier duplicate (below) or
    // nothing at all decide the family instead of the checked text.
    expect(rewriteFontFace(`@font-face { font-family: Heebo, Arial; src: url("_x.woff2"); }`, resolve)).toBeUndefined();
    expect(rewriteFontFace(`@font-face { font-family: Arial !important; src: url("_x.woff2"); }`, resolve)).toBeUndefined();
    expect(rewriteFontFace(`@font-face { font-family: 123; src: url("_x.woff2"); }`, resolve)).toBeUndefined();
    expect(rewriteFontFace(`@font-face { font-family: /*x*/ Arial; src: url("_x.woff2"); }`, resolve)).toBeUndefined();
  });

  it('drops earlier duplicate font-family descriptors, keeping only the checked last one', () => {
    // Invalid last descriptor: the browser would drop it and apply
    // the earlier reserved Arial, so the rule is refused outright.
    expect(rewriteFontFace(`@font-face { font-family: Arial; font-family: 123; src: url("_x.woff2"); }`, resolve)).toBeUndefined();
    // Valid last descriptor: the earlier reserved one must not survive
    // into the installed rule at all.
    const out = rewriteFontFace(`@font-face { font-family: Arial; font-family: Heebo; src: url("_Heebo-Regular.ttf"); }`, resolve)!;
    expect(out).toContain('font-family: Heebo');
    expect(out).not.toContain('Arial');
    expect(out.match(/font-family/g)).toHaveLength(1);
    // An escaped descriptor name is still font-family to the browser.
    const escaped = rewriteFontFace(String.raw`@font-face { font-family: Heebo; font-\66 amily: Arial; src: url("_Heebo-Regular.ttf"); }`, resolve)!;
    expect(escaped).not.toContain('Arial');
    expect(escaped.match(/font-family/g)).toHaveLength(1);
  });

  it('drops earlier duplicate src descriptors so no unchecked source stays live', () => {
    const out = rewriteFontFace(
      `@font-face { font-family: Heebo; src: url("https://example.com/evil.ttf"); src: url("_Heebo-Regular.ttf"); }`,
      resolve,
    )!;
    expect(out).toContain('url("blob:_Heebo-Regular.ttf")');
    expect(out).not.toContain('example.com');
    expect(out.match(/\bsrc:/g)).toHaveLength(1);
    // Same when the earlier source is a different stored font and the
    // last one carries junk that would invalidate it in the browser:
    // the junk candidate is dropped, never leaving the earlier src as
    // the live fallback.
    expect(
      rewriteFontFace(`@font-face { font-family: Heebo; src: url("_roboto.ttf"); src: url("_x.woff2") junk; }`, resolve),
    ).toBeUndefined();
  });

  it('does not let a bad string hide a later reserved descriptor', () => {
    // The newline ends the string in the browser, so the Arial after
    // it is a live descriptor there and must be seen here too.
    const smuggled = `@font-face { font-family: Heebo; src: url("_Heebo-Regular.ttf"); font-feature-settings: "liga\n; font-family: Arial; }`;
    expect(rewriteFontFace(smuggled, resolve)).toBeUndefined();
  });

  it('normalises ./, percent-encoding and query suffixes to the media name', () => {
    expect(localMediaName('./_My%20Font.woff2?v=2')).toBe('_My Font.woff2');
    expect(localMediaName('https://example.com/_x.ttf')).toBeUndefined();
    expect(localMediaName('data:font/ttf;base64,xx')).toBeUndefined();
    expect(localMediaName('../_x.ttf')).toBeUndefined();
    expect(localMediaName('{{Front}}')).toBeUndefined();
    expect(cssMediaNames(`.card { background: url("_bg.png"); } @font-face { src: url('_f.ttf'); }`)).toEqual(['_bg.png', '_f.ttf']);
  });
});
