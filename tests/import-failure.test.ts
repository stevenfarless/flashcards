import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { Collection, DEFAULT_DECK_ID, ImportInProgressError } from '../src/core/collection';
import { MemoryPersistence, type StoreName } from '../src/core/db';
import { NT_BASIC } from '../src/core/notetypes';
import { importApkg } from '../src/importers/apkg';
import { makeBackup, restoreBackup } from '../src/importers/backup';
import { importCsv } from '../src/importers/csv';
import { importErrorMessage } from '../src/importers/importError';
import { ImportLimitError } from '../src/importers/limits';
import { getSql } from '../src/importers/sqljs';
import type { FirestoreBackend, FirestoreDocSnapshot } from '../src/sync/firestoreBackend';
import { FirestoreSyncClient, eventToWire } from '../src/sync/firestoreTransport';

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

/** A promise the test releases by hand, to hold an import open mid-flight. */
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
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

describe('concurrent imports cannot defeat atomicity (#272)', () => {
  it('rejects a second import while the first runs; the first completes cleanly', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    const held = gate();
    let firstNoteId = 0;
    const first = col.importAtomically(async () => {
      firstNoteId = col.addNote(NT_BASIC, ['first', 'import'], [], DEFAULT_DECK_ID).id;
      await held.promise;
    });
    expect(col.isImporting).toBe(true);

    // The second import never runs its body: it cannot report success
    // for writes the first import's commit or rollback would decide.
    let secondRan = false;
    const second = col.importAtomically(async () => {
      secondRan = true;
      col.addNote(NT_BASIC, ['second', 'import'], [], DEFAULT_DECK_ID);
    });
    await expect(second).rejects.toBeInstanceOf(ImportInProgressError);
    await expect(second).rejects.toThrow(/already in progress/);
    expect(secondRan).toBe(false);

    held.release();
    await first;
    expect(col.isImporting).toBe(false);
    expect(col.notes.has(firstNoteId)).toBe(true);
    expect(col.notes.size).toBe(1);
    const reloaded = new Collection(persistence);
    await reloaded.load();
    expect(reloaded.notes.size).toBe(1);
    expect(reloaded.notes.has(firstNoteId)).toBe(true);
  });

  it('rejects a second import while the first runs; the first rolls back cleanly', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    const existing = col.addNote(NT_BASIC, ['existing', 'keep'], [], DEFAULT_DECK_ID);
    await col.flush();
    const held = gate();
    const first = col.importAtomically(async () => {
      col.addNote(NT_BASIC, ['doomed', 'import'], [], DEFAULT_DECK_ID);
      await held.promise;
      throw new DOMException('AbortError', 'AbortError');
    });
    await expect(
      col.importAtomically(async () => {
        col.addNote(NT_BASIC, ['second', 'import'], [], DEFAULT_DECK_ID);
      }),
    ).rejects.toBeInstanceOf(ImportInProgressError);

    held.release();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(col.isImporting).toBe(false);
    expect(col.notes.size).toBe(1);
    expect(col.notes.has(existing.id)).toBe(true);

    // The lock is released: a later import runs normally.
    await col.importAtomically(async () => {
      col.addNote(NT_BASIC, ['after', 'rollback'], [], DEFAULT_DECK_ID);
    });
    expect(col.notes.size).toBe(2);
  });

  it('rejects a backup replace (and merge) started during an import', async () => {
    const source = new Collection(new MemoryPersistence());
    source.clock = () => 1_700_000_100_000;
    await source.load();
    source.addNote(NT_BASIC, ['replacement', 'data'], [], DEFAULT_DECK_ID);
    await source.flush();
    const backup = await makeBackup(source);

    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    const existing = col.addNote(NT_BASIC, ['existing', 'keep'], [], DEFAULT_DECK_ID);
    await col.flush();
    const held = gate();
    let importedId = 0;
    const first = col.importAtomically(async () => {
      importedId = col.addNote(NT_BASIC, ['running', 'import'], [], DEFAULT_DECK_ID).id;
      await held.promise;
    });

    await expect(restoreBackup(col, backup, true)).rejects.toBeInstanceOf(ImportInProgressError);
    await expect(restoreBackup(col, backup, false)).rejects.toBeInstanceOf(ImportInProgressError);

    held.release();
    await first;
    // Neither restore landed over the running import, and the import
    // committed on top of the pre-existing collection.
    expect(col.notes.has(existing.id)).toBe(true);
    expect(col.notes.has(importedId)).toBe(true);
    expect(col.notes.size).toBe(2);
  });

  it('rejects an import started during a backup replace', async () => {
    const source = new Collection(new MemoryPersistence());
    source.clock = () => 1_700_000_100_000;
    await source.load();
    const replacement = source.addNote(NT_BASIC, ['replacement', 'data'], [], DEFAULT_DECK_ID);
    await source.flush();
    const backup = await makeBackup(source);

    // Hold the replace open at its persistence commit.
    const held = gate();
    let entered!: () => void;
    const enteredCommit = new Promise<void>((resolve) => {
      entered = resolve;
    });
    class HeldReplacePersistence extends AbortWritePersistence {
      override async replaceAll(puts: Parameters<MemoryPersistence['replaceAll']>[0]): Promise<void> {
        entered();
        await held.promise;
        return super.replaceAll(puts);
      }
    }
    const persistence = new HeldReplacePersistence();
    const col = await loadedCol(persistence);
    col.addNote(NT_BASIC, ['existing', 'gone'], [], DEFAULT_DECK_ID);
    await col.flush();

    const restore = restoreBackup(col, backup, true);
    await enteredCommit;
    expect(col.isImporting).toBe(true);
    await expect(
      col.importAtomically(async () => {
        col.addNote(NT_BASIC, ['racing', 'import'], [], DEFAULT_DECK_ID);
      }),
    ).rejects.toBeInstanceOf(ImportInProgressError);

    held.release();
    await restore;
    expect(col.isImporting).toBe(false);
    expect(col.notes.size).toBe(1);
    expect(col.notes.has(replacement.id)).toBe(true);
  });

  it('holds the exclusion across backup replace staging, not just commit', async () => {
    const source = new Collection(new MemoryPersistence());
    source.clock = () => 1_700_000_100_000;
    await source.load();
    const replacement = source.addNote(NT_BASIC, ['replacement', 'data'], [], DEFAULT_DECK_ID);
    await source.putMedia('pic.png', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
    await source.flush();
    const backup = await makeBackup(source);
    expect(backup.media).toHaveLength(1);

    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    col.addNote(NT_BASIC, ['existing', 'gone'], [], DEFAULT_DECK_ID);
    await col.flush();

    // Hold the replace open inside staging: the staged collection's
    // media write waits on the gate. The exclusion must already be
    // held here — checking only at entry and at commit let an import
    // start and succeed during staging, and the commit then silently
    // wiped it.
    const held = gate();
    let entered!: () => void;
    const enteredStaging = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const originalPutMedia = Collection.prototype.putMedia;
    Collection.prototype.putMedia = async function (this: Collection, name: string, data: Blob) {
      if (this !== col) {
        entered();
        await held.promise;
      }
      return originalPutMedia.call(this, name, data);
    };
    try {
      const restore = restoreBackup(col, backup, true);
      await enteredStaging;
      expect(col.isImporting).toBe(true);

      let importRan = false;
      await expect(
        col.importAtomically(async () => {
          importRan = true;
          col.addNote(NT_BASIC, ['racing', 'import'], [], DEFAULT_DECK_ID);
        }),
      ).rejects.toBeInstanceOf(ImportInProgressError);
      expect(importRan).toBe(false);
      // A second replace staging at the same time is refused too.
      await expect(restoreBackup(col, backup, true)).rejects.toBeInstanceOf(ImportInProgressError);
      await expect(restoreBackup(col, backup, false)).rejects.toBeInstanceOf(ImportInProgressError);

      held.release();
      await restore;
    } finally {
      Collection.prototype.putMedia = originalPutMedia;
    }
    expect(col.isImporting).toBe(false);
    expect(col.notes.size).toBe(1);
    expect(col.notes.has(replacement.id)).toBe(true);
    expect(col.mediaNames.has('pic.png')).toBe(true);

    // The lock is released: a later import runs normally.
    await col.importAtomically(async () => {
      col.addNote(NT_BASIC, ['after', 'replace'], [], DEFAULT_DECK_ID);
    });
    expect(col.notes.size).toBe(2);
  });

  it('rejects an import started inside a transaction instead of dropping atomicity', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    let ran = false;
    let attempt: Promise<void> | undefined;
    col.transact('Edit', () => {
      attempt = col.importAtomically(async () => {
        ran = true;
      });
    });
    await expect(attempt).rejects.toBeInstanceOf(ImportInProgressError);
    expect(ran).toBe(false);
    expect(col.isImporting).toBe(false);
  });
});

describe('in-flight sync stops at phase boundaries when an import interrupts it (#272)', () => {
  /**
   * Recording backend stub. Hooks run inside a phase so a test can
   * start a held import mid-run and observe which later phases the
   * run refuses to start.
   */
  class StubBackend implements FirestoreBackend {
    writeEventCalls = 0;
    writeRecordCalls: string[] = [];
    queryCalls: string[] = [];
    queryByDeviceCalls = 0;
    onWriteEvents: (() => void) | null = null;
    onWriteRecords: (() => void) | null = null;
    onQuery:
      | ((collection: string) => Promise<FirestoreDocSnapshot[] | null> | FirestoreDocSnapshot[] | null)
      | null = null;
    onQueryEventsByDevice: (() => FirestoreDocSnapshot[]) | null = null;

    async writeEvents(): Promise<void> {
      this.writeEventCalls++;
      this.onWriteEvents?.();
    }
    async getEventDocs(): Promise<Map<string, FirestoreDocSnapshot | null>> {
      return new Map();
    }
    async getDoc(): Promise<FirestoreDocSnapshot | null> {
      return null;
    }
    async writeRecords(collection: string): Promise<void> {
      this.writeRecordCalls.push(collection);
      this.onWriteRecords?.();
    }
    async deleteDocs(): Promise<void> {}
    async queryCollection(collection: string): Promise<FirestoreDocSnapshot[]> {
      this.queryCalls.push(collection);
      return (await this.onQuery?.(collection)) ?? [];
    }
    async queryEventsByDevice(): Promise<FirestoreDocSnapshot[]> {
      this.queryByDeviceCalls++;
      return this.onQueryEventsByDevice?.() ?? [];
    }
  }

  /** Starts a held import adding one note; returns its release + promise. */
  function heldImport(col: Collection) {
    const held = gate();
    let noteId = 0;
    const promise = col.importAtomically(async () => {
      noteId = col.addNote(NT_BASIC, ['imported', 'mid-sync'], [], DEFAULT_DECK_ID).id;
      await held.promise;
    });
    return { ...held, promise, noteId: () => noteId };
  }

  it('bails before pushRecords when an import starts during pushEvents', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    const note = col.addNote(NT_BASIC, ['question', 'answer'], [], DEFAULT_DECK_ID);
    await col.flush();
    // A pending review event, so pushEvents has a batch to write.
    await col.answer(col.cardsOfNote(note.id)[0].id, 3, 0);
    await col.flush();

    const backend = new StubBackend();
    const client = new FirestoreSyncClient(col, 'user-1', { backend });
    let running: ReturnType<typeof heldImport> | null = null;
    backend.onWriteEvents = () => {
      backend.onWriteEvents = null;
      running = heldImport(col);
    };

    await client.sync();
    // The pre-import event pushed; the partial journal did not, and
    // no pull started over the running import.
    expect(backend.writeEventCalls).toBe(1);
    expect(backend.writeRecordCalls).toEqual([]);
    expect(backend.queryCalls).toEqual([]);
    expect(client.status.state).toBe('pending');

    running!.release();
    await running!.promise;
    // The follow-up run (post-import emit / interval) pushes the
    // committed import and pulls.
    await client.sync();
    expect(backend.writeRecordCalls).toContain('notes');
    expect(backend.queryCalls.length).toBeGreaterThan(0);
    expect(col.notes.has(running!.noteId())).toBe(true);
  });

  it('bails before pullAll when an import starts during pushRecords', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    col.addNote(NT_BASIC, ['question', 'answer'], [], DEFAULT_DECK_ID);
    await col.flush();

    const backend = new StubBackend();
    const client = new FirestoreSyncClient(col, 'user-1', { backend });
    let running: ReturnType<typeof heldImport> | null = null;
    backend.onWriteRecords = () => {
      backend.onWriteRecords = null;
      running = heldImport(col);
    };

    await client.sync();
    // Records from the pre-import snapshot pushed; the pull never
    // started, so nothing was applied over the import or cursor-
    // advanced past a state its rollback would discard.
    expect(backend.writeRecordCalls.length).toBeGreaterThan(0);
    expect(backend.queryCalls).toEqual([]);
    expect(client.status.state).toBe('pending');

    running!.release();
    await running!.promise;
    await client.sync();
    expect(backend.queryCalls.length).toBeGreaterThan(0);
    expect(col.notes.has(running!.noteId())).toBe(true);
  });

  it('does not apply or cursor-advance a pull page fetched as an import starts', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    col.addNote(NT_BASIC, ['question', 'answer'], [], DEFAULT_DECK_ID);
    await col.flush();
    const settingsBefore = { ...col.settings };

    const backend = new StubBackend();
    const client = new FirestoreSyncClient(col, 'user-1', { backend });
    let running: ReturnType<typeof heldImport> | null = null;
    let served = false;
    backend.onQuery = (collection) => {
      if (collection !== 'settings' || served) return null;
      served = true;
      running = heldImport(col);
      return [
        {
          id: 'settings',
          data: { ...settingsBefore, learnAheadMins: 99 },
          receivedAtMs: 1_700_000_500_000,
        },
      ];
    };

    await client.sync();
    // The settings page was fetched but not applied over the import,
    // and the settings cursor did not advance past it.
    expect(col.settings.learnAheadMins).toBe(settingsBefore.learnAheadMins);
    expect(client.getState().cursors.settings).toBeNull();

    running!.release();
    await running!.promise;
    // The follow-up run re-delivers and applies the page. (The stub
    // serves it only once, so re-arm it.)
    served = false;
    backend.onQuery = (collection) =>
      collection === 'settings'
        ? [{ id: 'settings', data: { ...settingsBefore, learnAheadMins: 99 }, receivedAtMs: 1_700_000_500_000 }]
        : null;
    await client.sync();
    expect(col.settings.learnAheadMins).toBe(99);
    expect(client.getState().cursors.settings).not.toBeNull();
  });

  // The bail is sticky: an import that starts AND finishes during a
  // phase still stops the run. A point-in-time isImporting check saw
  // no import at the boundary and acted on state gathered across it.
  // These tests stop the client inside the hook so the automatic
  // follow-up run cannot mask what the interrupted run itself did.

  it('applies no snapshot-guard deletions when an import completes during the guard pull', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    const existing = col.addNote(NT_BASIC, ['existing', 'keep'], [], DEFAULT_DECK_ID);
    await col.flush();
    // Offline past tombstone retention, so the run opens with the
    // snapshot guard. The stub server holds nothing live, so an
    // applied guard would delete every local record.
    const now = 1_700_000_000_000;
    col.firestoreSyncState = {
      ...col.firestoreSyncState,
      lastSyncAt: now - 91 * 24 * 60 * 60_000,
      lastFullSweep: now,
    };
    const backend = new StubBackend();
    const client = new FirestoreSyncClient(col, 'user-1', { backend, now: () => now });
    let importedId = 0;
    backend.onQuery = async (collection) => {
      if (collection !== 'tombstones') return null;
      backend.onQuery = null;
      // The import starts and commits while the guard pull is in
      // flight; its records are absent from the guard's live set.
      await col.importAtomically(async () => {
        importedId = col.addNote(NT_BASIC, ['imported', 'mid-guard'], [], DEFAULT_DECK_ID).id;
      });
      client.stop();
      return null;
    };

    await client.sync();
    // No guard deletions, no push, and the run did not record a
    // completed sync over the interrupted guard.
    expect(col.notes.has(existing.id)).toBe(true);
    expect(col.notes.has(importedId)).toBe(true);
    expect(col.notes.size).toBe(2);
    expect(backend.writeRecordCalls).toEqual([]);
    expect(client.getState().lastSyncAt).toBe(now - 91 * 24 * 60 * 60_000);
  });

  it('does not apply a pull page or end idle when an import completes during the fetch', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    col.addNote(NT_BASIC, ['question', 'answer'], [], DEFAULT_DECK_ID);
    await col.flush();
    const settingsBefore = { ...col.settings };
    const now = 1_700_000_000_000;
    col.firestoreSyncState = { ...col.firestoreSyncState, lastSyncAt: now - 1000, lastFullSweep: now };

    const backend = new StubBackend();
    const client = new FirestoreSyncClient(col, 'user-1', { backend, now: () => now });
    backend.onQuery = async (collection) => {
      if (collection !== 'settings') return null;
      backend.onQuery = null;
      await col.importAtomically(async () => {
        col.addNote(NT_BASIC, ['imported', 'mid-pull'], [], DEFAULT_DECK_ID);
      });
      client.stop();
      return [
        {
          id: 'settings',
          data: { ...settingsBefore, learnAheadMins: 99 },
          receivedAtMs: 1_700_000_500_000,
        },
      ];
    };

    await client.sync();
    // The page was skipped, not applied, and the cursor did not
    // advance past it; the run stopped instead of ending idle over
    // a pull that never happened.
    expect(col.settings.learnAheadMins).toBe(settingsBefore.learnAheadMins);
    expect(client.getState().cursors.settings).toBeNull();
    expect(client.getState().lastSyncAt).toBe(now - 1000);
    expect(client.status.state).not.toBe('idle');
  });

  it('does not mark a sweep done when an import completes during it', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    col.addNote(NT_BASIC, ['question', 'answer'], [], DEFAULT_DECK_ID);
    await col.flush();
    const now = 1_700_000_000_000;
    // Sweep due (lastFullSweep 0), guard not (synced a second ago).
    col.firestoreSyncState = { ...col.firestoreSyncState, lastSyncAt: now - 1000, lastFullSweep: 0 };

    const backend = new StubBackend();
    const client = new FirestoreSyncClient(col, 'user-1', { backend, now: () => now });
    let eventsQueries = 0;
    backend.onQuery = async (collection) => {
      // The pull queries events first; the sweep queries it again.
      if (collection !== 'events' || ++eventsQueries !== 2) return null;
      await col.importAtomically(async () => {
        col.addNote(NT_BASIC, ['imported', 'mid-sweep'], [], DEFAULT_DECK_ID);
      });
      client.stop();
      return null;
    };

    await client.sync();
    // The interrupted sweep is partial and must not be marked done;
    // the follow-up run re-sweeps.
    expect(eventsQueries).toBe(2);
    expect(client.getState().lastFullSweep).toBe(0);
    expect(client.getState().lastSyncAt).toBe(now - 1000);
  });

  it('re-records a gap whose fill a rollback discarded, and fills it on the next run', async () => {
    const persistence = new AbortWritePersistence();
    const col = await loadedCol(persistence);
    const note = col.addNote(NT_BASIC, ['question', 'answer'], [], DEFAULT_DECK_ID);
    await col.flush();
    const cardId = col.cardsOfNote(note.id)[0].id;
    await col.answer(cardId, 3, 0);
    await col.answer(cardId, 3, 0);
    await col.answer(cardId, 3, 0);
    await col.flush();
    const seq3 = [...col.events.values()].find((e) => e.deviceSequence === 3)!;
    // Sequence 3 never arrived on this device; the vector records
    // the gap below the max seen.
    col.events.delete(seq3.eventId);
    const now = 1_700_000_000_000;
    col.firestoreSyncState = {
      ...col.firestoreSyncState,
      lastSyncAt: now - 1000,
      lastFullSweep: now,
      devices: {
        [col.deviceId]: {
          contiguousThrough: 2,
          maxSeen: 3,
          gaps: [{ seq: 3, firstSeenAt: now - 1000 }],
          lost: [],
        },
      },
    };

    const backend = new StubBackend();
    const client = new FirestoreSyncClient(col, 'user-1', { backend, now: () => now });
    // The fill returns a corrupt doc ahead of the real event, so
    // applyPage falls back to applying events one at a time. An
    // import starting during that fallback (simulated at the first
    // apply call, snapshot taken before any fill lands) means the
    // real event applies over the running import, observeEvents
    // clears the gap, and the import's rollback then discards the
    // filled event. Gap fills have no cursor to re-deliver it.
    backend.onQueryEventsByDevice = () => [
      {
        id: 'corrupt',
        data: { eventId: 'corrupt', deviceId: 'other-device', deviceSequence: 1 },
        receivedAtMs: now,
      },
      { id: seq3.eventId, data: eventToWire(seq3), receivedAtMs: now },
    ];
    const held = gate();
    let entered!: () => void;
    const importEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let importPromise: Promise<void> | null = null;
    const originalApply = col.applyReviewEvents.bind(col);
    col.applyReviewEvents = async (events) => {
      if (!importPromise && events.length === 2) {
        importPromise = col.importAtomically(async () => {
          col.addNote(NT_BASIC, ['doomed', 'import'], [], DEFAULT_DECK_ID);
          entered();
          await held.promise;
          throw new DOMException('AbortError', 'AbortError');
        });
        await importEntered;
      }
      return originalApply(events);
    };

    await client.sync();
    expect(client.status.state).toBe('pending');
    held.release();
    await expect(importPromise).rejects.toMatchObject({ name: 'AbortError' });
    // The rollback discarded the filled event and the imported note.
    expect(col.events.has(seq3.eventId)).toBe(false);
    expect(col.notes.size).toBe(1);

    // The next run recomputes the vector from the settled log, so
    // the gap is recorded again and the fill is retried — not
    // forgotten with the cleared vector the rollback left behind.
    await client.sync();
    expect(backend.queryByDeviceCalls).toBe(2);
    expect(col.events.has(seq3.eventId)).toBe(true);
    expect(client.getState().devices[col.deviceId].gaps).toEqual([]);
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

  it('restates known importer failures as category copy with the outcome', () => {
    const msg = importErrorMessage(new Error('No Anki collection found in this package'));
    expect(msg).toBe(
      'Import failed: no Anki collection was found in this package. Nothing was imported. Check the file and try again.',
    );
    const limit = importErrorMessage(
      new ImportLimitError('This package has 10 notes, over the 1-note limit.'),
    );
    expect(limit).toContain('over the 1-note limit');
    expect(limit).toContain('Nothing was imported');
    expect(
      importErrorMessage(new Error('This JSON file is not a backup from this app')),
    ).toMatch(/not a backup from this app/);
  });

  it('does not advise a plain retry for storage rejections that retrying cannot fix', () => {
    for (const name of ['ConstraintError', 'DataCloneError']) {
      const msg = importErrorMessage(new DOMException(name, name));
      expect(msg).not.toContain(name);
      expect(msg).not.toMatch(/interrupted saving/);
      expect(msg).toMatch(/storage rejected/);
      expect(msg).toMatch(/re-export/);
      expect(msg).toMatch(/Nothing was imported/);
    }
    for (const name of ['VersionError', 'ReadOnlyError']) {
      const msg = importErrorMessage(new DOMException(name, name));
      expect(msg).not.toContain(name);
      expect(msg).not.toMatch(/interrupted saving/);
      expect(msg).toMatch(/storage could not accept/);
      expect(msg).toMatch(/Restart the app/);
      expect(msg).toMatch(/Nothing was imported/);
    }
  });

  it('explains a concurrent import in plain language', () => {
    const msg = importErrorMessage(new ImportInProgressError());
    expect(msg).toMatch(/another import is already in progress/);
    expect(msg).toMatch(/Nothing was imported from this file/);
    expect(msg).toMatch(/Wait for the other import to finish/);
  });

  it('never echoes technical detail or file-controlled text from plain errors', () => {
    const cases: [Error, string][] = [
      // A note type name from the file, inside a protobuf label.
      [new Error('The config of note type "Evil <b>name</b>": truncated or malformed protobuf data (bad wire type)'), 'Evil'],
      [new Error('Truncated protobuf data: a packed float field has a partial trailing value'), 'protobuf'],
      [new Error('Not an Anki collection: the col table is missing'), 'col table'],
      [new Error('Not a valid zip file: the central directory is truncated or corrupt.'), 'central directory'],
      [new Error('Not a valid SQLite database: the file header is missing or corrupt'), 'SQLite'],
      [new Error('Media file "evil-name.png" could not be decompressed (corrupt compressed data)'), 'evil-name'],
      // Backup values from the file: version and media name.
      [new Error('Unsupported backup version: <script>alert(1)</script>'), 'script'],
      [new Error('Backup media "evil-name.png" contains invalid base64 data; restore was stopped.'), 'evil-name'],
      // Limit messages keep sizes but drop interpolated names.
      [new ImportLimitError('"evil-name.apkg" is 600 MB, over the 500 MB import limit. Split the deck or export a smaller file and try again.'), 'evil-name'],
      [new ImportLimitError('Media file "evil-name.png" expands to over 50 MB; the import was stopped'), 'evil-name'],
      // An unrecognised plain error is not shown raw either.
      [new Error('some internal detail from a library'), 'internal detail'],
    ];
    for (const [err, forbidden] of cases) {
      const msg = importErrorMessage(err);
      expect(msg).not.toContain(forbidden);
      expect(msg).toMatch(/Nothing was imported/);
    }
    // The sizes survive sanitisation.
    expect(
      importErrorMessage(
        new ImportLimitError('"deck.apkg" is 600 MB, over the 500 MB import limit. Split the deck or export a smaller file and try again.'),
      ),
    ).toContain('600 MB, over the 500 MB import limit');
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
