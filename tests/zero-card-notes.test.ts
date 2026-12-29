/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { Collection, DEFAULT_DECK_ID } from '../src/core/collection';
import { MemoryPersistence } from '../src/core/db';
import { NT_BASIC, NT_CLOZE, NT_IMAGE_OCCLUSION } from '../src/core/notetypes';
import { col } from '../src/ui/state';
import { Browse, resetBrowseSessionSearch } from '../src/ui/Browse';
import { NoteEditor } from '../src/ui/Editor';
import { exportNotesText } from '../src/importers/csv';

// #220: a note whose cards were all removed on save (cloze deletion or
// occlusion mask edited out) must stay findable in Browse and deletable
// from its editor. Browse searches cards, so zero-card notes need their
// own note-level matching; card-only terms must not match them.

const tick = () => new Promise<void>((r) => setTimeout(r, 50));
let root: HTMLElement;

beforeEach(async () => {
  await col.wipe();
  location.hash = '#/';
  localStorage.clear();
  resetBrowseSessionSearch();
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  document.body.querySelectorAll('.backdrop').forEach((el) => el.remove());
});

function clickButton(text: string, scope: ParentNode = document.body) {
  const button = [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  expect(button, `button "${text}"`).toBeTruthy();
  button!.click();
}

function input(el: Element, value: string) {
  const field = el as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(field, value);
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
}

/** The #220 repro: cloze note saved, then its only deletion edited out. */
function emptiedClozeNote() {
  const note = col.addNote(NT_CLOZE, ['The capital is {{c1::Paris}}', ''], ['geo'], DEFAULT_DECK_ID);
  expect(col.cardsOfNote(note.id)).toHaveLength(1);
  col.updateNote({ ...col.notes.get(note.id)!, fields: ['The capital is Paris', ''] });
  expect(col.cardsOfNote(note.id)).toEqual([]);
  return note;
}

describe('zero-card note search (#220)', () => {
  it('matches note-level terms and rejects card-only terms', async () => {
    const c = new Collection(new MemoryPersistence());
    await c.load();
    const cloze = c.addNote(NT_CLOZE, ['The capital is {{c1::Paris}}', ''], ['geo'], DEFAULT_DECK_ID);
    c.updateNote({ ...c.notes.get(cloze.id)!, fields: ['The capital is Paris', ''] });
    const io = c.addNote(
      NT_IMAGE_OCCLUSION,
      [
        '{{c1::image-occlusion:rect:left=.1:top=.1:width=.2:height=.2:oi=1}}',
        '<img src="heart.png">',
        'Heart diagram',
        '',
        '',
      ],
      ['anatomy'],
      DEFAULT_DECK_ID,
    );
    c.updateNote({ ...c.notes.get(io.id)!, fields: ['', '<img src="heart.png">', 'Heart diagram', '', ''] });
    const basic = c.addNote(NT_BASIC, ['perro', 'dog'], [], DEFAULT_DECK_ID);
    expect(c.cardsOfNote(cloze.id)).toEqual([]);
    expect(c.cardsOfNote(io.id)).toEqual([]);

    const ids = (q: string) => c.searchZeroCardNotes(q).map((n) => n.id);
    // Empty query and note-level terms find both emptied notes, never
    // the note that still has a card.
    expect(ids('').sort()).toEqual([cloze.id, io.id].sort());
    expect(ids('Paris')).toEqual([cloze.id]);
    expect(ids('tag:geo')).toEqual([cloze.id]);
    expect(ids('note:Cloze')).toEqual([cloze.id]);
    expect(ids('Heart')).toEqual([io.id]);
    expect(ids(`nid:${io.id}`)).toEqual([io.id]);
    expect(ids('perro')).toEqual([]);
    // Card-only terms cannot match a note with no cards.
    expect(ids('is:new')).toEqual([]);
    expect(ids('deck:Default')).toEqual([]);
    expect(ids('flag:0')).toEqual([]);
    expect(ids('Paris is:new')).toEqual([]);
    expect(ids('Paris or Heart').sort()).toEqual([cloze.id, io.id].sort());
    // Negating a card-only term matches: the note is in no card state
    // and no deck, as in Anki's notes mode.
    expect(ids('-is:new').sort()).toEqual([cloze.id, io.id].sort());
    expect(ids('-deck:Default').sort()).toEqual([cloze.id, io.id].sort());
    // Malformed card-only terms error as they do in card search.
    expect(() => c.searchZeroCardNotes('flag:9')).toThrow();
    expect(() => c.searchZeroCardNotes('prop:bogus=1')).toThrow();
    expect(() => c.searchZeroCardNotes('is:bogus')).toThrow();
    // Text export includes zero-card notes (empty deck column).
    const text = exportNotesText(c, [cloze.id, basic.id]);
    expect(text).toContain('The capital is Paris');
    expect(text).toContain('perro');
    // Card search itself is unchanged.
    expect(c.search('perro')).toHaveLength(1);
    expect(c.search('Paris')).toEqual([]);
    expect(basic.id).toBeTruthy();
  });
});

describe('zero-card notes in Browse and the editor (#220)', () => {
  it('lists the emptied cloze note in Browse, searchable by its text', async () => {
    const note = emptiedClozeNote();
    col.addNote(NT_BASIC, ['perro', 'dog'], [], DEFAULT_DECK_ID);
    render(h(Browse, null), root);
    await tick();
    await tick();
    // One card row plus the zero-card note row.
    expect(root.querySelectorAll('.card-row').length).toBe(2);
    expect(root.textContent).toContain('No cards');
    expect(root.textContent).toContain('The capital is Paris');

    input(root.querySelector('#browse-search')!, 'Paris');
    await tick();
    expect(root.querySelectorAll('.card-row').length).toBe(1);
    expect(root.textContent).toContain('The capital is Paris');

    // A card-state chip excludes it again: it has no card to be new.
    input(root.querySelector('#browse-search')!, '');
    await tick();
    const chips = [...root.querySelectorAll('.chip')];
    (chips.find((chip) => chip.textContent === 'New') as HTMLButtonElement).click();
    await tick();
    expect(root.querySelectorAll('.card-row').length).toBe(1);
    expect(root.textContent).not.toContain('The capital is Paris');
    expect(col.notes.has(note.id)).toBe(true);
  });

  it('deletes the zero-card note from its editor after confirmation', async () => {
    const note = emptiedClozeNote();
    let done = false;
    render(h(NoteEditor, { noteId: note.id, onDone: () => (done = true) }), root);
    await tick();

    clickButton('Delete note', root);
    await tick();
    expect(document.body.textContent).toContain('Delete note?');
    // Nothing is deleted until the confirmation is accepted.
    expect(col.notes.has(note.id)).toBe(true);

    clickButton('Delete');
    await tick();
    expect(col.notes.has(note.id)).toBe(false);
    expect(done).toBe(true);
  });

  it('offers Delete note for a normal note too, and cancelling keeps it', async () => {
    const note = col.addNote(NT_BASIC, ['perro', 'dog'], [], DEFAULT_DECK_ID);
    render(h(NoteEditor, { noteId: note.id, onDone: () => {} }), root);
    await tick();

    clickButton('Delete note', root);
    await tick();
    expect(document.body.textContent).toContain('The note and its 1 card will be permanently deleted.');
    clickButton('Cancel');
    await tick();
    expect(col.notes.has(note.id)).toBe(true);
    expect(col.cardsOfNote(note.id)).toHaveLength(1);
  });

  it('does not offer Delete note when adding a new note', async () => {
    render(h(NoteEditor, { onDone: () => {} }), root);
    await tick();
    expect([...root.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Delete note')).toBe(false);
  });
});

describe('zero-card notes in Browse multi-select (#220)', () => {
  it('selects, clears, and bulk-deletes a zero-card note; card-only actions are hidden', async () => {
    const note = emptiedClozeNote();
    render(h(Browse, null), root);
    await tick();
    await tick();

    clickButton('Select', root);
    await tick();
    (root.querySelector('.card-row') as HTMLButtonElement).click();
    await tick();
    expect(root.querySelector('.bulk-bar')?.textContent).toContain('Actions (1)');
    // Suspend is card-only and must not appear for a note-only selection.
    expect(root.querySelector('.bulk-bar')?.textContent).not.toContain('Suspend');

    clickButton('Clear', root);
    await tick();
    expect(root.querySelector('.bulk-bar')).toBeNull();

    (root.querySelector('.card-row') as HTMLButtonElement).click();
    await tick();
    clickButton('Actions (1)', root);
    await tick();
    const sheet = document.body.textContent ?? '';
    expect(sheet).toContain('Delete 1 note(s)');
    expect(sheet).not.toContain('Create filtered deck from selection');
    expect(sheet).not.toContain('Bury');

    clickButton('Delete 1 note(s)');
    await tick();
    expect(document.body.textContent).toContain('Delete notes?');
    expect(document.body.textContent).toContain('1 note(s) and 0 card(s) will be permanently deleted.');
    clickButton('Delete');
    await tick();
    expect(col.notes.has(note.id)).toBe(false);
    expect(root.querySelector('.bulk-bar')).toBeNull();
  });
});
