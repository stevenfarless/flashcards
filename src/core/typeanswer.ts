import { escapeHtml, stripHtml } from './template';

/**
 * Type-in-the-answer comparison, following Anki's `{{type:Field}}`
 * behaviour (rslib `typeanswer.rs`): the expected field is stripped to
 * plain text, a SequenceMatcher (Ratcliff-Obershelp) diff aligns the
 * typed and expected text, and the result is rendered as
 * `<code id="typeans">` with `typeGood` / `typeBad` / `typeMissed`
 * spans so note-type CSS written for Anki keeps working. An exact
 * match collapses to the expected text alone; empty input shows the
 * expected text with no highlighting. The comparison never grades the
 * card; the user still picks Again/Hard/Good/Easy.
 *
 * The SequenceMatcher below is a close TypeScript port of CPython's
 * `difflib` module (Python Software Foundation License Version 2;
 * Copyright © 2001 Python Software Foundation; All Rights Reserved),
 * adapted to character arrays with Anki's token alignment on top.
 * Changes from difflib: `find_longest_match`/`get_opcodes` are
 * reimplemented as `longestMatch`/`opcodes` without the junk heuristic
 * or autojunk, and matching blocks are rendered as typeGood/typeBad/
 * typeMissed spans. See THIRD_PARTY_NOTICES.md and licenses/PSF-2.0.txt.
 */

/** Expected field HTML to the plain text Anki compares against. */
export function stripExpected(expected: string): string {
  const noAv = expected.replace(/\[(sound|anki:tts)[^\]]*\]/gi, '');
  const noBreaks = noAv.replace(/(\n|<br\s*\/?>|<\/?div>)+/gi, ' ');
  return stripHtml(noBreaks).trim();
}

type TokenKind = 'good' | 'bad' | 'missing';
interface Token {
  kind: TokenKind;
  text: string;
}

const TOKEN_CLASS: Record<TokenKind, string> = {
  good: 'typeGood',
  bad: 'typeBad',
  missing: 'typeMissed',
};

/**
 * Longest contiguous matching block between a[alo..ahi] and b[blo..bhi],
 * difflib's find_longest_match: earliest block in `a`, then in `b`, wins
 * ties. Returns [aStart, bStart, size].
 */
function longestMatch(
  a: string[],
  alo: number,
  ahi: number,
  blo: number,
  bhi: number,
  b2j: Map<string, number[]>,
): [number, number, number] {
  let bestI = alo;
  let bestJ = blo;
  let bestSize = 0;
  let j2len = new Map<number, number>();
  for (let i = alo; i < ahi; i++) {
    const newJ2len = new Map<number, number>();
    for (const j of b2j.get(a[i]) ?? []) {
      if (j < blo) continue;
      if (j >= bhi) break;
      const k = (j2len.get(j - 1) ?? 0) + 1;
      newJ2len.set(j, k);
      if (k > bestSize) {
        bestI = i - k + 1;
        bestJ = j - k + 1;
        bestSize = k;
      }
    }
    j2len = newJ2len;
  }
  return [bestI, bestJ, bestSize];
}

interface Opcode {
  tag: 'equal' | 'delete' | 'insert' | 'replace';
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

/** difflib SequenceMatcher opcodes over character arrays. */
function opcodes(a: string[], b: string[]): Opcode[] {
  const b2j = new Map<string, number[]>();
  b.forEach((ch, j) => {
    const list = b2j.get(ch);
    if (list) list.push(j);
    else b2j.set(ch, [j]);
  });
  const blocks: [number, number, number][] = [];
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop()!;
    const [i, j, k] = longestMatch(a, alo, ahi, blo, bhi, b2j);
    if (k > 0) {
      blocks.push([i, j, k]);
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  blocks.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const ops: Opcode[] = [];
  let ai = 0;
  let bj = 0;
  for (const [i, j, k] of [...blocks, [a.length, b.length, 0] as [number, number, number]]) {
    const tag = ai < i && bj < j ? 'replace' : ai < i ? 'delete' : bj < j ? 'insert' : null;
    if (tag) ops.push({ tag, a0: ai, a1: i, b0: bj, b1: j });
    ai = i + k;
    bj = j + k;
    if (k) ops.push({ tag: 'equal', a0: i, a1: ai, b0: j, b1: bj });
  }
  return ops;
}

/** Per-character case fold, aligned 1:1 with the input (Anki fold_case). */
function foldCase(chars: string[]): string[] {
  return chars.map((c) => {
    if (c === 'ς') return 'σ';
    if (c === 'ſ') return 's';
    return [...c.toLowerCase()][0] ?? c;
  });
}

const COMBINING_MARK = /\p{M}/u;

function renderTokens(tokens: Token[], expectedSplit?: string[]): string {
  let idx = 0;
  return tokens
    .map((token) => {
      let text = token.text;
      if (expectedSplit) {
        const end = idx + [...text].length;
        text = expectedSplit.slice(idx, end).join('');
        idx = end;
      }
      // A leading combining mark would join the previous span's last
      // character; isolate it with a non-breaking space, as Anki does.
      if (text && COMBINING_MARK.test([...text][0])) text = `\u00a0${text}`;
      return `<span class="${TOKEN_CLASS[token.kind]}">${escapeHtml(text)}</span>`;
    })
    .join('');
}

/**
 * Renders the comparison of `typed` against the raw expected field
 * value as Anki's `<code id="typeans">…</code>` HTML.
 */
export function compareTypeAnswer(
  expectedRaw: string,
  typed: string,
  opts: { combining?: boolean; ignoreCase?: boolean } = {},
): string {
  const combining = opts.combining !== false;
  const ignoreCase = !!opts.ignoreCase;
  const expected = stripExpected(expectedRaw);
  if (!typed) return `<code id="typeans">${escapeHtml(expected)}</code>`;

  let typedChars: string[];
  let expectedChars: string[];
  let expectedSplit: string[] | undefined;
  let expectedOriginal = expected;
  if (combining) {
    typedChars = [...typed.normalize('NFC')];
    expectedChars = [...expected.normalize('NFC')];
    expectedOriginal = expectedChars.join('');
  } else {
    // type:nc: — compare base characters only (NFKD, marks dropped),
    // but render the expected line with its marks restored.
    typedChars = [...typed.normalize('NFKD')].filter((c) => !COMBINING_MARK.test(c));
    expectedChars = [];
    expectedSplit = [];
    for (const c of expected.normalize('NFKD')) {
      if (COMBINING_MARK.test(c)) {
        if (expectedSplit.length) expectedSplit[expectedSplit.length - 1] += c;
      } else {
        expectedChars.push(c);
        expectedSplit.push(c);
      }
    }
  }

  const typedForDiff = ignoreCase ? foldCase(typedChars) : typedChars;
  const expectedForDiff = ignoreCase ? foldCase(expectedChars) : expectedChars;

  if (typedForDiff.join('') === expectedForDiff.join('')) {
    return `<code id="typeans"><span class="typeGood">${escapeHtml(expectedOriginal)}</span></code>`;
  }

  // The diff is quadratic in the worst case; a pasted paragraph as the
  // expected field must not hang the reveal. Past this size the whole
  // answer shows as wrong/missed, which is still truthful.
  const ops: Opcode[] =
    typedChars.length * expectedChars.length > 250_000
      ? [{ tag: 'replace', a0: 0, a1: typedChars.length, b0: 0, b1: expectedChars.length }]
      : opcodes(typedForDiff, expectedForDiff);

  const typedTokens: Token[] = [];
  const expectedTokens: Token[] = [];
  for (const op of ops) {
    const typedSlice = typedChars.slice(op.a0, op.a1).join('');
    const expectedSlice = expectedChars.slice(op.b0, op.b1).join('');
    if (op.tag === 'equal') {
      typedTokens.push({ kind: 'good', text: typedSlice });
      expectedTokens.push({ kind: 'good', text: expectedSlice });
    } else if (op.tag === 'delete') {
      typedTokens.push({ kind: 'bad', text: typedSlice });
    } else if (op.tag === 'insert') {
      typedTokens.push({ kind: 'missing', text: '-'.repeat(op.b1 - op.b0) });
      expectedTokens.push({ kind: 'missing', text: expectedSlice });
    } else {
      typedTokens.push({ kind: 'bad', text: typedSlice });
      expectedTokens.push({ kind: 'missing', text: expectedSlice });
    }
  }

  const typedHtml = renderTokens(typedTokens);
  const expectedHtml = renderTokens(expectedTokens, expectedSplit);
  return `<code id="typeans">${typedHtml}<br><span id="typearrow">&darr;</span><br>${expectedHtml}</code>`;
}
