import { describe, expect, it } from 'vitest';
import { Collection, DEFAULT_DECK_ID } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { DEFAULT_CSS, blankNotetype } from '../src/core/notetypes';
import { SCHEMA_VERSION } from '../src/core/types';
import { renameFieldReferences, renderCard, stripFieldReferences } from '../src/core/template';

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

describe('field removal and rename (#45, #168)', () => {
  async function setup() {
    const col = new Collection(new MemoryPersistence());
    col.clock = () => T0;
    await col.load();
    await col.flush();
    const nt = col.createNotetype('Vocabulary');
    col.saveNotetype({
      ...nt,
      fields: ['Front', 'Back', 'Extra'],
      sortField: 2,
      templates: [
        { name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr>{{Back}}{{#Extra}}<div>{{Extra}}</div>{{/Extra}}' },
        { name: 'Card 2', qfmt: '{{Back}}', afmt: '{{FrontSide}}<hr>{{Front}}' },
        { name: 'Card 3', qfmt: '{{Extra}}', afmt: '{{FrontSide}}<hr>{{Front}}' },
      ],
    });
    return { col, nt: col.notetypes.get(nt.id)! };
  }

  it('strips variable, filtered, and conditional references to a removed field', () => {
    expect(stripFieldReferences('{{Front}} {{hint:Extra}} {{Back}}', 'Extra')).toBe('{{Front}}  {{Back}}');
    expect(stripFieldReferences('a{{#Extra}}<div>{{Extra}}</div>{{/Extra}}b', 'Extra')).toBe('ab');
    expect(stripFieldReferences('a{{^Extra}}none{{/Extra}}b', 'Extra')).toBe('anoneb');
    expect(stripFieldReferences('{{#Front}}{{#Extra}}x{{/Extra}}y{{/Front}}', 'Extra')).toBe('{{#Front}}y{{/Front}}');
    expect(stripFieldReferences('{{FrontSide}} {{Extra2}}', 'Extra')).toBe('{{FrontSide}} {{Extra2}}');
  });

  it('strips case-variant references, as the renderer resolves them to the field', () => {
    expect(stripFieldReferences('{{Front}} {{extra}} {{hint:EXTRA}}', 'Extra')).toBe('{{Front}}  ');
    expect(stripFieldReferences('a{{#extra}}x{{/extra}}b', 'Extra')).toBe('ab');
    expect(stripFieldReferences('a{{^extra}}none{{/extra}}b', 'Extra')).toBe('anoneb');
  });

  it('keeps special names and cloze sections when removing a same-named field', () => {
    // {{Tags}} etc. resolve to renderer specials, never to a field named Tags.
    expect(stripFieldReferences('{{Tags}} {{#Tags}}t{{/Tags}} {{tags}}', 'Tags')).toBe('{{Tags}} {{#Tags}}t{{/Tags}} ');
    expect(stripFieldReferences('{{FrontSide}} {{Deck}} {{Card}}', 'Deck')).toBe('{{FrontSide}} {{Deck}} {{Card}}');
    // {{#c1}} is a cloze section, not a reference to a field named c1;
    // a plain {{c1}} variable does resolve to that field.
    expect(stripFieldReferences('{{#c1}}x{{/c1}} {{^c2}}y{{/c2}} {{c1}}', 'c1')).toBe('{{#c1}}x{{/c1}} {{^c2}}y{{/c2}} ');
  });

  it('renaming a field rewrites case-variant references, as the renderer resolves them to the field', () => {
    const fields = ['Front', 'Extra'];
    expect(renameFieldReferences('{{extra}} {{hint:EXTRA}} {{Front}}', fields, 'Extra', 'Note')).toBe(
      '{{Note}} {{hint:Note}} {{Front}}',
    );
    expect(renameFieldReferences('a{{#extra}}x{{/extra}}b{{^Extra}}y{{/Extra}}', fields, 'Extra', 'Note')).toBe(
      'a{{#Note}}x{{/Note}}b{{^Note}}y{{/Note}}',
    );
    // Spacing and filters inside a tag are preserved.
    expect(renameFieldReferences('{{ hint: extra }}', fields, 'Extra', 'Note')).toBe('{{ hint: Note }}');
  });

  it('renaming a field named like a special name leaves the special tags alone', () => {
    // {{Tags}} etc. resolve to renderer specials, never to a field named
    // Tags; only case-variant references reach the field.
    const fields = ['Front', 'Tags'];
    expect(renameFieldReferences('{{Tags}} {{#Tags}}t{{/Tags}} {{tags}} {{hint:tags}}', fields, 'Tags', 'Labels')).toBe(
      '{{Tags}} {{#Tags}}t{{/Tags}} {{Labels}} {{hint:Labels}}',
    );
    expect(renameFieldReferences('{{FrontSide}} {{Deck}} {{Card}}', ['Deck'], 'Deck', 'Pile')).toBe(
      '{{FrontSide}} {{Deck}} {{Card}}',
    );
    // {{#c1}} is a cloze section, not a reference to a field named c1;
    // a plain {{c1}} variable does resolve to that field. Comments never
    // resolve to anything.
    expect(renameFieldReferences('{{#c1}}x{{/c1}} {{c1}} {{! c1}}', ['c1'], 'c1', 'Text')).toBe(
      '{{#c1}}x{{/c1}} {{Text}} {{! c1}}',
    );
  });

  it('exact field names win over case-insensitive matches when fields differ only by case', () => {
    const fields = ['Extra', 'extra'];
    // {{extra}} is the second field exactly; {{EXTRA}} falls back to the
    // first case-insensitive match.
    expect(renameFieldReferences('{{Extra}} {{extra}} {{EXTRA}}', fields, 'Extra', 'Note')).toBe(
      '{{Note}} {{extra}} {{Note}}',
    );
    expect(renameFieldReferences('{{Extra}} {{extra}} {{EXTRA}}', fields, 'extra', 'Note')).toBe(
      '{{Extra}} {{Note}} {{EXTRA}}',
    );
    expect(stripFieldReferences('{{Extra}} {{extra}} {{EXTRA}}', 'Extra', fields)).toBe(' {{extra}} ');
  });

  it('removing a field drops its content from every note, strips templates, and keeps cards', async () => {
    const { col, nt } = await setup();
    const a = col.addNote(nt.id, ['hola', 'hello', 'greeting'], [], DEFAULT_DECK_ID);
    const b = col.addNote(nt.id, ['adios', 'bye', ''], [], DEFAULT_DECK_ID);
    const other = [...col.notetypes.values()].find((t) => t.id !== nt.id && t.kind === 'standard')!;
    const untouched = col.addNote(other.id, ['x', 'y'], [], DEFAULT_DECK_ID);
    const cardIds = col.cardsOfNote(a.id).map((c) => c.id);
    col.syncJournal.clear();

    col.removeNotetypeField(nt.id, 2);

    const after = col.notetypes.get(nt.id)!;
    expect(after.fields).toEqual(['Front', 'Back']);
    expect(after.sortField).toBe(0);
    expect(after.templates[0].afmt).toBe('{{FrontSide}}<hr>{{Back}}');
    expect(after.templates[2].qfmt).toBe('');
    expect(col.notes.get(a.id)!.fields).toEqual(['hola', 'hello']);
    expect(col.notes.get(b.id)!.fields).toEqual(['adios', 'bye']);
    expect(col.notes.get(untouched.id)!.fields).toEqual(['x', 'y']);
    expect(col.cardsOfNote(a.id).map((c) => c.id)).toEqual(cardIds);
    const rendered = renderCard(after, col.notes.get(a.id)!.fields, 0, { tags: [], deck: 'Default' });
    expect(rendered.answer).toContain('hello');
    expect(rendered.answer).not.toContain('missing');
    expect(col.syncJournal.has(`notetypes:${nt.id}`)).toBe(true);
    expect(col.syncJournal.has(`notes:${a.id}`)).toBe(true);
    // Removal is not undoable and clears earlier undo history.
    expect(col.undoLabel).toBeUndefined();
  });

  it('decrements sortField when an earlier field is removed', async () => {
    const { col, nt } = await setup();
    expect(nt.sortField).toBe(2);
    col.removeNotetypeField(nt.id, 0);
    const after = col.notetypes.get(nt.id)!;
    expect(after.fields).toEqual(['Back', 'Extra']);
    expect(after.sortField).toBe(1);
  });

  it('field removal clears stale undo entries so note fields stay aligned', async () => {
    const { col, nt } = await setup();
    const a = col.addNote(nt.id, ['hola', 'hello', 'greeting'], [], DEFAULT_DECK_ID);
    col.updateNote({ ...col.notes.get(a.id)!, fields: ['hola!', 'hello!', 'greeting!'] });
    expect(col.undoLabel).toBe('Edit note');

    col.removeNotetypeField(nt.id, 2);

    expect(col.undoLabel).toBeUndefined();
    expect(col.undo()).toBeUndefined();
    // The pre-edit three-field image must not come back against the
    // two-field note type.
    expect(col.notes.get(a.id)!.fields).toEqual(['hola!', 'hello!']);
    expect(col.notes.get(a.id)!.fields).toHaveLength(col.notetypes.get(nt.id)!.fields.length);
  });

  it('card-type removal clears stale undo entries so renumbered cards stay aligned', async () => {
    const { col, nt } = await setup();
    const a = col.addNote(nt.id, ['hola', 'hello', 'greeting'], [], DEFAULT_DECK_ID);
    const card3 = col.cardsOfNote(a.id).find((c) => c.ord === 2)!;
    await col.answer(card3.id, 4, 1000);
    expect(col.undoLabel).toBe('Answer');
    const graded = col.cards.get(card3.id)!;
    expect(graded.reps).toBe(1);

    col.removeCardType(nt.id, 1);

    expect(col.undoLabel).toBeUndefined();
    expect(col.undo()).toBeUndefined();
    // The pre-grade image (ord 2) must not come back: templates now end
    // at ord 1, and the grade stays applied to the renumbered card.
    const after = col.cards.get(card3.id)!;
    expect(after.ord).toBe(1);
    expect(after.reps).toBe(1);
    expect(after.ivl).toBe(graded.ivl);
    expect(col.notetypes.get(nt.id)!.templates).toHaveLength(2);
  });

  it('refuses to remove the last field or an unknown field', async () => {
    const { col, nt } = await setup();
    expect(() => col.removeNotetypeField(nt.id, 3)).toThrow('Unknown field');
    expect(() => col.removeNotetypeField(999999, 0)).toThrow('Unknown note type');
    col.removeNotetypeField(nt.id, 2);
    col.removeNotetypeField(nt.id, 1);
    expect(col.notetypes.get(nt.id)!.fields).toEqual(['Front']);
    expect(() => col.removeNotetypeField(nt.id, 0)).toThrow('at least one field');
  });

  it('removing a card type deletes its cards, keeps notes, and renumbers later ordinals', async () => {
    const { col, nt } = await setup();
    const a = col.addNote(nt.id, ['hola', 'hello', 'greeting'], [], DEFAULT_DECK_ID);
    const onlyCard2 = col.addNote(nt.id, ['', 'bye', ''], [], DEFAULT_DECK_ID);
    const before = col.cardsOfNote(a.id).sort((x, y) => x.ord - y.ord);
    expect(before.map((c) => c.ord)).toEqual([0, 1, 2]);
    expect(col.cardsOfNote(onlyCard2.id).map((c) => c.ord)).toEqual([1]);
    const doomed = before[1];
    col.syncJournal.clear();

    col.removeCardType(nt.id, 1);

    const after = col.notetypes.get(nt.id)!;
    expect(after.templates.map((t) => t.name)).toEqual(['Card 1', 'Card 3']);
    expect(col.notes.get(a.id)!.fields).toEqual(['hola', 'hello', 'greeting']);
    expect(col.notes.has(onlyCard2.id)).toBe(true);
    expect(col.cardsOfNote(onlyCard2.id)).toEqual([]);
    const remaining = col.cardsOfNote(a.id).sort((x, y) => x.ord - y.ord);
    expect(remaining.map((c) => [c.uid, c.ord])).toEqual([
      [before[0].uid, 0],
      [before[2].uid, 1],
    ]);
    expect(col.cards.has(doomed.id)).toBe(false);
    // The renumbered card still renders its own (former Card 3) template.
    expect(renderCard(after, col.notes.get(a.id)!.fields, 1, { tags: [], deck: 'Default' }).question).toBe('greeting');
    // Deletion is recorded for sync, history rows preserved.
    const deleteEvents = [...col.events.values()].filter((e) => e.manual?.action === 'delete');
    expect(deleteEvents).toHaveLength(2);
    expect(deleteEvents.some((e) => e.cardUid === doomed.uid)).toBe(true);
    expect([...col.revlog.values()].some((r) => r.cardId === doomed.id)).toBe(true);
    expect(col.syncJournal.has(`notetypes:${nt.id}`)).toBe(true);
    expect(col.syncJournal.has(`cards:${doomed.id}`)).toBe(true);
    expect(col.syncJournal.has(`cards:${before[2].id}`)).toBe(true);
  });

  it('refuses to remove the last card type, a cloze template, or an unknown card type', async () => {
    const { col, nt } = await setup();
    expect(() => col.removeCardType(nt.id, 3)).toThrow('Unknown card type');
    const cloze = [...col.notetypes.values()].find((t) => t.kind === 'cloze')!;
    expect(() => col.removeCardType(cloze.id, 0)).toThrow('single card type');
    col.removeCardType(nt.id, 2);
    col.removeCardType(nt.id, 1);
    expect(col.notetypes.get(nt.id)!.templates).toHaveLength(1);
    expect(() => col.removeCardType(nt.id, 0)).toThrow('at least one card type');
  });
});
