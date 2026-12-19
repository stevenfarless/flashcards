import { describe, expect, it } from 'vitest';
import { Collection, DEFAULT_DECK_ID } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { DEFAULT_CSS, blankNotetype, defaultCardMap, defaultFieldMap } from '../src/core/notetypes';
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

describe('changing a note type with field and card mapping (#45 step 3)', () => {
  async function setup() {
    const col = new Collection(new MemoryPersistence());
    col.clock = () => T0;
    await col.load();
    await col.flush();
    const make = (name: string, fields: string[], templates: { name: string; qfmt: string; afmt: string }[]) => {
      const nt = col.createNotetype(name);
      col.saveNotetype({ ...nt, fields, templates });
      return col.notetypes.get(nt.id)!;
    };
    const source = make('Vocabulary', ['Front', 'Back', 'Extra'], [
      { name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr>{{Back}}' },
      { name: 'Card 2', qfmt: '{{Back}}', afmt: '{{FrontSide}}<hr>{{Front}}' },
    ]);
    const target = make('Reversed vocab', ['back', 'Front', 'Note'], [
      { name: 'Recall', qfmt: '{{back}}', afmt: '{{FrontSide}}<hr>{{Front}}' },
    ]);
    return { col, source, target };
  }

  it('defaults field mapping by name (exact, then case-insensitive), then position', () => {
    // Reordered fields map by name, not position.
    expect(defaultFieldMap(['Front', 'Back'], ['Back', 'Front'])).toEqual([1, 0]);
    // Case-insensitive name match; unmatched target falls back to its
    // position only when that source is unclaimed, else blank.
    expect(defaultFieldMap(['Front', 'Back', 'Extra'], ['back', 'Front', 'Note'])).toEqual([1, 0, 2]);
    expect(defaultFieldMap(['Front', 'Back'], ['Back', 'Note'])).toEqual([1, null]);
    expect(defaultFieldMap(['Front'], ['Front', 'Back'])).toEqual([0, null]);
    // Exact name wins over a case-variant, as in template resolution.
    expect(defaultFieldMap(['Extra', 'extra'], ['extra', 'Extra'])).toEqual([1, 0]);
    expect(defaultCardMap(2, 3)).toEqual([0, 1, null]);
    expect(defaultCardMap(3, 1)).toEqual([0]);
  });

  it('maps fields by name, blanks unmapped targets, and drops unmapped sources', async () => {
    const { col, source, target } = await setup();
    const note = col.addNote(source.id, ['hola', 'hello', 'greeting'], ['spanish'], DEFAULT_DECK_ID);

    const summary = col.changeNotetype([note.id], target.id, defaultFieldMap(source.fields, target.fields), [0]);

    expect(summary).toMatchObject({ notes: 1, keptCards: 1, deletedCards: 1, createdCards: 0 });
    const after = col.notes.get(note.id)!;
    expect(after.notetypeId).toBe(target.id);
    // back <- Back, Front <- Front, Note <- Extra by position.
    expect(after.fields).toEqual(['hello', 'hola', 'greeting']);
    expect(after.tags).toEqual(['spanish']);

    // An explicit blank mapping leaves the target empty and drops the source.
    const second = col.addNote(source.id, ['adios', 'bye', 'farewell'], [], DEFAULT_DECK_ID);
    col.changeNotetype([second.id], target.id, [1, null, null], [0]);
    expect(col.notes.get(second.id)!.fields).toEqual(['bye', '', '']);
  });

  it('keeps scheduling for the mapped card template and deletes the rest with a delete event', async () => {
    const { col, source, target } = await setup();
    const note = col.addNote(source.id, ['hola', 'hello', 'greeting'], [], DEFAULT_DECK_ID);
    const [card1, card2] = col.cardsOfNote(note.id).sort((a, b) => a.ord - b.ord);
    await col.answer(card2.id, 3, 1000);
    const graded = col.cards.get(card2.id)!;
    expect(graded.reps).toBe(1);
    col.syncJournal.clear();

    // The single target template keeps source Card 2, not Card 1.
    const preview = col.previewChangeNotetype([note.id], target.id, [1, 0, 2], [1]);
    expect(preview).toEqual({
      notes: 1,
      keptCards: 1,
      deletedCards: 1,
      deletedReviewedCards: 0,
      createdCards: 0,
      notesWithNoCards: 0,
    });
    const summary = col.changeNotetype([note.id], target.id, [1, 0, 2], [1]);
    expect(summary).toEqual(preview);

    const remaining = col.cardsOfNote(note.id);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ uid: card2.uid, ord: 0, reps: 1, ivl: graded.ivl });
    expect(col.cards.has(card1.id)).toBe(false);
    // Deletion is recorded for sync, history rows preserved, and the
    // note/kept card journal as record changes.
    const deleteEvents = [...col.events.values()].filter((e) => e.manual?.action === 'delete');
    expect(deleteEvents.map((e) => e.cardUid)).toEqual([card1.uid]);
    expect([...col.revlog.values()].some((r) => r.cardId === card1.id)).toBe(true);
    expect(col.syncJournal.has(`notes:${note.id}`)).toBe(true);
    expect(col.syncJournal.has(`cards:${card1.id}`)).toBe(true);
    expect(col.syncJournal.has(`cards:${card2.id}`)).toBe(true);
    // The kept card renders the target template with the mapped fields.
    expect(renderCard(target, col.notes.get(note.id)!.fields, 0, { tags: [], deck: 'Default' }).question).toBe('hello');
  });

  it('deletes a mapped card whose new front is empty and generates missing cards in the same deck', async () => {
    const { col, source, target } = await setup();
    const deck = col.getOrCreateDeck('Spanish');
    const note = col.addNote(source.id, ['hola', '', 'greeting'], [], deck.id);
    // Only Card 1 exists (Back is empty, so Card 2 was never generated).
    expect(col.cardsOfNote(note.id).map((c) => c.ord)).toEqual([0]);

    // Target front is `back`, mapped from the empty Back: the kept card
    // would render empty, so it is deleted and no card is created.
    const preview = col.previewChangeNotetype([note.id], target.id, [1, 0, null], [0]);
    expect(preview).toMatchObject({ keptCards: 0, deletedCards: 1, createdCards: 0, notesWithNoCards: 1 });
    col.changeNotetype([note.id], target.id, [1, 0, null], [0]);
    expect(col.cardsOfNote(note.id)).toEqual([]);
    expect(col.notes.has(note.id)).toBe(true);

    // A null card mapping starts fresh: old card deleted, new card
    // generated in the note's own deck, not Default.
    const second = col.addNote(source.id, ['adios', 'bye', ''], [], deck.id);
    const summary = col.changeNotetype([second.id], target.id, [1, 0, null], [null]);
    expect(summary).toMatchObject({ keptCards: 0, deletedCards: 2, createdCards: 1 });
    const created = col.cardsOfNote(second.id);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ ord: 0, deckId: deck.id, reps: 0 });
  });

  it('refuses mixed-type selections, the same type, and invalid mappings', async () => {
    const { col, source, target } = await setup();
    const a = col.addNote(source.id, ['hola', 'hello', ''], [], DEFAULT_DECK_ID);
    const b = col.addNote(target.id, ['bye', 'adios', ''], [], DEFAULT_DECK_ID);
    expect(() => col.changeNotetype([a.id, b.id], target.id, [1, 0, 2], [0])).toThrow('share one note type');
    expect(() => col.changeNotetype([a.id], source.id, [0, 1, 2], [0, 1])).toThrow('already have that note type');
    expect(() => col.changeNotetype([], target.id, [1, 0, 2], [0])).toThrow('No notes selected');
    expect(() => col.changeNotetype([999999], target.id, [1, 0, 2], [0])).toThrow('Unknown note');
    expect(() => col.changeNotetype([a.id], 999999, [1, 0, 2], [0])).toThrow('Unknown note type');
    expect(() => col.changeNotetype([a.id], target.id, [1, 0], [0])).toThrow('Field mapping');
    expect(() => col.changeNotetype([a.id], target.id, [1, 0, 9], [0])).toThrow('unknown field');
    expect(() => col.changeNotetype([a.id], target.id, [1, 0, 2], [0, 1])).toThrow('Card mapping');
    expect(() => col.changeNotetype([a.id], target.id, [1, 0, 2], [9])).toThrow('unknown card type');
    // Nothing was applied by the refused changes.
    expect(col.notes.get(a.id)).toMatchObject({ notetypeId: source.id, fields: ['hola', 'hello', ''] });
    expect(col.cardsOfNote(a.id)).toHaveLength(2);
  });

  it('refuses two target templates keeping the same card', async () => {
    const { col, source } = await setup();
    const nt = col.createNotetype('Two templates');
    col.saveNotetype({
      ...nt,
      fields: ['Front', 'Back'],
      templates: [
        { name: 'Card 1', qfmt: '{{Front}}', afmt: '{{Back}}' },
        { name: 'Card 2', qfmt: '{{Back}}', afmt: '{{Front}}' },
      ],
    });
    const note = col.addNote(source.id, ['hola', 'hello', ''], [], DEFAULT_DECK_ID);
    expect(() => col.changeNotetype([note.id], nt.id, [0, 1], [0, 0])).toThrow('cannot keep the same card');
  });

  it('keeps cloze cards by number within cloze types', async () => {
    const { col } = await setup();
    const clozeTypes = [...col.notetypes.values()].filter((t) => t.kind === 'cloze');
    const [cloze, clozeExtra] = clozeTypes;
    const note = col.addNote(cloze.id, ['{{c1::hola}} means {{c2::hello}}', 'extra'], [], DEFAULT_DECK_ID);
    expect(col.cardsOfNote(note.id).map((c) => c.ord).sort()).toEqual([0, 1]);
    const [first] = col.cardsOfNote(note.id).sort((a, b) => a.ord - b.ord);
    await col.answer(first.id, 3, 1000);
    expect(() => col.changeNotetype([note.id], clozeExtra.id, [0, 1, null], [0])).toThrow('no card mapping');

    // Dropping c2 from the mapped text deletes its card; c1 keeps scheduling.
    const summary = col.changeNotetype([note.id], clozeExtra.id, [null, 1, null]);
    // Text is blank, so both cloze cards go and none are created.
    expect(summary).toMatchObject({ keptCards: 0, deletedCards: 2, createdCards: 0, notesWithNoCards: 1 });
    expect(col.notes.get(note.id)!.fields).toEqual(['', 'extra', '']);

    const second = col.addNote(cloze.id, ['{{c1::adios}} {{c2::bye}}', ''], [], DEFAULT_DECK_ID);
    const kept = col.cardsOfNote(second.id).sort((a, b) => a.ord - b.ord);
    await col.answer(kept[1].id, 3, 1000);
    const summary2 = col.changeNotetype([second.id], clozeExtra.id, [0, 1, null]);
    expect(summary2).toMatchObject({ keptCards: 2, deletedCards: 0, createdCards: 0 });
    const after = col.cardsOfNote(second.id).sort((a, b) => a.ord - b.ord);
    expect(after.map((c) => c.uid)).toEqual(kept.map((c) => c.uid));
    expect(after[1].reps).toBe(1);
  });

  it('converts cloze<->standard by deleting and regenerating cards, scheduling not carried', async () => {
    const { col, source } = await setup();
    const cloze = [...col.notetypes.values()].find((t) => t.name === 'Cloze')!;
    const deck = col.getOrCreateDeck('Spanish');
    const note = col.addNote(
      source.id,
      ['{{c1::hola}} means {{c2::hello}}', 'extra', 'dropped'],
      ['spanish'],
      deck.id,
    );
    const oldCards = col.cardsOfNote(note.id).sort((a, b) => a.ord - b.ord);
    expect(oldCards).toHaveLength(2);
    await col.answer(oldCards[0].id, 3, 1000);
    expect(col.cards.get(oldCards[0].id)!.reps).toBe(1);
    col.updateNote({ ...col.notes.get(note.id)! });
    expect(col.undoLabel).toBe('Edit note');
    col.syncJournal.clear();

    // A card mapping is refused in both directions: there is no honest
    // mapping between template cards and cloze-number cards.
    expect(() => col.changeNotetype([note.id], cloze.id, [0, 1], [0])).toThrow('no card mapping');
    expect(col.notes.get(note.id)!.notetypeId).toBe(source.id);

    const preview = col.previewChangeNotetype([note.id], cloze.id, [0, 1]);
    expect(preview).toEqual({
      notes: 1,
      keptCards: 0,
      deletedCards: 2,
      deletedReviewedCards: 1,
      createdCards: 2,
      notesWithNoCards: 0,
    });
    const summary = col.changeNotetype([note.id], cloze.id, [0, 1]);
    expect(summary).toEqual(preview);

    expect(col.notes.get(note.id)).toMatchObject({
      notetypeId: cloze.id,
      fields: ['{{c1::hola}} means {{c2::hello}}', 'extra'],
      tags: ['spanish'],
    });
    const clozeCards = col.cardsOfNote(note.id).sort((a, b) => a.ord - b.ord);
    expect(clozeCards.map((c) => c.ord)).toEqual([0, 1]);
    // Fresh cards in the note's own deck; none of the old scheduling.
    expect(clozeCards.every((c) => c.deckId === deck.id && c.reps === 0 && c.ivl === 0)).toBe(true);
    expect(clozeCards.map((c) => c.uid)).not.toEqual(expect.arrayContaining(oldCards.map((c) => c.uid)));
    for (const old of oldCards) expect(col.cards.has(old.id)).toBe(false);
    // Removed cards go through the journaled delete path so a second
    // device converges; history rows are preserved.
    const deleteEvents = [...col.events.values()].filter((e) => e.manual?.action === 'delete');
    expect(deleteEvents.map((e) => e.cardUid).sort()).toEqual(oldCards.map((c) => c.uid).sort());
    expect([...col.revlog.values()].some((r) => r.cardId === oldCards[0].id)).toBe(true);
    for (const old of oldCards) expect(col.syncJournal.has(`cards:${old.id}`)).toBe(true);
    expect(col.syncJournal.has(`notes:${note.id}`)).toBe(true);
    // Not undoable, and earlier undo history is cleared.
    expect(col.undoLabel).toBeUndefined();
    expect(col.undo()).toBeUndefined();

    // Back to standard: same delete-and-regenerate, in the same deck.
    await col.answer(clozeCards[1].id, 3, 1000);
    expect(() => col.changeNotetype([note.id], source.id, [0, 1, null], [0, null])).toThrow('no card mapping');
    const backPreview = col.previewChangeNotetype([note.id], source.id, [0, 1, null]);
    expect(backPreview).toMatchObject({
      keptCards: 0,
      deletedCards: 2,
      deletedReviewedCards: 1,
      createdCards: 2,
      notesWithNoCards: 0,
    });
    expect(col.changeNotetype([note.id], source.id, [0, 1, null])).toEqual(backPreview);
    expect(col.notes.get(note.id)).toMatchObject({
      notetypeId: source.id,
      fields: ['{{c1::hola}} means {{c2::hello}}', 'extra', ''],
    });
    const backCards = col.cardsOfNote(note.id).sort((a, b) => a.ord - b.ord);
    expect(backCards.map((c) => c.ord)).toEqual([0, 1]);
    expect(backCards.every((c) => c.deckId === deck.id && c.reps === 0)).toBe(true);
    expect(backCards.map((c) => c.uid)).not.toEqual(expect.arrayContaining(clozeCards.map((c) => c.uid)));
    const allDeletes = [...col.events.values()].filter((e) => e.manual?.action === 'delete');
    expect(allDeletes.map((e) => e.cardUid).sort()).toEqual(
      [...oldCards, ...clozeCards].map((c) => c.uid).sort(),
    );

    // No deletions in the mapped text: the note ends up with no cards,
    // and the preview says so instead of inventing one.
    const plain = col.addNote(source.id, ['hola', 'hello', ''], [], DEFAULT_DECK_ID);
    const plainPreview = col.previewChangeNotetype([plain.id], cloze.id, [0, 1]);
    expect(plainPreview).toMatchObject({ keptCards: 0, deletedCards: 2, createdCards: 0, notesWithNoCards: 1 });
    col.changeNotetype([plain.id], cloze.id, [0, 1]);
    expect(col.cardsOfNote(plain.id)).toEqual([]);
    expect(col.notes.has(plain.id)).toBe(true);
  });

  it('is not undoable and clears stale undo entries', async () => {
    const { col, source, target } = await setup();
    const note = col.addNote(source.id, ['hola', 'hello', 'greeting'], [], DEFAULT_DECK_ID);
    col.updateNote({ ...col.notes.get(note.id)!, fields: ['hola!', 'hello!', 'greeting!'] });
    expect(col.undoLabel).toBe('Edit note');

    col.changeNotetype([note.id], target.id, [1, 0, 2], [1]);

    expect(col.undoLabel).toBeUndefined();
    expect(col.undo()).toBeUndefined();
    // The pre-edit source-type image must not come back.
    expect(col.notes.get(note.id)).toMatchObject({ notetypeId: target.id, fields: ['hello!', 'hola!', 'greeting!'] });
    expect(col.cardsOfNote(note.id)).toHaveLength(1);
  });
});

describe('deleting a note type (#45)', () => {
  async function setup() {
    const persistence = new MemoryPersistence();
    const col = new Collection(persistence);
    col.clock = () => T0;
    await col.load();
    await col.flush();
    return { col, persistence };
  }

  it('deletes an unused type, journals a tombstoned removal, and stays deleted after reload', async () => {
    const { col, persistence } = await setup();
    const nt = col.createNotetype('Vocabulary');
    col.syncJournal.clear();

    const summary = col.deleteNotetype(nt.id);

    expect(summary).toEqual({ notes: 0, cards: 0 });
    expect(col.notetypes.has(nt.id)).toBe(false);
    // The removal journals with data null and the uid stashed, which is
    // what the sync push turns into a doc delete plus tombstone.
    expect(col.syncJournal.has(`notetypes:${nt.id}`)).toBe(true);
    expect(col.pendingChanges(10)).toContainEqual(
      expect.objectContaining({ store: 'notetypes', id: String(nt.id), data: null }),
    );
    expect(col.peekDeletedUid('notetypes', nt.id)).toBe(nt.uid);
    expect(col.undoLabel).toBeUndefined();

    await col.flush();
    const reloaded = new Collection(persistence);
    reloaded.clock = () => T0;
    await reloaded.load();
    expect(reloaded.notetypes.has(nt.id)).toBe(false);
  });

  it('deletes its notes and cards with it, as Anki does, leaving other types alone', async () => {
    const { col } = await setup();
    const nt = col.createNotetype('Vocabulary');
    col.saveNotetype({
      ...nt,
      templates: [
        { name: 'Card 1', qfmt: '{{Front}}', afmt: '{{Back}}' },
        { name: 'Card 2', qfmt: '{{Back}}', afmt: '{{Front}}' },
      ],
    });
    const a = col.addNote(nt.id, ['hola', 'hello'], [], DEFAULT_DECK_ID);
    const b = col.addNote(nt.id, ['adios', 'bye'], [], DEFAULT_DECK_ID);
    // A note of the type with no cards left is deleted too.
    const cardless = col.addNote(nt.id, ['gracias', 'thanks'], [], DEFAULT_DECK_ID);
    col.deleteCardsAndOrphanNotes(
      col.cardsOfNote(cardless.id).map((c) => c.id),
      { preserveNotes: true },
    );
    const basic = [...col.notetypes.values()].find((t) => t.name === 'Basic')!;
    const untouched = col.addNote(basic.id, ['x', 'y'], [], DEFAULT_DECK_ID);
    const doomedCards = [...col.cardsOfNote(a.id), ...col.cardsOfNote(b.id)];
    expect(doomedCards).toHaveLength(4);
    await col.answer(doomedCards[0].id, 3, 1000);
    col.syncJournal.clear();

    const summary = col.deleteNotetype(nt.id);

    expect(summary).toEqual({ notes: 3, cards: 4 });
    expect(col.notetypes.has(nt.id)).toBe(false);
    for (const note of [a, b, cardless]) expect(col.notes.has(note.id)).toBe(false);
    for (const card of doomedCards) expect(col.cards.has(card.id)).toBe(false);
    expect(col.notes.has(untouched.id)).toBe(true);
    expect(col.cardsOfNote(untouched.id)).toHaveLength(1);
    // Every card records a delete event; review history rows survive.
    const deleteEvents = [...col.events.values()].filter((e) => e.manual?.action === 'delete');
    for (const card of doomedCards) {
      expect(deleteEvents.some((e) => e.cardUid === card.uid)).toBe(true);
      expect([...col.revlog.values()].some((r) => r.cardId === card.id)).toBe(true);
      expect(col.syncJournal.has(`cards:${card.id}`)).toBe(true);
      expect(col.peekDeletedUid('cards', card.id)).toBe(card.uid);
    }
    for (const note of [a, b, cardless]) {
      expect(col.syncJournal.has(`notes:${note.id}`)).toBe(true);
      expect(col.peekDeletedUid('notes', note.id)).toBe(note.uid);
    }
    expect(col.syncJournal.has(`notetypes:${nt.id}`)).toBe(true);
    expect(col.peekDeletedUid('notetypes', nt.id)).toBe(nt.uid);
  });

  it('a second device converges by applying the tombstones', async () => {
    const { col } = await setup();
    const nt = col.createNotetype('Vocabulary');
    const note = col.addNote(nt.id, ['hola', 'hello'], [], DEFAULT_DECK_ID);
    const cards = col.cardsOfNote(note.id);

    // The second device holds the same records, by uid.
    const other = new Collection(new MemoryPersistence());
    other.clock = () => T0;
    await other.load();
    other.bulk('seed', (api) => {
      api.putNotetype(structuredClone(col.notetypes.get(nt.id)!));
      api.putNote(structuredClone(col.notes.get(note.id)!));
      for (const card of cards) api.putCard(structuredClone(card));
    });
    other.syncJournal.clear();

    col.deleteNotetype(nt.id);
    const tombstones = [
      ...cards.map((c) => ({ store: 'cards', uid: col.peekDeletedUid('cards', c.id)! })),
      { store: 'notes', uid: col.peekDeletedUid('notes', note.id)! },
      { store: 'notetypes', uid: col.peekDeletedUid('notetypes', nt.id)! },
    ];
    other.beginRemoteApply();
    try {
      for (const t of tombstones) expect(other.applyTombstone({ ...t, deletedAt: T0 })).toBe(true);
    } finally {
      other.endRemoteApply();
    }

    expect(other.notetypes.has(nt.id)).toBe(false);
    expect(other.notes.has(note.id)).toBe(false);
    for (const card of cards) expect(other.cards.has(card.id)).toBe(false);
    // Nothing is journaled for re-push: the deletions do not bounce back.
    expect(other.syncJournal.size).toBe(0);
  });

  it('deletes notes held in a pending deck delete, so Undo cannot resurrect them', async () => {
    const { col } = await setup();
    const deck = col.getOrCreateDeck('Words');
    const nt = col.createNotetype('Vocabulary');
    const inDeck = col.addNote(nt.id, ['hola', 'hello'], [], deck.id);
    const elsewhere = col.addNote(nt.id, ['adios', 'bye'], [], DEFAULT_DECK_ID);
    const basic = [...col.notetypes.values()].find((t) => t.name === 'Basic')!;
    const survivor = col.addNote(basic.id, ['x', 'y'], [], deck.id);
    const inDeckCards = col.cardsOfNote(inDeck.id);
    const survivorCards = col.cardsOfNote(survivor.id);

    // The deck delete is inside its Undo window: its notes and cards are
    // out of the live maps, held only in the pending snapshot.
    expect(col.beginDeckDelete(deck.id)).toBe(true);
    expect(col.notes.has(inDeck.id)).toBe(false);
    // The confirmation counts include the snapshot note and card.
    expect(col.notetypeDeletionCounts(nt.id)).toEqual({ notes: 2, cards: 2 });
    col.syncJournal.clear();

    const summary = col.deleteNotetype(nt.id);

    expect(summary).toEqual({ notes: 2, cards: 2 });
    expect(col.notetypes.has(nt.id)).toBe(false);
    expect(col.notes.has(elsewhere.id)).toBe(false);
    // The snapshot records get the same journaled cleanup as live ones.
    for (const card of inDeckCards) {
      expect(
        [...col.events.values()].some((e) => e.cardUid === card.uid && e.manual?.action === 'delete'),
      ).toBe(true);
      expect(col.syncJournal.has(`cards:${card.id}`)).toBe(true);
      expect(col.peekDeletedUid('cards', card.id)).toBe(card.uid);
    }
    expect(col.syncJournal.has(`notes:${inDeck.id}`)).toBe(true);
    expect(col.peekDeletedUid('notes', inDeck.id)).toBe(inDeck.uid);

    // Undoing the deck delete restores the deck and the other type's
    // note, but not the deleted type's note or card: no orphan pointing
    // at a type that no longer exists.
    expect(col.cancelDeckDelete(deck.id)).toBe(true);
    expect(col.decks.has(deck.id)).toBe(true);
    expect(col.notes.has(survivor.id)).toBe(true);
    for (const card of survivorCards) expect(col.cards.has(card.id)).toBe(true);
    expect(col.notes.has(inDeck.id)).toBe(false);
    for (const card of inDeckCards) expect(col.cards.has(card.id)).toBe(false);
    for (const note of col.notes.values()) expect(col.notetypes.has(note.notetypeId)).toBe(true);
  });

  it('finalizing a pending deck delete after note-type deletion records no second delete event', async () => {
    const { col } = await setup();
    const deck = col.getOrCreateDeck('Words');
    const nt = col.createNotetype('Vocabulary');
    const inDeck = col.addNote(nt.id, ['hola', 'hello'], [], deck.id);
    const basic = [...col.notetypes.values()].find((t) => t.name === 'Basic')!;
    const survivor = col.addNote(basic.id, ['x', 'y'], [], deck.id);
    const inDeckCards = col.cardsOfNote(inDeck.id);
    const survivorCards = col.cardsOfNote(survivor.id);

    expect(col.beginDeckDelete(deck.id)).toBe(true);
    col.deleteNotetype(nt.id);
    expect(col.finalizeDeckDelete(deck.id)).toBe(true);

    expect(col.decks.has(deck.id)).toBe(false);
    const deleteEvents = [...col.events.values()].filter((e) => e.manual?.action === 'delete');
    for (const card of [...inDeckCards, ...survivorCards]) {
      expect(deleteEvents.filter((e) => e.cardUid === card.uid)).toHaveLength(1);
    }
    expect(col.notes.has(inDeck.id)).toBe(false);
    expect(col.notes.has(survivor.id)).toBe(false);
  });

  it('cascades on a pulled note-type tombstone to a concurrently created note, with journaled cleanup', async () => {
    // Device A holds the type; device B holds the same type record.
    const { col: a } = await setup();
    const nt = a.createNotetype('Vocabulary');
    const b = new Collection(new MemoryPersistence());
    b.clock = () => T0;
    await b.load();
    b.bulk('seed', (api) => {
      api.putNotetype(structuredClone(a.notetypes.get(nt.id)!));
    });
    b.syncJournal.clear();

    // B creates a note of the type offline while A deletes the type.
    // Push-before-pull: B's note/card docs reach the server first, so
    // A's deletion never saw them and no tombstones exist for them.
    const note = b.addNote(nt.id, ['hola', 'hello'], [], DEFAULT_DECK_ID);
    const cards = b.cardsOfNote(note.id);
    const pushedNote = structuredClone(b.notes.get(note.id)!);
    const pushedCards = cards.map((c) => structuredClone(c));
    b.syncJournal.clear();

    a.deleteNotetype(nt.id);
    const notetypeUid = a.peekDeletedUid('notetypes', nt.id)!;

    // B pulls the note-type tombstone: the orphan note and card are
    // deleted locally, with delete events and journaled tombstoned
    // removals so B's next push removes their server docs.
    b.beginRemoteApply();
    try {
      expect(b.applyTombstone({ store: 'notetypes', uid: notetypeUid, deletedAt: T0 })).toBe(true);
    } finally {
      b.endRemoteApply();
    }
    expect(b.notetypes.has(nt.id)).toBe(false);
    expect(b.notes.has(note.id)).toBe(false);
    for (const card of cards) {
      expect(b.cards.has(card.id)).toBe(false);
      const deleteEvent = [...b.events.values()].find(
        (e) => e.cardUid === card.uid && e.manual?.action === 'delete',
      );
      expect(deleteEvent?.delivery).toBe('pending');
      expect(b.syncJournal.has(`cards:${card.id}`)).toBe(true);
      expect(b.peekDeletedUid('cards', card.id)).toBe(card.uid);
      expect(b.pendingChanges(10)).toContainEqual(
        expect.objectContaining({ store: 'cards', id: String(card.id), data: null }),
      );
    }
    expect(b.syncJournal.has(`notes:${note.id}`)).toBe(true);
    expect(b.peekDeletedUid('notes', note.id)).toBe(note.uid);
    // The note-type tombstone itself is not journaled for re-push.
    expect(b.syncJournal.has(`notetypes:${nt.id}`)).toBe(false);

    // A pulls B's already-pushed note/card docs (orphans there until
    // the cleanup lands), then B's cleanup tombstones: A converges.
    a.beginRemoteApply();
    try {
      expect(a.applyFirestoreRecord('notes', pushedNote as unknown as Record<string, unknown>)).toBe(true);
      for (const card of pushedCards) {
        expect(a.applyFirestoreRecord('cards', card as unknown as Record<string, unknown>)).toBe(true);
      }
      expect(a.notes.has(note.id)).toBe(true);
      for (const card of cards) {
        expect(a.applyTombstone({ store: 'cards', uid: card.uid, deletedAt: T0 })).toBe(true);
      }
      expect(a.applyTombstone({ store: 'notes', uid: note.uid, deletedAt: T0 })).toBe(true);
    } finally {
      a.endRemoteApply();
    }
    expect(a.notes.has(note.id)).toBe(false);
    for (const card of cards) expect(a.cards.has(card.id)).toBe(false);
    for (const n of a.notes.values()) expect(a.notetypes.has(n.notetypeId)).toBe(true);
  });

  it('cascades in the snapshot guard when the type is absent but its note is still live', async () => {
    const { col } = await setup();
    const nt = col.createNotetype('Vocabulary');
    const note = col.addNote(nt.id, ['hola', 'hello'], [], DEFAULT_DECK_ID);
    const cards = col.cardsOfNote(note.id);
    col.syncJournal.clear();

    // The type was deleted and its tombstone compacted while this
    // device was offline; the concurrently created note is still in
    // the live snapshot.
    const live = new Map<string, Set<string>>([
      ['notetypes', new Set([...col.notetypes.values()].filter((t) => t.id !== nt.id).map((t) => t.uid))],
      ['notes', new Set([note.uid])],
      ['cards', new Set(cards.map((c) => c.uid))],
    ]);
    col.applySnapshotGuard(live, new Set());

    expect(col.notetypes.has(nt.id)).toBe(false);
    expect(col.notes.has(note.id)).toBe(false);
    for (const card of cards) {
      expect(col.cards.has(card.id)).toBe(false);
      expect(col.syncJournal.has(`cards:${card.id}`)).toBe(true);
      expect(col.peekDeletedUid('cards', card.id)).toBe(card.uid);
    }
    expect(col.syncJournal.has(`notes:${note.id}`)).toBe(true);
    expect(col.peekDeletedUid('notes', note.id)).toBe(note.uid);
    // The guard-removed type itself is never re-pushed.
    expect(col.syncJournal.has(`notetypes:${nt.id}`)).toBe(false);
  });

  it('refuses built-in types, the last remaining type, and unknown types', async () => {
    const { col } = await setup();
    expect(() => col.deleteNotetype(999999)).toThrow('Unknown note type');
    const builtins = [...col.notetypes.values()];
    expect(builtins.length).toBeGreaterThan(1);
    for (const nt of builtins) {
      expect(() => col.deleteNotetype(nt.id)).toThrow('Built-in note types cannot be deleted');
      expect(col.notetypes.has(nt.id)).toBe(true);
    }

    // With the built-ins removed by tombstone (as a sync pull would),
    // the one custom type left is the last remaining type.
    const custom = col.createNotetype('Vocabulary');
    col.beginRemoteApply();
    try {
      for (const nt of builtins) col.applyTombstone({ store: 'notetypes', uid: nt.uid, deletedAt: T0 });
    } finally {
      col.endRemoteApply();
    }
    expect([...col.notetypes.keys()]).toEqual([custom.id]);
    expect(() => col.deleteNotetype(custom.id)).toThrow('The last note type cannot be deleted');
    expect(col.notetypes.has(custom.id)).toBe(true);
  });

  it('a pulled tombstone for an unused type clears undo, so Undo cannot resurrect it', async () => {
    const { col } = await setup();
    const nt = col.createNotetype('Vocabulary');
    // Editing the type is undoable; its before-image is the whole type.
    col.saveNotetype({ ...col.notetypes.get(nt.id)!, name: 'Words' });
    expect(col.undoLabel).toBe('Edit note type');

    // Another device deletes the still-unused type; the tombstone pull
    // cascades over zero notes.
    col.beginRemoteApply();
    try {
      expect(col.applyTombstone({ store: 'notetypes', uid: nt.uid, deletedAt: T0 })).toBe(true);
    } finally {
      col.endRemoteApply();
    }

    expect(col.notetypes.has(nt.id)).toBe(false);
    expect(col.undoLabel).toBeUndefined();
    expect(col.undo()).toBeUndefined();
    // The type stays deleted and is not journaled for re-push.
    expect(col.notetypes.has(nt.id)).toBe(false);
    expect(col.syncJournal.has(`notetypes:${nt.id}`)).toBe(false);
  });

  it('the snapshot guard removing an unused type clears undo, so Undo cannot resurrect it', async () => {
    const { col } = await setup();
    const nt = col.createNotetype('Vocabulary');
    col.saveNotetype({ ...col.notetypes.get(nt.id)!, name: 'Words' });
    expect(col.undoLabel).toBe('Edit note type');

    // The type is absent from the live snapshot (deleted while this
    // device was offline, tombstone compacted) and has no notes.
    const live = new Map<string, Set<string>>([
      ['notetypes', new Set([...col.notetypes.values()].filter((t) => t.id !== nt.id).map((t) => t.uid))],
    ]);
    col.applySnapshotGuard(live, new Set());

    expect(col.notetypes.has(nt.id)).toBe(false);
    expect(col.undoLabel).toBeUndefined();
    expect(col.undo()).toBeUndefined();
    expect(col.notetypes.has(nt.id)).toBe(false);
    expect(col.syncJournal.has(`notetypes:${nt.id}`)).toBe(false);
  });

  it('is not undoable and clears stale undo entries', async () => {
    const { col } = await setup();
    const nt = col.createNotetype('Vocabulary');
    const note = col.addNote(nt.id, ['hola', 'hello'], [], DEFAULT_DECK_ID);
    col.updateNote({ ...col.notes.get(note.id)!, fields: ['hola!', 'hello!'] });
    expect(col.undoLabel).toBe('Edit note');

    col.deleteNotetype(nt.id);

    expect(col.undoLabel).toBeUndefined();
    expect(col.undo()).toBeUndefined();
    // The pre-edit image must not resurrect a note whose type is gone.
    expect(col.notes.has(note.id)).toBe(false);
    expect(col.notetypes.has(nt.id)).toBe(false);
  });
});
