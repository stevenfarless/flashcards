import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// Copy gate (#356): no em dashes in user-visible copy. See
// docs/copy-style.md. This scans every .ts/.tsx/.css file under src/ui
// plus index.html (link-preview copy is signed-out surface too).
//
// The scanner is lexical, not a full parser. It strips comments
// (line, block, and HTML) while tracking string, template, and regex
// literals so comment markers inside them do not start a comment.
// Everything left is scanned: string literals, template text, JSX
// text and attributes, and CSS content all count as user-visible.
// Comments are the only exemption. There is no allowlist.
//
// Known limits: an apostrophe in JSX text starts a string state that
// ends at the next quote or newline, so a comment later on that same
// line would not be stripped. That fails safe (it can only flag, not
// hide, an em dash on that line).

type SourceKind = 'code' | 'css' | 'html';

const EM_DASH = /—|\\u2014|&mdash;|&#8212;|&#x2014;/i;

function blank(text: string): string {
  return text.replace(/[^\n]/g, ' ');
}

function stripHtmlComments(source: string): string {
  return source.replace(/<!--[\s\S]*?-->/g, (m) => blank(m));
}

interface Frame {
  kind: 'code' | 'template';
  braces: number;
  templateExpr: boolean;
}

function stripCodeComments(source: string, kind: 'code' | 'css'): string {
  const out: string[] = [];
  const frames: Frame[] = [{ kind: 'code', braces: 0, templateExpr: false }];
  let i = 0;
  // Last significant code character and word, for regex detection.
  let prevChar = '';
  let prevWord = '';

  const top = () => frames[frames.length - 1];

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1] ?? '';
    const frame = top();

    if (frame.kind === 'template') {
      if (ch === '\\') {
        out.push(ch, next);
        i += 2;
        continue;
      }
      if (ch === '`') {
        frames.pop();
        out.push(ch);
        prevChar = '`';
        prevWord = '';
        i += 1;
        continue;
      }
      if (ch === '$' && next === '{') {
        frames.push({ kind: 'code', braces: 0, templateExpr: true });
        out.push(ch, next);
        prevChar = '{';
        prevWord = '';
        i += 2;
        continue;
      }
      out.push(ch);
      i += 1;
      continue;
    }

    // Code frame.
    if (ch === '/' && next === '*' ) {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out.push(blank(source.slice(i, stop)));
      i = stop;
      continue;
    }
    if (kind === 'code' && ch === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      out.push(blank(source.slice(i, stop)));
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"') {
      // String literal. An unterminated quote (an apostrophe in JSX
      // text) resyncs at the newline.
      let j = i + 1;
      while (j < source.length && source[j] !== ch && source[j] !== '\n') {
        if (source[j] === '\\') j += 1;
        j += 1;
      }
      const stop = j < source.length && source[j] === ch ? j + 1 : j;
      out.push(source.slice(i, stop));
      prevChar = ch;
      prevWord = '';
      i = stop;
      continue;
    }
    if (kind === 'code' && ch === '`') {
      frames.push({ kind: 'template', braces: 0, templateExpr: false });
      out.push(ch);
      i += 1;
      continue;
    }
    if (kind === 'code' && ch === '/') {
      // Regex literal or division. A regex can follow an operator,
      // opener, comma, or a keyword such as return. After a value
      // (identifier, number, closing bracket, quote) it is division.
      // A JSX closing tag (</div>) is neither.
      const regexKeywords = ['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'yield', 'await'];
      const afterValue =
        /[\w$)\]}]/.test(prevChar) && !regexKeywords.includes(prevWord);
      if (!afterValue && prevChar !== '<') {
        let j = i + 1;
        let inClass = false;
        while (j < source.length && source[j] !== '\n') {
          const c = source[j];
          if (c === '\\') j += 1;
          else if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) break;
          j += 1;
        }
        const stop = j < source.length && source[j] === '/' ? j + 1 : j;
        out.push(source.slice(i, stop));
        prevChar = '/';
        prevWord = '';
        i = stop;
        continue;
      }
    }
    if (ch === '{') frame.braces += 1;
    if (ch === '}') {
      if (frame.templateExpr && frame.braces === 0) {
        frames.pop();
        out.push(ch);
        prevChar = '}';
        prevWord = '';
        i += 1;
        continue;
      }
      frame.braces -= 1;
    }
    out.push(ch);
    if (!/\s/.test(ch)) {
      if (/[\w$]/.test(ch)) {
        prevWord = /[\w$]/.test(prevChar) ? prevWord + ch : ch;
      } else {
        prevWord = '';
      }
      prevChar = ch;
    }
    i += 1;
  }
  return out.join('');
}

export function emDashLines(source: string, kind: SourceKind): number[] {
  const stripped = kind === 'html' ? stripHtmlComments(source) : stripCodeComments(source, kind);
  const lines: number[] = [];
  stripped.split('\n').forEach((line, index) => {
    if (EM_DASH.test(line)) lines.push(index + 1);
  });
  return lines;
}

function uiFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...uiFiles(path));
    else if (/\.(ts|tsx|css)$/.test(name)) files.push(path);
  }
  return files;
}

describe('copy gate: no em dashes in user-visible copy (#356)', () => {
  it('scanner exempts comments and flags strings, JSX text, and escapes', () => {
    expect(emDashLines('// a comment — exempt\nconst a = 1;', 'code')).toEqual([]);
    expect(emDashLines('/* block — exempt */\nconst a = 1;', 'code')).toEqual([]);
    expect(emDashLines("const s = 'copy — flagged';", 'code')).toEqual([1]);
    expect(emDashLines('const s = `copy — flagged`;', 'code')).toEqual([1]);
    expect(emDashLines('<p>Copy — flagged</p>', 'code')).toEqual([1]);
    expect(emDashLines("const s = 'copy \\u2014 flagged';", 'code')).toEqual([1]);
    expect(emDashLines('<p>Copy &mdash; flagged</p>', 'code')).toEqual([1]);
    expect(emDashLines('/* css — exempt */\na::after { content: "x"; }', 'css')).toEqual([]);
    expect(emDashLines('a::after { content: "—"; }', 'css')).toEqual([1]);
    expect(emDashLines('<!-- meta — exempt -->\n<title>x</title>', 'html')).toEqual([]);
    expect(emDashLines('<meta content="x — flagged" />', 'html')).toEqual([1]);
    // Comment markers inside strings and regexes do not start comments,
    // so copy after them on the line is still scanned.
    expect(emDashLines("const u = 'https://example.com'; const s = 'a — b';", 'code')).toEqual([1]);
    expect(emDashLines("const r = /a\\/\\/b/; const s = 'a — b';", 'code')).toEqual([1]);
  });

  it('src/ui and index.html contain no em dash outside comments', () => {
    const root = process.cwd();
    const violations: string[] = [];
    for (const file of uiFiles(join(root, 'src/ui'))) {
      const kind: SourceKind = file.endsWith('.css') ? 'css' : 'code';
      for (const line of emDashLines(readFileSync(file, 'utf8'), kind)) {
        violations.push(`${relative(root, file)}:${line}`);
      }
    }
    for (const line of emDashLines(readFileSync(join(root, 'index.html'), 'utf8'), 'html')) {
      violations.push(`index.html:${line}`);
    }
    expect(
      violations,
      'Em dash in user-visible copy. Rewrite as plain sentences. See docs/copy-style.md.',
    ).toEqual([]);
  });
});
