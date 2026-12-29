// Anki schema 14-18 declares `COLLATE unicase` on its name columns
// (deck_config.name, fields.name, templates.name, notetypes.name,
// decks.name, and the tags primary key). unicase is Anki's own
// full-Unicode case-folding collation, registered by its Rust backend;
// sql.js cannot register a collation function, so any query that makes
// SQLite resolve one of those columns fails with "no such collation
// sequence: unicase" and modern .apkg packages do not import (#259).
//
// The importer never compares, orders, groups, or deduplicates by name
// in SQL (audited: every query orders by numeric id/ord or not at all),
// so the collation's semantics are never consumed. The in-memory copy
// of the database therefore has each unicase clause rewritten to
// COLLATE BINARY before anything queries it, indexes are rebuilt so
// their physical order matches the new comparator, and the result is
// verified independently of the rewriter. The patched database is
// never written back to disk or into the package.
//
// The rewrite is token-aware and fail-closed. Only the two shapes Anki
// itself emits are patchable: a plain table-column collation and a
// plain column-index collation. A unicase clause anywhere else (view,
// trigger, generated column, CHECK constraint, partial or expression
// index, table constraint) fails the import loudly before anything is
// modified, rather than guessing at semantics the importer might
// depend on. Legacy schema-11 databases carry no unicase clause and
// are a no-op. The gate is the sqlite_master content, never the
// package entry name.
import type { Database } from 'sql.js';
import { rows } from './sqljs';

interface Token {
  kind: 'word' | 'quoted' | 'string' | 'comment' | 'punct' | 'other';
  /** Raw source slice. */
  text: string;
  /** Unescaped value for quoted identifiers and string literals. */
  value: string;
  start: number;
  end: number;
}

/**
 * Tokenizes SQLite DDL well enough to tell a real COLLATE clause from
 * the same words inside a string literal, a quoted identifier, or a
 * comment. String literals use '' doubling; quoted identifiers use
 * "", ``, or [] (with doubling for the first two).
 */
function tokenize(sql: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const push = (kind: Token['kind'], start: number, end: number, value = sql.slice(start, end)) =>
    out.push({ kind, text: sql.slice(start, end), value, start, end });
  while (i < sql.length) {
    const ch = sql[i];
    const start = i;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      push('comment', start, i);
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      const close = sql.indexOf('*/', i + 2);
      i = close === -1 ? sql.length : close + 2;
      push('comment', start, i);
      continue;
    }
    if (ch === "'") {
      i++;
      let value = '';
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            value += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += sql[i++];
      }
      push('string', start, i, value);
      continue;
    }
    if (ch === '"' || ch === '`' || ch === '[') {
      const close = ch === '[' ? ']' : ch;
      i++;
      let value = '';
      while (i < sql.length) {
        if (sql[i] === close) {
          if (ch !== '[' && sql[i + 1] === close) {
            value += close;
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += sql[i++];
      }
      push('quoted', start, i, value);
      continue;
    }
    if (/[A-Za-z_]/.test(ch) || ch.charCodeAt(0) >= 0x80) {
      while (i < sql.length && (/[A-Za-z0-9_$]/.test(sql[i]) || sql[i].charCodeAt(0) >= 0x80)) i++;
      push('word', start, i);
      continue;
    }
    i++;
    push('()[],;.=<>+-*/%|&~!'.includes(ch) ? 'punct' : 'other', start, i);
  }
  return out;
}

const isWord = (t: Token | undefined, word: string): boolean =>
  !!t && t.kind === 'word' && t.text.toUpperCase() === word;

/** Significant tokens: everything except comments. */
const sig = (tokens: Token[]): Token[] => tokens.filter((t) => t.kind !== 'comment');

interface Clause {
  /** Index into the significant-token list of the COLLATE keyword. */
  at: number;
  /** The collation-name token (the only token ever rewritten). */
  name: Token;
}

/** Every `COLLATE unicase` clause, with bare or quoted name, in token order. */
function unicaseClauses(tokens: Token[]): Clause[] {
  const out: Clause[] = [];
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (!isWord(tokens[i], 'COLLATE')) continue;
    const name = tokens[i + 1];
    if ((name.kind === 'word' || name.kind === 'quoted') && name.value.toLowerCase() === 'unicase') {
      out.push({ at: i, name });
    }
  }
  return out;
}

/**
 * Splits the significant tokens inside the parenthesised span starting
 * at `open` (index of '(') into top-level comma-separated groups.
 * Returns the groups and the index just past the matching ')'.
 */
function parenGroups(tokens: Token[], open: number): { groups: Token[][]; after: number } | null {
  const groups: Token[][] = [[]];
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.text === '(') {
      depth++;
      if (depth > 1) groups[groups.length - 1].push(t);
      continue;
    }
    if (t.text === ')') {
      depth--;
      if (depth === 0) return { groups, after: i + 1 };
      groups[groups.length - 1].push(t);
      continue;
    }
    if (t.text === ',' && depth === 1) {
      groups.push([]);
      continue;
    }
    groups[groups.length - 1].push(t);
  }
  return null;
}

const TABLE_CONSTRAINT_HEADS = ['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'CHECK', 'FOREIGN'];

/**
 * A table-column definition is patchable when its unicase clause sits
 * at the definition's top level in a plain column definition: not a
 * table constraint, not inside a CHECK or DEFAULT expression, and not
 * on a generated column.
 */
function tableClausePatchable(group: Token[], clauseAt: number): boolean {
  if (!group.length) return false;
  if (TABLE_CONSTRAINT_HEADS.some((w) => isWord(group[0], w))) return false;
  let depth = 0;
  for (let i = 0; i < group.length; i++) {
    const t = group[i];
    if (t.text === '(') depth++;
    else if (t.text === ')') depth--;
    else if (depth === 0 && (isWord(t, 'GENERATED') || isWord(t, 'CHECK'))) return false;
    if (i === clauseAt && depth !== 0) return false;
  }
  return true;
}

/**
 * An index-column entry is patchable when it is exactly a plain column
 * name, the collation clause, and optional ASC/DESC / NULLS FIRST|LAST.
 * Anything else (expression, function call, operator) is not.
 */
function indexClausePatchable(group: Token[], clauseAt: number): boolean {
  const head = group[0];
  if (!head || (head.kind !== 'word' && head.kind !== 'quoted')) return false;
  if (clauseAt !== 1) return false;
  const rest = group.slice(clauseAt + 2);
  const words = rest.map((t) => (t.kind === 'word' ? t.text.toUpperCase() : ''));
  return (
    words.length === 0 ||
    (words.length === 1 && (words[0] === 'ASC' || words[0] === 'DESC')) ||
    (words.length === 2 && words[0] === 'NULLS' && (words[1] === 'FIRST' || words[1] === 'LAST')) ||
    (words.length === 3 &&
      (words[0] === 'ASC' || words[0] === 'DESC') &&
      words[1] === 'NULLS' &&
      (words[2] === 'FIRST' || words[2] === 'LAST'))
  );
}

interface SchemaRow {
  rowid: number;
  type: string;
  name: string;
  tbl_name: string;
  sql: string;
}

const unsupported = (row: SchemaRow, why: string): Error =>
  new Error(
    `This package's database uses Anki's unicase collation in a place this app cannot safely ` +
      `read (${why} in ${row.type} "${row.name}"), so the import was stopped and nothing was imported`,
  );

/**
 * Classifies one schema row. Returns the rewritten SQL when every
 * unicase clause in it is patchable, null when it has none, and throws
 * when any clause sits in an unsupported context.
 */
function classify(row: SchemaRow): string | null {
  const tokens = sig(tokenize(row.sql));
  const clauses = unicaseClauses(tokens);
  if (!clauses.length) return null;
  if (row.type !== 'table' && row.type !== 'index') {
    throw unsupported(row, 'a view or trigger');
  }
  const open = tokens.findIndex((t) => t.text === '(');
  const span = open === -1 ? null : parenGroups(tokens, open);
  if (!span) throw unsupported(row, 'an unrecognized definition');
  // A partial index's WHERE clause is outside the column list; a
  // unicase clause there (or anywhere outside the list) is unsupported.
  for (const clause of clauses) {
    if (clause.at <= open || clause.at >= span.after - 1) {
      throw unsupported(row, row.type === 'index' ? 'a partial index or outside the column list' : 'outside the column list');
    }
  }
  // Map each clause to its top-level group and position within it.
  let offset = open + 1;
  const groupStarts: number[] = [];
  for (const group of span.groups) {
    groupStarts.push(offset);
    offset += group.length + 1; // group tokens plus the comma (or closing paren)
  }
  for (const clause of clauses) {
    const gi = span.groups.findIndex(
      (group, i) => clause.at >= groupStarts[i] && clause.at < groupStarts[i] + group.length,
    );
    if (gi === -1) throw unsupported(row, 'an unrecognized definition');
    const within = clause.at - groupStarts[gi];
    const ok =
      row.type === 'table'
        ? tableClausePatchable(span.groups[gi], within)
        : indexClausePatchable(span.groups[gi], within);
    if (!ok) {
      throw unsupported(
        row,
        row.type === 'table'
          ? 'a generated column, CHECK constraint, or table constraint'
          : 'an expression index',
      );
    }
  }
  // Rewrite only the collation-name tokens; every other byte of the
  // schema SQL (quoting, comments, literals) is preserved.
  let out = '';
  let pos = 0;
  for (const clause of clauses) {
    out += row.sql.slice(pos, clause.name.start) + 'BINARY';
    pos = clause.name.end;
  }
  return out + row.sql.slice(pos);
}

const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/**
 * Independent post-patch verification, using SQLite's own metadata and
 * query resolution rather than the rewriter's tokenizer:
 * (a) PRAGMA index_xinfo over every index of every table (including
 *     implicit primary-key indexes) reports no unicase collation;
 * (b) an ORDER BY probe on every column of every table forces SQLite
 *     to resolve that column's collation, which throws if a unicase
 *     clause survived on an unindexed column (deck_config.name).
 * A token rescan of the rewritten schema additionally asserts no
 * unicase clause remains anywhere (the only check available for an
 * unindexed column's declared collation; SQLite exposes no pragma
 * for it).
 */
function verifyPatched(db: Database): void {
  const tables = rows<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table'");
  for (const { name: table } of tables) {
    const indexes = rows<{ name: string }>(db, `PRAGMA index_list(${quoteIdent(table)})`);
    for (const { name: index } of indexes) {
      const cols = rows<{ coll: string | null }>(db, `PRAGMA index_xinfo(${quoteIdent(index)})`);
      for (const col of cols) {
        if (col.coll && col.coll.toLowerCase() === 'unicase') {
          throw new Error(
            `This package's database still references Anki's unicase collation after patching ` +
              `(index "${index}"), so the import was stopped and nothing was imported`,
          );
        }
      }
    }
    const columns = rows<{ name: string }>(db, `PRAGMA table_xinfo(${quoteIdent(table)})`);
    for (const { name: column } of columns) {
      // Throws "no such collation sequence" if the column's collation
      // does not resolve, even on an empty table.
      rows(db, `SELECT ${quoteIdent(column)} FROM ${quoteIdent(table)} ORDER BY ${quoteIdent(column)} LIMIT 1`);
    }
  }
  const schema = rows<{ sql: string }>(db, 'SELECT sql FROM sqlite_master WHERE sql IS NOT NULL');
  for (const { sql } of schema) {
    if (unicaseClauses(sig(tokenize(sql))).length) {
      throw new Error(
        `This package's database still references Anki's unicase collation after patching, ` +
          `so the import was stopped and nothing was imported`,
      );
    }
  }
}

/**
 * Rewrites unicase collation clauses to BINARY in the in-memory
 * database, rebuilds indexes, and verifies the result. Returns true
 * when a patch was applied; a database with no unicase clause (legacy
 * schema 11) is left untouched and returns false. Classification of
 * every clause finishes before anything is modified, so an unsupported
 * schema fails with the database exactly as opened. On any failure
 * the caller discards the database; it is never written back.
 */
export function patchUnicaseCollation(db: Database): boolean {
  const schema = rows<SchemaRow>(
    db,
    'SELECT rowid, type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL',
  );
  const rewrites: { rowid: number; sql: string }[] = [];
  for (const row of schema) {
    const rewritten = classify(row);
    if (rewritten !== null) rewrites.push({ rowid: row.rowid, sql: rewritten });
  }
  if (!rewrites.length) return false;
  try {
    db.run('PRAGMA writable_schema = ON');
    for (const { rowid, sql } of rewrites) {
      db.run('UPDATE sqlite_master SET sql = ? WHERE rowid = ?', [sql, rowid]);
    }
  } finally {
    // RESET turns schema writing off and reloads the schema in place,
    // so this same connection sees the rewritten definitions.
    db.run('PRAGMA writable_schema = RESET');
  }
  // Mandatory: index trees (including the tags WITHOUT ROWID primary
  // key) were built in unicase order; rebuild them under BINARY so
  // lookups and scans agree with the comparator SQLite now uses.
  db.run('REINDEX');
  verifyPatched(db);
  return true;
}
