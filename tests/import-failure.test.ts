import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { Collection, DEFAULT_DECK_ID } from '../src/core/collection';
import { MemoryPersistence, type StoreName } from '../src/core/db';
import { NT_BASIC } from '../src/core/notetypes';
import { importApkg } from '../src/importers/apkg';
import { makeBackup, restoreBackup } from '../src/importers/backup';
import { importCsv } from '../src/importers/csv';
import { importErrorMessage } from '../src/importers/importError';
import { ImportLimitError } from '../src/importers/limits';
import { getSql } from '../src/importers/sqljs';

/**
 * Issue #272: an import whose save aborted left a partially created deck
 * (and its notes/cards/media/journal entries) in the live collection until
 * reload, and the queued writes could still persist on a later flush.
 * These tests inject the save failure at the persistence boundary.
 */
class AbortWritePersistence extends MemoryPersistence {
  failWrites = false;
  writeCount = 0;
  override async write(
    puts: Map<StoreName, Map<IDBValidKey, unknown>>,
    dels: Map<StoreName, Set<IDBValidKey>>,
  ): Promise<void> {
    this.writeCount++;
    if (this.failWrites) throw new DOMException('AbortError', 'AbortError');
    return super.write(puts, dels);
  }
}

const BASIC_ID = 1111111111111;
const DECK_ID = 3333333333331;

/** Minimal legacy package: one deck, one note, one card, one media file. */
async function buildApkg(): Promise<Uint8Array> {
  const SQL = await getSql();
  const db = new SQL.Database();
  db.run(`CREATE TABLE col (id integer primary key, crt integer, mod integer, scm integer, ver integer, dty integer, usn integer, ls integer, conf text, models text, decks text, dconf text, tags text);
CREATE TABLE notes (id integer primary key, guid text, mid integer, mod integer, usn integer, tags text, flds text, sfld integer, csum integer, flags integer, data text);
CREATE TABLE cards (id integer primary key, nid integer, did integer, ord integer, mod integer, usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer, lapses integer, left integer, odue integer, odid integer, flags integer, data text);
CREATE TABLE revlog (id integer primary key, cid integer, usn integer, ease integer, ivl integer, lastIvl integer, factor integer, time integer, type integer);
CREATE TABLE graves (usn integer, oid integer, type integer);`);
  const models = {
    [BASIC_ID]: {
      id: BASIC_ID,
      name: 'Basic Test',
      type: 0,
      flds: [
        { name: 'Front', ord: 0 },
        { name: 'Back', ord: 1 },
      ],
      tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' }],
      css: '',
      sortf: 0,
    },
  };
  const decks = {
    '1': { id: 1, name: 'Default', conf: 1, dyn: 0 },
    [DECK_ID]: { id: DECK_ID, name: 'Imported Deck', conf: 1, dyn: 0 },
  };
  db.run('INSERT INTO col VALUES (1, 1735689600, 0, 0, 11, 0, 0, 0, "{}", ?, ?, "{}", "{}")', [
    JSON.stringify(models),
    JSON.stringify(decks),
  ]);
  db.run('INSERT INTO notes VALUES (1700000000001, "g-imported", ?, 1700000000, 0, "", ?, 0, 0, 0, "")', [
    BASIC_ID,
    'Q imported\x1fA imported <img src="pic.png">',
  ]);
  db.run(
    'INSERT INTO cards VALUES (1800000000001, 1700000000001, ?, 0, 1700000000, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, "")',
    [DECK_ID],
  );
  const dbBytes = db.export();
  db.close();
  return zipSync({
    'collection.anki2': dbBytes,
    media: new TextEncoder().encode(JSON.stringify({ '0': 'pic.png' })),
    '0': new Uint8Array([137, 80, 78, 71]),
  });
}

async function loadedCol(persistence: AbortWritePersistence) {
  const col = new Collection(persistence);
  col.clock = () => 1_700_000_000_000;
  await col.load();
  await col.flush();
  return col;
}

describe('failed import leaves no partial state (#272)', () => {
  it('rolls back deck, note, card, media and journal when the save aborts', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    const existing = col.addNote(NT_BASIC, ['existing', 'keep'], [], DEFAULT_DECK_ID);
    await col.flush();
    const journalBefore = new Map(col.syncJournal);
    const decksBefore = new Set(col.decks.keys());

    persistence.failWrites = true;
    await expect(importApkg(col, await buildApkg())).rejects.toMatchObject({ name: 'AbortError' });

    // Nothing from the failed import is visible in the live collection.
    expect(col.deckByName('Imported Deck')).toBeUndefined();
    expect(new Set(col.decks.keys())).toEqual(decksBefore);
    expect(col.notes.size).toBe(1);
    expect(col.notes.has(existing.id)).toBe(true);
    expect(col.cards.size).toBe(1);
    expect(col.mediaNames.has('pic.png')).toBe(false);
    expect(col.syncJournal).toEqual(journalBefore);

    // The failed writes are not re-queued: a later successful flush (the
    // next ordinary edit) must not silently persist the failed import.
    persistence.failWrites = false;
    col.addNote(NT_BASIC, ['after', 'failure'], [], DEFAULT_DECK_ID);
    await col.flush();
    const reloaded = new Collection(persistence);
    await reloaded.load();
    expect(reloaded.deckByName('Imported Deck')).toBeUndefined();
    expect(reloaded.notes.size).toBe(2);
    expect(reloaded.mediaNames.has('pic.png')).toBe(false);
  });

  it('preserves unsaved work from before the import when the import fails', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    // An edit that has not been flushed yet when the import starts.
    const pending = col.addNote(NT_BASIC, ['unsaved', 'edit'], [], DEFAULT_DECK_ID);

    persistence.failWrites = true;
    await expect(importApkg(col, await buildApkg())).rejects.toMatchObject({ name: 'AbortError' });
    expect(col.notes.has(pending.id)).toBe(true);

    persistence.failWrites = false;
    await col.flush();
    const reloaded = new Collection(persistence);
    await reloaded.load();
    expect(reloaded.notes.has(pending.id)).toBe(true);
    expect(reloaded.deckByName('Imported Deck')).toBeUndefined();
  });

  it('restores a note the failed import had updated in place', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    // First import succeeds, so the note exists with its GUID.
    await importApkg(col, await buildApkg());
    const note = col.noteByGuid('g-imported')!;
    expect(note.fields[0]).toBe('Q imported');
    const journalBefore = new Map(col.syncJournal);

    persistence.failWrites = true;
    await expect(importApkg(col, await buildApkg())).rejects.toMatchObject({ name: 'AbortError' });
    expect(col.noteByGuid('g-imported')!.fields[0]).toBe('Q imported');
    expect(col.syncJournal).toEqual(journalBefore);
  });

  it('does not persist anything mid-import: one write commits the whole import', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    persistence.writeCount = 0;
    await importApkg(col, await buildApkg());
    expect(persistence.writeCount).toBe(1);
    expect(col.deckByName('Imported Deck')).toBeDefined();
  });

  it('rolls back a failed CSV import, including decks it created', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    persistence.failWrites = true;
    await expect(
      importCsv(col, '#deck column:3\nfront\tback\tCsv Deck\n', {
        deckId: DEFAULT_DECK_ID,
        notetypeId: NT_BASIC,
        html: false,
        hasHeader: false,
        tagsColumn: 0,
        extraTags: [],
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(col.deckByName('Csv Deck')).toBeUndefined();
    expect(col.notes.size).toBe(0);
  });

  it('rolls back a failed backup merge', async () => {
    const source = new Collection(new MemoryPersistence());
    source.clock = () => 1_700_000_100_000;
    await source.load();
    source.addNote(NT_BASIC, ['merged', 'note'], [], DEFAULT_DECK_ID);
    await source.flush();
    const backup = await makeBackup(source);

    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    persistence.failWrites = true;
    await expect(restoreBackup(col, backup, false)).rejects.toMatchObject({ name: 'AbortError' });
    expect(col.notes.size).toBe(0);
  });
});

describe('import failure message (#272)', () => {
  it('never shows a raw AbortError; it gives a cause and a next step', () => {
    const msg = importErrorMessage(new DOMException('AbortError', 'AbortError'));
    expect(msg).not.toContain('AbortError');
    expect(msg).toMatch(/interrupted saving/);
    expect(msg).toMatch(/Nothing was imported/);
    expect(msg).toMatch(/try again/);
  });

  it('maps quota exhaustion to freeing space, not to "changes are kept"', () => {
    const msg = importErrorMessage(new DOMException('QuotaExceededError', 'QuotaExceededError'));
    expect(msg).not.toContain('QuotaExceededError');
    expect(msg).toMatch(/not enough storage space/);
    expect(msg).toMatch(/Nothing was imported/);
    expect(msg).toMatch(/Free up space/);
  });

  it('maps an unreadable file and a damaged JSON file', () => {
    expect(importErrorMessage(new DOMException('x', 'NotReadableError'))).toMatch(/could not be read/);
    const syntax = importErrorMessage(new SyntaxError('Unexpected token < in JSON'));
    expect(syntax).not.toContain('Unexpected token');
    expect(syntax).toMatch(/damaged/);
    expect(syntax).toMatch(/Nothing was imported/);
  });

  it('keeps the importers\' own plain-language errors and adds the outcome', () => {
    const msg = importErrorMessage(new Error('No Anki collection found in this package'));
    expect(msg).toBe(
      'Import failed: No Anki collection found in this package. Nothing was imported. Check the file and try again.',
    );
    const limit = importErrorMessage(
      new ImportLimitError('This package has 10 notes, over the 1-note limit.'),
    );
    expect(limit).toContain('over the 1-note limit');
    expect(limit).toContain('Nothing was imported');
  });

  it('does not leak unexpected exception text', () => {
    const msg = importErrorMessage(new TypeError('Cannot read properties of undefined (reading "id")'));
    expect(msg).not.toContain('Cannot read properties');
    expect(msg).toMatch(/Nothing was imported/);
    expect(msg).toMatch(/Try again/);
    expect(importErrorMessage('AbortError')).not.toContain('AbortError');
    expect(importErrorMessage(undefined)).toMatch(/Nothing was imported/);
  });
});
