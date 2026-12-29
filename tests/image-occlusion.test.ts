import { describe, expect, it } from 'vitest';
import { Collection, DEFAULT_DECK_ID } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import {
  floatToDisplay,
  imageFieldSrc,
  imageOcclusionFieldIndexes,
  isImageOcclusionNotetype,
  occlusionFieldRemainder,
  parseOcclusions,
  serializeOcclusions,
} from '../src/core/imageOcclusion';
import { builtinNotetypes, NT_BASIC, NT_CLOZE, NT_IMAGE_OCCLUSION } from '../src/core/notetypes';
import { cardOrdinals, clozeNumbers, renderCard } from '../src/core/template';
import { exportApkg } from '../src/exporters/apkg';
import { importApkg } from '../src/importers/apkg';
import { Blob as NodeBlob } from 'node:buffer';

// #43: image occlusion in Anki's built-in format (23.10+). The fixture
// field below is written the way Anki's editor writes it: one cloze
// deletion per shape, coordinates as image fractions, `:oi=1` for
// Hide All, Guess One, grouped shapes sharing a cloze number, and a
// c0 text annotation that generates no card.
const OCCLUSION =
  '{{c1::image-occlusion:rect:left=.2325:top=.1104:width=.1371:height=.0412:oi=1}}<br>' +
  '{{c2::image-occlusion:rect:left=.5:top=.2:width=.1:height=.05:oi=1}}<br>' +
  '{{c2::image-occlusion:ellipse:left=.7:top=.6:rx=.05:ry=.03:oi=1}}<br>' +
  '{{c3::image-occlusion:polygon:left=.1:top=.8:points=.1,.8 .3,.8 .2,.95:oi=1}}<br>' +
  '{{c0::image-occlusion:text:left=.05:top=.05:text=Heart:scale=.5:fs=.05:oi=1}}<br>';
const FIELDS = [OCCLUSION, '<img src="heart.png">', 'Label the heart', 'The aorta is at the top.', 'private note'];

const ioNt = builtinNotetypes(0).find((nt) => nt.id === NT_IMAGE_OCCLUSION)!;

describe('image occlusion format (Anki fixture)', () => {
  it('parses every shape type with its ordinal and mode', () => {
    const shapes = parseOcclusions(OCCLUSION);
    expect(shapes.map((s) => [s.ordinal, s.type])).toEqual([
      [1, 'rect'],
      [2, 'rect'],
      [2, 'ellipse'],
      [3, 'polygon'],
      [0, 'text'],
    ]);
    expect(shapes[0]).toMatchObject({ left: 0.2325, top: 0.1104, width: 0.1371, height: 0.0412, occludeInactive: true });
    expect(shapes[2]).toMatchObject({ rx: 0.05, ry: 0.03 });
    expect(shapes[3].points).toEqual([
      { x: 0.1, y: 0.8 },
      { x: 0.3, y: 0.8 },
      { x: 0.2, y: 0.95 },
    ]);
    expect(shapes[4]).toMatchObject({ text: 'Heart', scale: 0.5, fontSize: 0.05 });
  });

  it('serializes back byte-for-byte the way Anki writes it', () => {
    expect(serializeOcclusions(parseOcclusions(OCCLUSION))).toBe(OCCLUSION);
  });

  it('formats coordinates like Anki floatToDisplay', () => {
    expect(floatToDisplay(0.2325)).toBe('.2325');
    expect(floatToDisplay(0.5)).toBe('.5');
    expect(floatToDisplay(0)).toBe('.0000');
    expect(floatToDisplay(1)).toBe('1.'); // Anki's formatting, trailing dot and all
    expect(floatToDisplay(0.123456)).toBe('.1235');
  });

  it('round-trips escaped colons in text annotations', () => {
    const field = '{{c0::image-occlusion:text:left=.1:top=.1:text=Ratio 1\\:2:scale=1.5}}<br>';
    expect(parseOcclusions(field)[0].text).toBe('Ratio 1:2');
    expect(serializeOcclusions(parseOcclusions(field))).toBe(field);
  });

  it('generates one card per mask group and none for c0', () => {
    expect(clozeNumbers(OCCLUSION)).toEqual([1, 2, 3]);
    expect(cardOrdinals(ioNt, FIELDS)).toEqual([0, 1, 2]);
  });

  it('the built-in note type matches Anki stock fields and kind', () => {
    expect(ioNt.name).toBe('Image Occlusion');
    expect(ioNt.kind).toBe('cloze');
    expect(ioNt.fields).toEqual(['Occlusion', 'Image', 'Header', 'Back Extra', 'Comments']);
    expect(ioNt.originalStockKind).toBe(6);
    expect(ioNt.templates[0].qfmt).toContain('{{cloze:Occlusion}}');
    expect(ioNt.templates[0].qfmt).toContain('id="image-occlusion-container"');
    expect(ioNt.templates[0].afmt).toContain('id="toggle"');
    expect(isImageOcclusionNotetype(ioNt)).toBe(true);
    // A clone from an older package, recognised by its field pair.
    expect(
      isImageOcclusionNotetype({ kind: 'cloze', fields: ['Occlusion', 'Image', 'Header', 'Back Extra', 'Comments'] }),
    ).toBe(true);
    expect(isImageOcclusionNotetype({ kind: 'cloze', fields: ['Text', 'Back Extra'] })).toBe(false);
  });

  // The built-in template is this app's own expression; only the
  // functional contract Anki's reviewer and mask editor look up by
  // name is shared (ids, CSS variable names, the setup entry point,
  // field names/tags/stock kind asserted above).
  it('the built-in template keeps the reviewer contract with its own wording and palette', () => {
    const { qfmt, afmt } = ioNt.templates[0];
    for (const side of [qfmt, afmt]) {
      expect(side).toContain('id="image-occlusion-container"');
      expect(side).toContain('id="image-occlusion-canvas"');
      expect(side).toContain('{{cloze:Occlusion}}');
      expect(side).toContain('{{Image}}');
      expect(side).toContain('anki.imageOcclusion.setup()');
      expect(side).toContain('could not be drawn');
    }
    expect(afmt).toContain('Show/hide masks');
    for (const name of [
      '--inactive-shape-color',
      '--active-shape-color',
      '--inactive-shape-border',
      '--active-shape-border',
      '--highlight-shape-color',
      '--highlight-shape-border',
    ]) {
      expect(ioNt.css).toContain(name);
    }
    // This app's palette, not the earlier built-in's.
    expect(ioNt.css).toContain('--inactive-shape-color: #f9d976');
    expect(ioNt.css).toContain('--active-shape-color: #ef7d7d');
  });

  it('extracts the image source from the Image field', () => {
    expect(imageFieldSrc('<img src="heart.png">')).toBe('heart.png');
    expect(imageFieldSrc("<img alt='x' src='a b.png'>")).toBe('a b.png');
    expect(imageFieldSrc('')).toBeUndefined();
  });
});

describe('image occlusion study rendering', () => {
  it('question covers the active mask, answer reveals it with a highlight', () => {
    const card = renderCard(ioNt, FIELDS, 1, { tags: [], deck: 'Anatomy' });
    // Header on both sides; Back Extra and the mask toggle on the
    // answer only; Comments on neither.
    expect(card.question).toContain('Label the heart');
    expect(card.answer).toContain('Label the heart');
    expect(card.question).not.toContain('The aorta');
    expect(card.answer).toContain('The aorta is at the top.');
    expect(card.question).not.toContain('id="toggle"');
    expect(card.answer).toContain('id="toggle"');
    expect(card.question).not.toContain('private note');
    expect(card.answer).not.toContain('private note');
    expect(card.question).toContain('<img src="heart.png">');
    // Card 2's two grouped shapes are the active masks on the question…
    expect(card.question.match(/class="cloze" data-ordinal="2"/g)).toHaveLength(2);
    expect(card.question).toContain('data-shape="ellipse"');
    // …the other masks are inactive but covered (oi=1)…
    expect(card.question).toContain('class="cloze-inactive" data-ordinal="1"');
    expect(card.question).toContain('data-occludeInactive="1"');
    // …and on the answer the active group is highlighted, not covered.
    expect(card.answer.match(/class="cloze-highlight" data-ordinal="2"/g)).toHaveLength(2);
    expect(card.answer).not.toContain('class="cloze" data-ordinal="2"');
    expect(card.answer).toContain('class="cloze-inactive" data-ordinal="3"');
    // The c0 annotation is always drawn.
    expect(card.question).toContain('class="cloze" data-ordinal="0"');
    expect(card.answer).toContain('data-text="Heart"');
  });

  it('Hide One leaves inactive masks uncovered (no oi flag)', () => {
    const hideOne = OCCLUSION.replaceAll(':oi=1', '');
    const card = renderCard(ioNt, [hideOne, ...FIELDS.slice(1)], 0, { tags: [], deck: '' });
    expect(card.question).toContain('class="cloze-inactive" data-ordinal="2"');
    expect(card.question).not.toContain('data-occludeInactive');
  });

  it('escapes shape values from imported notes', () => {
    const evil = '{{c1::image-occlusion:rect:left=.1:top=.1:width=.2:height=.2:fill="><script>alert(1)</script>}}<br>';
    const card = renderCard(ioNt, [evil, '<img src="x.png">', '', '', ''], 0, { tags: [], deck: '' });
    expect(card.question).not.toContain('<script>alert(1)</script>');
    expect(card.question).toContain('data-fill="&quot;&gt;&lt;script&gt;');
  });

});

describe('image occlusion in the collection', () => {
  it('addNote generates one card per group; the stock fields cannot be removed', async () => {
    const collection = new Collection(new MemoryPersistence());
    await collection.load();
    expect(collection.notetypes.get(NT_IMAGE_OCCLUSION)?.name).toBe('Image Occlusion');
    const note = collection.addNote(NT_IMAGE_OCCLUSION, FIELDS, [], DEFAULT_DECK_ID);
    expect(collection.cardsOfNote(note.id).map((c) => c.ord)).toEqual([0, 1, 2]);
    expect(() => collection.removeNotetypeField(NT_IMAGE_OCCLUSION, 0)).toThrow(/cannot be removed/);
    expect(() => collection.removeNotetypeField(NT_IMAGE_OCCLUSION, 1)).toThrow(/cannot be removed/);
    expect(() => collection.addNote(NT_IMAGE_OCCLUSION, ['', '<img src="x.png">', '', '', ''], [], DEFAULT_DECK_ID)).toThrow(
      /Draw at least one mask/,
    );
  });

  it('exports and re-imports with the stock kind, fields, and masks intact', async () => {
    const source = new Collection(new MemoryPersistence());
    await source.load();
    await source.putMedia('heart.png', new NodeBlob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) as Blob);
    source.addNote(NT_IMAGE_OCCLUSION, FIELDS, ['anatomy'], DEFAULT_DECK_ID);
    const exported = await exportApkg(source, DEFAULT_DECK_ID);

    const target = new Collection(new MemoryPersistence());
    await target.load();
    const result = await importApkg(target, exported.bytes);
    expect(result.partial).toBe(false);
    const note = [...target.notes.values()].find((n) => n.fields[0].includes('image-occlusion'));
    expect(note?.fields).toEqual(FIELDS);
    const nt = target.notetypes.get(note!.notetypeId)!;
    expect(nt.originalStockKind).toBe(6);
    expect(nt.fieldTags).toEqual([0, 1, 2, 3, 4]);
    expect(isImageOcclusionNotetype(nt)).toBe(true);
    expect(target.cardsOfNote(note!.id).map((c) => c.ord).sort()).toEqual([0, 1, 2]);
  });

  // #217: deleting every mask of a group and saving must remove that
  // group's card, journaled like any card deletion, without touching
  // the surviving cards or renumbering them.
  it('deleting a mask group removes its card on save, survivors untouched', async () => {
    const collection = new Collection(new MemoryPersistence());
    await collection.load();
    const note = collection.addNote(NT_IMAGE_OCCLUSION, FIELDS, [], DEFAULT_DECK_ID);
    const before = collection.cardsOfNote(note.id).sort((a, b) => a.ord - b.ord);
    expect(before.map((c) => c.ord)).toEqual([0, 1, 2]);
    await collection.answer(before[0].id, 3, 1000);
    await collection.answer(before[2].id, 3, 1000);
    const survivors = [before[0], before[2]].map((c) => ({ ...collection.cards.get(c.id)! }));
    expect(survivors.map((c) => c.reps)).toEqual([1, 1]);

    // Both c2 shapes deleted in the editor; c1, c3, and the c0 text
    // annotation remain, with no renumbering.
    const occlusion = parseOcclusions(FIELDS[0]).filter((s) => s.ordinal !== 2);
    collection.updateNote({
      ...collection.notes.get(note.id)!,
      fields: [serializeOcclusions(occlusion), ...FIELDS.slice(1)],
    });

    const after = collection.cardsOfNote(note.id).sort((a, b) => a.ord - b.ord);
    expect(after.map((c) => c.ord)).toEqual([0, 2]);
    expect(after.map((c) => c.uid)).toEqual(survivors.map((c) => c.uid));
    for (const [i, card] of after.entries()) {
      expect(card.reps).toBe(survivors[i].reps);
      expect(card.ivl).toBe(survivors[i].ivl);
      expect(card.due).toBe(survivors[i].due);
      expect(card.stability).toBe(survivors[i].stability);
    }
    expect(collection.notes.has(note.id)).toBe(true);
    // The removal is journaled for sync exactly like a card deletion:
    // one manual 'delete' event for the orphan, its Manual revlog row,
    // and a sync-journal entry for the card record.
    const deleteEvents = [...collection.events.values()].filter((e) => e.manual?.action === 'delete');
    expect(deleteEvents).toHaveLength(1);
    expect(deleteEvents[0].cardUid).toBe(before[1].uid);
    expect([...collection.revlog.values()].filter((r) => r.cardId === before[1].id)).toHaveLength(1);
    expect(collection.syncJournal.has(`cards:${before[1].id}`)).toBe(true);
    expect(collection.peekDeletedUid('cards', before[1].id)).toBe(before[1].uid);
    // Deletion is final: the edit is not undoable and stale undo
    // history is gone, so undo cannot restore the deleted mask's card.
    expect(collection.undoLabel).toBeUndefined();
    expect(collection.undo()).toBeUndefined();
    expect(collection.cards.has(before[1].id)).toBe(false);
  });

  it('cloze edits reconcile the same way; standard notes keep their cards', async () => {
    const collection = new Collection(new MemoryPersistence());
    await collection.load();
    const cloze = collection.addNote(
      NT_CLOZE,
      ['{{c1::hola}} means {{c2::hello}} and {{c3::hi}}', ''],
      [],
      DEFAULT_DECK_ID,
    );
    expect(collection.cardsOfNote(cloze.id)).toHaveLength(3);
    collection.updateNote({
      ...collection.notes.get(cloze.id)!,
      fields: ['{{c1::hola}} means hello and {{c3::hi}}', ''],
    });
    expect(collection.cardsOfNote(cloze.id).map((c) => c.ord).sort()).toEqual([0, 2]);
    // Removing every deletion removes every card but keeps the note,
    // so re-adding a deletion generates fresh cards.
    collection.updateNote({ ...collection.notes.get(cloze.id)!, fields: ['hola means hello', ''] });
    expect(collection.cardsOfNote(cloze.id)).toHaveLength(0);
    expect(collection.notes.has(cloze.id)).toBe(true);
    collection.updateNote({
      ...collection.notes.get(cloze.id)!,
      fields: ['{{c1::hola}} means hello', ''],
    });
    expect(collection.cardsOfNote(cloze.id).map((c) => c.ord)).toEqual([0]);

    // A standard note whose front is emptied keeps its card, as before.
    const basic = collection.addNote(NT_BASIC, ['front', 'back'], [], DEFAULT_DECK_ID);
    collection.updateNote({ ...collection.notes.get(basic.id)!, fields: ['', 'back'] });
    expect(collection.cardsOfNote(basic.id)).toHaveLength(1);
  });

  // Adding a field rewrites every note of the type inside one undoable
  // transaction (Manage.tsx); it is not a note save and must not delete
  // pre-existing orphan cards or break that transaction's undo.
  it('adding a field to a cloze type leaves orphan cards and undo intact', async () => {
    const collection = new Collection(new MemoryPersistence());
    await collection.load();
    const note = collection.addNote(NT_CLOZE, ['{{c1::hola}} {{c2::hello}}', ''], [], DEFAULT_DECK_ID);
    expect(collection.cardsOfNote(note.id)).toHaveLength(2);
    // A pre-existing orphan, as #217 or an import can leave: c2's text
    // is gone but its card remains.
    collection.updateNote(
      { ...collection.notes.get(note.id)!, fields: ['{{c1::hola}}', ''] },
      undefined,
      { reconcileCards: false },
    );

    const nt = collection.notetypes.get(NT_CLOZE)!;
    collection.transact('Add field', () => {
      collection.saveNotetype({ ...nt, fields: [...nt.fields, 'Hint'] });
      for (const n of collection.notes.values())
        if (n.notetypeId === NT_CLOZE)
          collection.updateNote({ ...n, fields: [...n.fields, ''] }, undefined, { reconcileCards: false });
    });
    expect(collection.cardsOfNote(note.id)).toHaveLength(2);
    expect(collection.notes.get(note.id)!.fields).toHaveLength(3);
    expect(collection.undoLabel).toBe('Add field');

    collection.undo();
    expect(collection.notetypes.get(NT_CLOZE)!.fields).toHaveLength(2);
    expect(collection.notes.get(note.id)!.fields).toEqual(['{{c1::hola}}', '']);
    expect(collection.cardsOfNote(note.id)).toHaveLength(2);

    // The orphan is removed on the next actual save of the note.
    collection.updateNote({ ...collection.notes.get(note.id)! });
    expect(collection.cardsOfNote(note.id).map((c) => c.ord)).toEqual([0]);
  });

  // Orphans can also arise from a template edit (the template stops
  // referencing the field holding the deletions); reconciliation is
  // deferred to the next save of the note, by design.
  it('a template edit orphans cards until the next note save', async () => {
    const collection = new Collection(new MemoryPersistence());
    await collection.load();
    const note = collection.addNote(NT_CLOZE, ['{{c1::hola}} {{c2::hello}}', 'extra'], [], DEFAULT_DECK_ID);
    expect(collection.cardsOfNote(note.id)).toHaveLength(2);
    const nt = collection.notetypes.get(NT_CLOZE)!;
    collection.saveNotetype({
      ...nt,
      templates: nt.templates.map((t) => ({ ...t, qfmt: '{{cloze:Back Extra}}' })),
    });
    expect(collection.cardsOfNote(note.id)).toHaveLength(2);
    collection.updateNote({ ...collection.notes.get(note.id)!, tags: ['tagged'] });
    expect(collection.cardsOfNote(note.id)).toHaveLength(0);
    expect(collection.notes.has(note.id)).toBe(true);
  });

  // A save that also changes the note's type must not reconcile: the
  // exemption is captured before the note is stored under its new
  // type, so cards the new type would orphan are kept (changeNotetype
  // is the path that reconciles type changes).
  it('a type-changing save does not delete cards', async () => {
    const collection = new Collection(new MemoryPersistence());
    await collection.load();
    const note = collection.addNote(NT_BASIC, ['front', 'back'], [], DEFAULT_DECK_ID);
    const original = collection.cardsOfNote(note.id)[0];
    collection.updateNote({
      ...collection.notes.get(note.id)!,
      notetypeId: NT_CLOZE,
      fields: ['{{c2::hola}}', ''],
    });
    const cards = collection.cardsOfNote(note.id).sort((a, b) => a.ord - b.ord);
    expect(cards.map((c) => c.ord)).toEqual([0, 1]);
    expect(cards[0].uid).toBe(original.uid);
    expect(collection.undoLabel).toBe('Edit note');
  });

  // A deleting save nested in another transaction makes that whole
  // transaction non-undoable and clears earlier history.
  it('a nested deleting save makes the outer transaction non-undoable', async () => {
    const collection = new Collection(new MemoryPersistence());
    await collection.load();
    const note = collection.addNote(NT_CLOZE, ['{{c1::hola}} {{c2::hello}}', ''], [], DEFAULT_DECK_ID);
    const orphan = collection.cardsOfNote(note.id).find((c) => c.ord === 1)!;
    collection.transact('Bulk edit', () => {
      collection.updateNote({ ...collection.notes.get(note.id)!, fields: ['{{c1::hola}}', ''] });
    });
    expect(collection.cards.has(orphan.id)).toBe(false);
    expect(collection.undoLabel).toBeUndefined();
    expect(collection.undo()).toBeUndefined();
    expect(collection.cards.has(orphan.id)).toBe(false);
  });

  // Renumbering the only deletion (c1 becomes c2) deletes the old card
  // and generates the new one in the same deck.
  it('renumbering c1 to c2 regenerates the card in the same deck', async () => {
    const collection = new Collection(new MemoryPersistence());
    await collection.load();
    const deck = collection.getOrCreateDeck('Spanish');
    const note = collection.addNote(NT_CLOZE, ['{{c1::hola}}', ''], [], deck.id);
    const original = collection.cardsOfNote(note.id)[0];
    collection.updateNote({ ...collection.notes.get(note.id)!, fields: ['{{c2::hola}}', ''] });
    const cards = collection.cardsOfNote(note.id);
    expect(cards).toHaveLength(1);
    expect(cards[0].ord).toBe(1);
    expect(cards[0].deckId).toBe(deck.id);
    expect(cards[0].uid).not.toBe(original.uid);
    expect(collection.cards.has(original.id)).toBe(false);
  });

  // Saving a note that is not currently stored, but whose cards are,
  // reconciles with the same non-undoable treatment as any deleting
  // save.
  it('saving an unstored note with orphan cards is not undoable', async () => {
    const source = new Collection(new MemoryPersistence());
    await source.load();
    const note = source.addNote(NT_CLOZE, ['{{c1::hola}} {{c2::hello}}', ''], [], DEFAULT_DECK_ID);
    const collection = new Collection(new MemoryPersistence());
    await collection.load();
    for (const card of source.cardsOfNote(note.id)) {
      expect(
        collection.applyFirestoreRecord('cards', { ...card } as unknown as Record<string, unknown>),
      ).toBe(true);
    }
    expect(collection.notes.has(note.id)).toBe(false);
    collection.updateNote({ ...note, fields: ['{{c1::hola}}', ''] });
    expect(collection.cardsOfNote(note.id).map((c) => c.ord)).toEqual([0]);
    expect(collection.undoLabel).toBeUndefined();
    expect(collection.undo()).toBeUndefined();
    expect(collection.cardsOfNote(note.id).map((c) => c.ord)).toEqual([0]);
  });
});


describe('image occlusion editor shapes (#212)', () => {
  // Shapes as the mask editor now creates them: a rotated rectangle,
  // a drawn ellipse and polygon, and a c0 text annotation with the
  // editor's default font size. Angle is ten-thousandths of a turn.
  const EDITOR_FIELD =
    '{{c1::image-occlusion:rect:left=.1:top=.1:angle=1250:width=.25:height=.2:oi=1}}<br>' +
    '{{c2::image-occlusion:ellipse:left=.5:top=.2:rx=.125:ry=.1:oi=1}}<br>' +
    '{{c3::image-occlusion:polygon:left=.1:top=.6:points=.1,.6 .3,.6 .2,.8:oi=1}}<br>' +
    '{{c0::image-occlusion:text:left=.05:top=.05:text=Heart:fs=.04:oi=1}}<br>';

  it('parses and serializes editor shapes byte-for-byte', () => {
    const shapes = parseOcclusions(EDITOR_FIELD);
    expect(shapes.map((s) => s.type)).toEqual(['rect', 'ellipse', 'polygon', 'text']);
    expect(shapes[0].angle).toBe(45);
    expect(shapes[3]).toMatchObject({ ordinal: 0, text: 'Heart', fontSize: 0.04 });
    expect(serializeOcclusions(shapes)).toBe(EDITOR_FIELD);
    expect(clozeNumbers(EDITOR_FIELD)).toEqual([1, 2, 3]);
  });

  it('exports and re-imports editor shapes intact', async () => {
    const fields = [EDITOR_FIELD, '<img src="heart.png">', '', '', ''];
    const source = new Collection(new MemoryPersistence());
    await source.load();
    await source.putMedia('heart.png', new NodeBlob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) as Blob);
    source.addNote(NT_IMAGE_OCCLUSION, fields, [], DEFAULT_DECK_ID);
    const exported = await exportApkg(source, DEFAULT_DECK_ID);

    const target = new Collection(new MemoryPersistence());
    await target.load();
    const result = await importApkg(target, exported.bytes);
    expect(result.partial).toBe(false);
    const note = [...target.notes.values()].find((n) => n.fields[0].includes('image-occlusion'));
    expect(note?.fields).toEqual(fields);
    expect(target.cardsOfNote(note!.id).map((c) => c.ord).sort()).toEqual([0, 1, 2]);
  });
});

describe('image occlusion field identity and preservation', () => {
  it('finds Occlusion/Image by tag when fields are renamed or reordered', () => {
    expect(
      imageOcclusionFieldIndexes({ fields: ['Masks', 'Picture', 'Header'], fieldTags: [0, 1, 2] }),
    ).toEqual({ occlusion: 0, image: 1 });
    expect(
      imageOcclusionFieldIndexes({ fields: ['Picture', 'Masks'], fieldTags: [1, 0] }),
    ).toEqual({ occlusion: 1, image: 0 });
    // Renamed with no tags: distinct positional fallbacks, never both 0.
    expect(imageOcclusionFieldIndexes({ fields: ['Masks', 'Picture'] })).toEqual({ occlusion: 0, image: 1 });
    expect(
      isImageOcclusionNotetype({
        kind: 'cloze',
        fields: ['Masks', 'Picture', 'Head', 'Extra'],
        fieldTags: [0, 1, 2, 3],
      }),
    ).toBe(true);
    // Anki's stock Cloze tags Text 0 / Back Extra 1 and is stock kind
    // 5: never image occlusion, with or without the stock kind.
    expect(
      isImageOcclusionNotetype({ kind: 'cloze', fields: ['Text', 'Back Extra'], fieldTags: [0, 1], originalStockKind: 5 }),
    ).toBe(false);
    expect(
      isImageOcclusionNotetype({ kind: 'cloze', fields: ['Text', 'Back Extra'], fieldTags: [0, 1] }),
    ).toBe(false);
  });

  it('preserves unknown shape types and unknown properties through an edit round-trip', () => {
    const field =
      '{{c1::image-occlusion:rect:left=.1:top=.1:width=.2:height=.2:future=xyz:oi=1}}<br>' +
      '{{c2::image-occlusion:star:left=.5:top=.5:points=.5,.5:oi=1}}<br>';
    const shapes = parseOcclusions(field);
    expect(shapes).toHaveLength(2);
    expect(serializeOcclusions(shapes)).toBe(field);
    // Moving the unknown shape updates left/top and keeps the rest.
    const moved = shapes.map((shape, i) => (i === 1 ? { ...shape, left: 0.6 } : shape));
    expect(serializeOcclusions(moved)).toContain('image-occlusion:star:left=.6:top=.5:points=.5,.5:oi=1');
  });
});

describe('image occlusion residuals', () => {
  it('keeps non-shape Occlusion content identifiable for preservation', () => {
    expect(occlusionFieldRemainder(OCCLUSION)).toBe('');
    expect(occlusionFieldRemainder(`${OCCLUSION}remember the {{c9::aorta}}<br>`)).toBe('remember the {{c9::aorta}}');
    // Internal line breaks and unparseable shape markup survive.
    expect(occlusionFieldRemainder(`${OCCLUSION}remember<br>this<br>`)).toBe('remember<br>this');
    expect(occlusionFieldRemainder('{{c1::image-occlusion:}}<br>')).toBe('{{c1::image-occlusion:}}');
  });

  it('an untagged field in a tagged IO type can be removed; tagged stock fields cannot', async () => {
    const collection = new Collection(new MemoryPersistence());
    await collection.load();
    const nt = collection.notetypes.get(NT_IMAGE_OCCLUSION)!;
    collection.saveNotetype({
      ...nt,
      fields: [...nt.fields, 'Source'],
      fieldTags: [0, 1, 2, 3, 4, null],
    });
    expect(() => collection.removeNotetypeField(NT_IMAGE_OCCLUSION, 0)).toThrow(/cannot be removed/);
    collection.removeNotetypeField(NT_IMAGE_OCCLUSION, 5);
    expect(collection.notetypes.get(NT_IMAGE_OCCLUSION)?.fields).toEqual(nt.fields);
    expect(collection.notetypes.get(NT_IMAGE_OCCLUSION)?.fieldTags).toEqual([0, 1, 2, 3, 4]);
  });
});
