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
  const name = family.trim().toLowerCase();
  return RESERVED_FAMILIES.has(name) || name.startsWith('katex_');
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
      else if (ch === quote) quote = '';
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

function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) {
    return v.slice(1, -1);
  }
  return v;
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
 */
export function rewriteFontFace(
  block: string,
  resolve: (name: string) => string | undefined,
): string | undefined {
  const open = block.indexOf('{');
  const close = block.lastIndexOf('}');
  if (open === -1 || close <= open) return undefined;
  const declarations = splitTopLevel(block.slice(open + 1, close), ';')
    .map((d) => d.trim())
    .filter(Boolean);

  let family: string | undefined;
  let srcIndex = -1;
  declarations.forEach((decl, i) => {
    const colon = decl.indexOf(':');
    if (colon === -1) return;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    if (prop === 'font-family') family = unquote(splitTopLevel(decl.slice(colon + 1), ',')[0]);
    if (prop === 'src') srcIndex = i;
  });
  if (!family || isReservedFamily(family) || srcIndex === -1) return undefined;

  const srcDecl = declarations[srcIndex];
  const candidates = splitTopLevel(srcDecl.slice(srcDecl.indexOf(':') + 1), ',')
    .map((c) => c.trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const candidate of candidates) {
    if (/^local\(/i.test(candidate)) {
      kept.push(candidate);
      continue;
    }
    const m = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/i.exec(candidate);
    if (!m) continue;
    const name = localMediaName(m[1] ?? m[2] ?? m[3] ?? '');
    const url = name ? resolve(name) : undefined;
    if (!url) continue;
    kept.push(candidate.replace(m[0], `url("${url.replace(/["\\]/g, '')}")`));
  }
  // A local()-only rule installs nothing the system does not already
  // have, and keeping it would let a deck rename a system font.
  if (!kept.some((c) => /^url\(/i.test(c))) return undefined;

  declarations[srcIndex] = `src: ${kept.join(', ')}`;
  return `@font-face { ${declarations.join('; ')} }`;
}
