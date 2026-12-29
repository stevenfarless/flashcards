/**
 * Media references inside note-type CSS and templates, chiefly the
 * `@font-face` rules decks use to bundle a font (`_Heebo-Bold.ttf` and
 * friends, #281). Anki serves those files from its media folder, so a
 * bare filename in `url(...)` is a media reference. Here the files live
 * in IndexedDB, so rendering rewrites the reference to a blob URL and
 * export scans for the names so the files travel with the deck.
 *
 * This module is pure text handling: callers decide what a name
 * resolves to (a blob URL on render, nothing on export).
 */

/**
 * Families a deck font must not claim. Installed `@font-face` rules live
 * on the document (they do not take effect inside CardView's shadow
 * root, the same reason KaTeX faces are hoisted in ui/math.ts), so a
 * deck defining e.g. `Roboto` or `Arial` would restyle the app chrome
 * around the card, not just the card. Those decks fall back to the
 * system font of that name, which is what the name asks for anyway.
 * Generic families and the KaTeX families are reserved for the same
 * reason.
 */
const RESERVED_FAMILIES = new Set([
  '-apple-system',
  'blinkmacsystemfont',
  'sf pro text',
  'segoe ui',
  'roboto',
  'helvetica',
  'helvetica neue',
  'arial',
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'ui-rounded',
  'sfmono-regular',
  'menlo',
  'consolas',
]);

function isReservedFamily(family: string): boolean {
  const name = family.trim().toLowerCase().replace(/\s+/g, ' ');
  return RESERVED_FAMILIES.has(name) || name.startsWith('katex_');
}

/** CSS-wide keywords are not valid family names in a descriptor. */
const CSS_WIDE_KEYWORDS = new Set(['initial', 'inherit', 'unset', 'revert', 'revert-layer', 'default']);

/**
 * Parses a `font-family` descriptor value as the single family name
 * `@font-face` allows, or undefined when it is anything else. The
 * strictness is the security boundary: a value this accepts is one the
 * browser reads as exactly this name, so the reserved check cannot be
 * evaded by spellings the browser decodes differently — CSS escapes
 * (`\41 rial` is Arial), a comma list, `!important`, trailing junk, or
 * a digit-led token. Any of those makes the descriptor invalid in the
 * browser, which would fall back to an earlier duplicate descriptor;
 * refusing the rule outright avoids depending on that fallback.
 */
function parseFontFamily(raw: string): string | undefined {
  const value = raw.trim();
  if (!value || value.includes('\\')) return undefined;
  const quoted = /^"([^"\u0000-\u001f]*)"$/.exec(value) ?? /^'([^'\u0000-\u001f]*)'$/.exec(value);
  if (quoted) return quoted[1].trim() || undefined;
  const idents = value.split(/\s+/);
  const identRe = /^-?[\p{L}_][\p{L}\p{M}\p{N}_-]*$/u;
  if (!idents.every((ident) => identRe.test(ident))) return undefined;
  if (idents.length === 1 && CSS_WIDE_KEYWORDS.has(idents[0].toLowerCase())) return undefined;
  return idents.join(' ');
}

/**
 * Removes CSS comments outside strings, replacing each with a space
 * (comments separate tokens). Without this, `font-family: /*x*\/ Arial`
 * would read as a non-reserved name here and as Arial in the browser.
 * An unterminated comment swallows the rest, as it does in the browser.
 */
function stripCssComments(text: string): string {
  let out = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) out += text[++i];
      // A newline ends a CSS string (a bad-string token); tracking the
      // quote past it would hide descriptors the browser still sees.
      else if (ch === quote || ch === '\n' || ch === '\r' || ch === '\f') quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) break;
      out += ' ';
      i = end + 1;
    } else {
      out += ch;
    }
  }
  return out;
}

/** Every `@font-face { ... }` block in a CSS or template text. */
export function fontFaceBlocks(text: string): string[] {
  return text.match(/@font-face\s*\{[^}]*\}/gi) ?? [];
}

const URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;

/**
 * Normalises a CSS `url(...)` reference to a bare media filename, or
 * undefined when it is not one: remote and data URLs, paths, and
 * template placeholders are not local media. A leading `./`, a
 * query/fragment suffix, and percent-encoding are the spellings decks
 * use for the same file.
 */
export function localMediaName(ref: string): string | undefined {
  let name = ref.trim();
  if (!name || name.includes('{{') || name.includes('}}')) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(name) || name.startsWith('//')) return undefined;
  name = name.replace(/[?#].*$/, '');
  while (name.startsWith('./')) name = name.slice(2);
  if (!name || name.includes('/') || name.includes('\\')) return undefined;
  try {
    name = decodeURIComponent(name);
  } catch {
    // Bare % in an imported filename; the raw name is the media key.
  }
  return name || undefined;
}

/** Local media filenames referenced by `url(...)` in a CSS/template text. */
export function cssMediaNames(text: string): string[] {
  const names: string[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const name = localMediaName(m[1] ?? m[2] ?? m[3] ?? '');
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** True when a value carries a string the browser ends early or never. */
function hasBadString(text: string): boolean {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      else if (ch === '\n' || ch === '\r' || ch === '\f') return true;
    } else if (ch === '"' || ch === "'") quote = ch;
  }
  return quote !== '';
}

/** Splits on `sep` outside quotes and parentheses (src lists, declarations). */
function splitTopLevel(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      // A newline ends a CSS string (a bad-string token), so text
      // after it is descriptors again, not string contents.
      else if (ch === quote || ch === '\n' || ch === '\r' || ch === '\f') quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * Rewrites one `@font-face` block so its `src` points at resolved URLs
 * (blob URLs for stored media), preserving the other descriptors
 * (weight, style, unicode-range, ...) exactly as the deck wrote them.
 * Returns undefined when the block must not be installed: no family, a
 * reserved family, or no source that resolves to local media. A source
 * list keeps the candidates that resolve (a deck may list a woff2 it
 * shipped and a ttf it did not) and drops remote/data/unresolved ones,
 * so installing a deck font never fetches anything.
 *
 * Duplicate `font-family`/`src` descriptors keep only the last one in
 * the output. Preserving an earlier duplicate would leave it live in
 * the browser whenever the last one is invalid there (the browser
 * drops the invalid descriptor and applies the earlier one), which
 * would let a deck pair a checked name/source with an unchecked
 * reserved family or remote source in the earlier slot.
 */
export function rewriteFontFace(
  block: string,
  resolve: (name: string) => string | undefined,
): string | undefined {
  const open = block.indexOf('{');
  const close = block.lastIndexOf('}');
  if (open === -1 || close <= open) return undefined;
  const declarations = splitTopLevel(stripCssComments(block.slice(open + 1, close)), ';')
    .map((d) => d.trim())
    .filter(Boolean);

  // Only plain-identifier descriptor names are kept. An escaped or
  // otherwise decorated name (`font-\66 amily`) is a duplicate
  // descriptor to the browser but invisible to a plain-text check, so
  // such declarations are dropped rather than preserved; a declaration
  // with no colon is dropped by the browser too. The same goes for
  // values carrying escapes or braces, which could make the browser
  // tokenise the preserved text differently than this split did.
  const parsed = declarations.map((decl) => {
    const colon = decl.indexOf(':');
    if (colon === -1) return undefined;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    if (!/^-?[a-z][a-z0-9-]*$/.test(prop)) return undefined;
    return { decl, prop, value: decl.slice(colon + 1) };
  });

  let familyIndex = -1;
  let srcIndex = -1;
  parsed.forEach((entry, i) => {
    if (!entry) return;
    if (entry.prop === 'font-family') familyIndex = i;
    if (entry.prop === 'src') srcIndex = i;
  });
  if (familyIndex === -1 || srcIndex === -1) return undefined;

  const family = parseFontFamily(parsed[familyIndex]!.value);
  if (!family || isReservedFamily(family)) return undefined;

  const candidates = splitTopLevel(parsed[srcIndex]!.value, ',')
    .map((c) => c.trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const candidate of candidates) {
    if (/^local\(\s*(?:"[^"\\\n\r\f]*"|'[^'\\\n\r\f]*'|[\p{L}\p{M}\p{N}_][\p{L}\p{M}\p{N}_ -]*)\s*\)$/iu.test(candidate)) {
      kept.push(candidate);
      continue;
    }
    const m = /^url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/i.exec(candidate);
    if (!m) continue;
    // Only format()/tech() hints may follow the url. Trailing junk
    // would make the descriptor invalid in the browser; dropping the
    // candidate keeps the emitted src exactly what was checked.
    const suffix = candidate.slice(m[0].length);
    if (!/^(\s+(?:format|tech)\(\s*(?:"[^"\\\n\r\f]*"|'[^'\\\n\r\f]*'|[a-z0-9-]+(?:\s*,\s*[a-z0-9-]+)*)\s*\))*\s*$/i.test(suffix)) continue;
    const name = localMediaName(m[1] ?? m[2] ?? m[3] ?? '');
    const url = name ? resolve(name) : undefined;
    if (!url) continue;
    kept.push(`url("${url.replace(/["\\]/g, '')}")${suffix.trimEnd()}`);
  }
  // A local()-only rule installs nothing the system does not already
  // have, and keeping it would let a deck rename a system font.
  if (!kept.some((c) => /^url\(/i.test(c))) return undefined;

  const output: string[] = [];
  parsed.forEach((entry, i) => {
    if (!entry) return;
    if (entry.prop === 'font-family' && i !== familyIndex) return;
    if (entry.prop === 'src') {
      if (i === srcIndex) output.push(`src: ${kept.join(', ')}`);
      return;
    }
    if (entry.prop !== 'font-family' && (/[\\{}]/.test(entry.value) || hasBadString(entry.value))) return;
    output.push(entry.decl);
  });
  return `@font-face { ${output.join('; ')} }`;
}
