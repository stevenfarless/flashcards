// Modern .apkg import and Anki's unicase collation (#259).
//
// The .apkg fixtures are real Anki 26.11 exports of one collection
// (tests/fixtures/generate-anki-26.11-fixtures.py): modern is
// collection.anki21b / schema 18 with COLLATE unicase name columns,
// legacy is schema 11. Importing both must produce the same decks,
// notes (exact casing), tags, and deck options.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'sql.js';
import { describe, expect, it } from 'vitest';
import { Collection } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { importApkg } from '../src/importers/apkg';
import { getSql, rows } from '../src/importers/sqljs';
import { patchUnicaseCollation } from '../src/importers/unicase';

const fixture = (name: string) => new Uint8Array(readFileSync(join(process.cwd(), 'tests/fixtures', name)));

async function freshCol() {
  const col = new Collection(new MemoryPersistence());
  await col.load();
  return col;
}

describe('real Anki 26.11 modern vs legacy export (#259)', () => {
  it('imports the modern package and matches the legacy import', async () => {
    const modernCol = await freshCol();
    const modern = await importApkg(modernCol, fixture('anki-26.11-modern.apkg'));
    const legacyCol = await freshCol();
    const legacy = await importApkg(legacyCol, fixture('anki-26.11-legacy.apkg'));

    expect(modern.format).toBe('anki21b');
    expect(modern.notesAdded).toBe(5);
    expect(modern.cards).toBe(5);
    expect(legacy.notesAdded).toBe(5);
    expect(legacy.cards).toBe(5);

    const shape = (col: Collection) => ({
      decks: [...col.decks.values()].map((d) => d.name).sort(),
      notes: [...col.notes.values()]
        .map((n) => ({ fields: n.fields, tags: [...n.tags].sort() }))
        .sort((a, b) => a.fields[0].localeCompare(b.fields[0])),
    });
    expect(shape(modernCol)).toEqual(shape(legacyCol));

    // Exact casing survives: eszett, dotted capital I, final sigma,
    // and the literal text COLLATE unicase in a note field.
    const fronts = [...modernCol.notes.values()].map((n) => n.fields[0]);
    expect(fronts).toContain('Straße front');
    expect(fronts).toContain('STRASSE front');
    expect(fronts).toContain('İstanbul front');
    expect(fronts).toContain('Σίσυφος');
    expect(fronts).toContain('COLLATE unicase');
    const literal = [...modernCol.notes.values()].find((n) => n.fields[0] === 'COLLATE unicase')!;
    expect(literal.fields[1]).toBe('note field byte identical COLLATE unicase');
    expect(modernCol.deckByName('Straße Deck')).toBeDefined();
    expect(modernCol.deckByName('İSTANBUL')).toBeDefined();
    expect(modernCol.deckByName('Σίσυφος ς')).toBeDefined();
  });

  it('reads custom presets with and without FSRS weights from the modern package', async () => {
    const col = await freshCol();
    await importApkg(col, fixture('anki-26.11-modern.apkg'));

    const withFsrs = col.configs.get(col.deckByName('Straße Deck')!.configId)!;
    expect(withFsrs.name).toBe('Custom With FSRS');
    expect(withFsrs.newPerDay).toBe(7);
    expect(withFsrs.revPerDay).toBe(77);
    expect(withFsrs.desiredRetention).toBeCloseTo(0.85);
    expect(withFsrs.fsrsParams).toHaveLength(21);
    expect(withFsrs.fsrsParams[0]).toBeCloseTo(0.4);
    expect(withFsrs.fsrsParams[20]).toBeCloseTo(0.6);

    const noFsrs = col.configs.get(col.deckByName('İSTANBUL')!.configId)!;
    expect(noFsrs.name).toBe('Custom No FSRS');
    expect(noFsrs.newPerDay).toBe(3);
    expect(noFsrs.revPerDay).toBe(33);
    expect(noFsrs.fsrsParams).toEqual([]);
  });
});

/**
 * Builds a database whose schema text declares COLLATE unicase the way
 * Anki's does. sql.js refuses to create such a schema directly, so the
 * DDL is created with a placeholder collation and the schema text is
 * swapped afterwards; `physical` picks the collation the index trees
 * are actually built in before the swap.
 */
async function unicaseDb(ddl: string[], physical = 'BINARY'): Promise<Database> {
  const SQL = await getSql();
  const db = new SQL.Database();
  for (const stmt of ddl) db.run(stmt.replaceAll('unicase', physical));
  db.run('PRAGMA writable_schema = ON');
  db.run(`UPDATE sqlite_master SET sql = replace(sql, '${physical}', 'unicase') WHERE sql LIKE '%${physical}%'`);
  db.run('PRAGMA writable_schema = RESET');
  return db;
}

const schemaSql = (db: Database) =>
  rows<{ name: string; sql: string }>(db, 'SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name');

describe('patchUnicaseCollation', () => {
  it('is a no-op on a legacy schema with no unicase clause', async () => {
    const SQL = await getSql();
    const db = new SQL.Database();
    db.run('CREATE TABLE notes (id integer primary key, flds text)');
    const before = schemaSql(db);
    expect(patchUnicaseCollation(db)).toBe(false);
    expect(schemaSql(db)).toEqual(before);
    db.close();
  });

  it('rebuilds WITHOUT ROWID primary keys and plain indexes under BINARY', async () => {
    const SQL = await getSql();
    const db2 = new SQL.Database();
    db2.run('CREATE TABLE tags (tag text NOT NULL PRIMARY KEY COLLATE NOCASE, usn integer) WITHOUT ROWID');
    db2.run('CREATE TABLE decks (id integer PRIMARY KEY, name text)');
    db2.run('CREATE INDEX ix_decks_name ON decks (name COLLATE NOCASE)');
    for (const tag of ['b', 'A', 'a2', 'B2', 'Straße', 'STRASSE']) {
      db2.run('INSERT INTO tags VALUES (?, 0)', [tag]);
    }
    db2.run("INSERT INTO decks VALUES (1, 'b'), (2, 'A')");
    db2.run('PRAGMA writable_schema = ON');
    db2.run("UPDATE sqlite_master SET sql = replace(sql, 'NOCASE', 'unicase') WHERE sql LIKE '%NOCASE%'");
    db2.run('PRAGMA writable_schema = RESET');

    expect(patchUnicaseCollation(db2)).toBe(true);
    const tags = rows<{ tag: string }>(db2, 'SELECT tag FROM tags').map((r) => r.tag);
    expect(tags).toEqual([...tags].sort());
    for (const tag of ['b', 'A', 'a2', 'B2', 'Straße', 'STRASSE']) {
      expect(rows(db2, 'SELECT tag FROM tags WHERE tag = ?', [tag])).toEqual([{ tag }]);
    }
    const xinfo = rows<{ coll: string }>(db2, "PRAGMA index_xinfo('ix_decks_name')");
    expect(xinfo[0].coll.toLowerCase()).toBe('binary');
    const pk = rows<{ name: string }>(db2, "PRAGMA index_list('tags')");
    const pkInfo = rows<{ coll: string }>(db2, `PRAGMA index_xinfo('${pk[0].name}')`);
    expect(pkInfo[0].coll.toLowerCase()).toBe('binary');
    expect(rows(db2, 'PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
    db2.close();
  });

  // Every spelling SQLite accepts for the collation name is a real
  // clause and must be rewritten: bare, double-quoted, backticked,
  // bracketed, and string-literal, with comments between COLLATE and
  // the name. Only the name token changes; the rest of the schema
  // text, comments included, is preserved.
  it.each([
    ['bare', 'CREATE TABLE t (name text COLLATE unicase)', 'CREATE TABLE t (name text COLLATE BINARY)'],
    ['double-quoted', 'CREATE TABLE t (name text COLLATE "unicase")', 'CREATE TABLE t (name text COLLATE BINARY)'],
    ['backticked', 'CREATE TABLE t (name text COLLATE `unicase`)', 'CREATE TABLE t (name text COLLATE BINARY)'],
    ['bracketed', 'CREATE TABLE t (name text COLLATE [unicase])', 'CREATE TABLE t (name text COLLATE BINARY)'],
    ['string-literal', "CREATE TABLE t (name text COLLATE 'unicase')", 'CREATE TABLE t (name text COLLATE BINARY)'],
    [
      'block comment before the name',
      'CREATE TABLE t (name text COLLATE /* keep */ unicase)',
      'CREATE TABLE t (name text COLLATE /* keep */ BINARY)',
    ],
    [
      'line comment before the name',
      'CREATE TABLE t (name text COLLATE -- keep\n unicase)',
      'CREATE TABLE t (name text COLLATE -- keep\n BINARY)',
    ],
    [
      'quoted name in an index',
      'CREATE TABLE t (name text)',
      'CREATE TABLE t (name text)',
      'CREATE INDEX i ON t (name COLLATE "unicase")',
      'CREATE INDEX i ON t (name COLLATE BINARY)',
    ],
  ])('patches a %s collation name', async (_label, ddl, expected, indexDdl?, expectedIndex?) => {
    const db = await unicaseDb(indexDdl ? [ddl, indexDdl] : [ddl]);
    expect(patchUnicaseCollation(db)).toBe(true);
    const byName = new Map(schemaSql(db).map((r) => [r.name, r.sql]));
    expect(byName.get('t')).toBe(expected);
    if (expectedIndex) expect(byName.get('i')).toBe(expectedIndex);
    db.close();
  });

  it('leaves literal and quoted-identifier COLLATE unicase text byte-identical', async () => {
    // A real clause on name, beside the same words in a DEFAULT string
    // literal and in a quoted column name: only the clause is rewritten.
    const db = await unicaseDb([
      "CREATE TABLE t (\"COLLATE unicase\" text DEFAULT 'COLLATE unicase', name text COLLATE unicase)",
    ]);
    expect(patchUnicaseCollation(db)).toBe(true);
    expect(schemaSql(db)).toEqual([
      { name: 't', sql: "CREATE TABLE t (\"COLLATE unicase\" text DEFAULT 'COLLATE unicase', name text COLLATE BINARY)" },
    ]);
    db.run("INSERT INTO t (name) VALUES ('x')");
    expect(rows(db, 'SELECT "COLLATE unicase" AS v FROM t')).toEqual([{ v: 'COLLATE unicase' }]);
    db.close();

    // With no real clause at all, the literal alone is a no-op.
    const SQL = await getSql();
    const literalOnly = new SQL.Database();
    literalOnly.run("CREATE TABLE t (note text DEFAULT 'COLLATE unicase')");
    const before = schemaSql(literalOnly);
    expect(patchUnicaseCollation(literalOnly)).toBe(false);
    expect(schemaSql(literalOnly)).toEqual(before);
    literalOnly.close();
  });

  it.each([
    ['view', ['CREATE TABLE t (name text)', 'CREATE VIEW v AS SELECT name COLLATE unicase AS n FROM t']],
    [
      'trigger',
      [
        'CREATE TABLE t (name text)',
        "CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT RAISE(ABORT, 'x') WHERE NEW.name COLLATE unicase = 'a'; END",
      ],
    ],
    ['generated column', ['CREATE TABLE t (name text, shout text GENERATED ALWAYS AS (name) COLLATE unicase)']],
    ['CHECK constraint', ["CREATE TABLE t (name text CHECK (name COLLATE unicase <> ''))"]],
    ['table constraint', ['CREATE TABLE t (name text, PRIMARY KEY (name COLLATE unicase)) WITHOUT ROWID']],
    [
      'partial index',
      ['CREATE TABLE t (name text, flag integer)', 'CREATE INDEX i ON t (name) WHERE name COLLATE unicase <> \'\''],
    ],
    ['expression index', ['CREATE TABLE t (name text)', 'CREATE INDEX i ON t ((name COLLATE unicase))']],
    // The clause is in the column list, but the trailing WHERE makes
    // it a partial index: row selection could depend on the collation.
    [
      'partial index with the clause in its column list',
      ['CREATE TABLE t (name text, flag integer)', 'CREATE INDEX i ON t (name COLLATE unicase) WHERE flag <> 0'],
    ],
    // Generated column without the GENERATED ALWAYS keywords.
    ['generated-column shorthand', ['CREATE TABLE t (name text, shout text AS (name) COLLATE unicase)']],
    [
      'generated-column shorthand, stored',
      ['CREATE TABLE t (name text, shout text AS (name) STORED COLLATE unicase)'],
    ],
    // A string-literal collation name is a real clause, so it is
    // rejected in unsupported shapes just like the bare spelling.
    ['view with a string-literal collation name', ['CREATE TABLE t (name text)', "CREATE VIEW v AS SELECT name COLLATE 'unicase' AS n FROM t"]],
    [
      'partial index with a string-literal collation name',
      ['CREATE TABLE t (name text, flag integer)', "CREATE INDEX i ON t (name) WHERE name COLLATE 'unicase' <> ''"],
    ],
    [
      'generated-column shorthand with a string-literal collation name',
      ['CREATE TABLE t (name text, shout text AS (name) COLLATE \'unicase\')'],
    ],
  ])('fails loudly and modifies nothing for a unicase clause in a %s', async (_label, ddl) => {
    const db = await unicaseDb(ddl);
    const before = schemaSql(db);
    expect(() => patchUnicaseCollation(db)).toThrow(/unicase collation in a place/);
    expect(schemaSql(db)).toEqual(before);
    db.close();
  });

  it('classifies every clause before modifying any row', async () => {
    const db = await unicaseDb([
      'CREATE TABLE decks (id integer PRIMARY KEY, name text COLLATE unicase)',
      'CREATE VIEW v AS SELECT name COLLATE unicase AS n FROM decks',
    ]);
    const before = schemaSql(db);
    expect(() => patchUnicaseCollation(db)).toThrow(/unicase/);
    expect(schemaSql(db)).toEqual(before);
    db.close();
  });
});
