import { describe, expect, it } from 'vitest';
import { Collection, DEFAULT_DECK_ID } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { DEFAULT_CSS, blankNotetype } from '../src/core/notetypes';
import { SCHEMA_VERSION } from '../src/core/types';

const T0 = new Date(2026, 11, 13, 12, 0, 0).getTime();

describe('blank note type creation', () => {
  it('uses Anki Basic defaults: Front/Back fields and one card template', () => {
    const nt = blankNotetype(42, 'Vocabulary', T0);
    expect(nt).toMatchObject({
      id: 42,
      rev: 1,
      v: SCHEMA_VERSION,
      name: 'Vocabulary',
      kind: 'standard',
      fields: ['Front', 'Back'],
      templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}' }],
      css: DEFAULT_CSS,
      sortField: 0,
      mod: T0,
    });
    expect(nt.uid).toBeTruthy();
    expect(blankNotetype(43, 'Other', T0).uid).not.toBe(nt.uid);
  });

  it('persists, journals for sync, and can hold notes', async () => {
    const persistence = new MemoryPersistence();
    const col = new Collection(persistence);
    col.clock = () => T0;
    await col.load();
    await col.flush();
    col.syncJournal.clear();

    const nt = col.createNotetype('Vocabulary');
    expect(col.notetypes.get(nt.id)).toEqual(nt);
    expect(col.syncJournal.has(`notetypes:${nt.id}`)).toBe(true);

    const note = col.addNote(nt.id, ['hola', 'hello'], [], DEFAULT_DECK_ID);
    expect(col.cardsOfNote(note.id)).toHaveLength(1);

    await col.flush();
    const reloaded = new Collection(persistence);
    reloaded.clock = () => T0;
    await reloaded.load();
    expect(reloaded.notetypes.get(nt.id)).toEqual(nt);
  });
});
