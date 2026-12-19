/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { DEFAULT_DECK_ID } from '../src/core/collection';
import { col } from '../src/ui/state';
import { ChangeNotetypeSheet } from '../src/ui/ChangeNotetype';

// #45 step 3 UI: the Browse change-note-type sheet states the field
// mapping defaults, dropped fields, and card counts before applying.

const tick = () => new Promise<void>((r) => setTimeout(r, 50));
let root: HTMLElement;

beforeEach(async () => {
  await col.wipe();
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
});

describe('change note type sheet (#45)', () => {
  it('shows mapping defaults, dropped fields, and card counts, then applies', async () => {
    const make = (name: string, fields: string[], templates: { name: string; qfmt: string; afmt: string }[]) => {
      const nt = col.createNotetype(name);
      col.saveNotetype({ ...nt, fields, templates });
      return col.notetypes.get(nt.id)!;
    };
    const source = make('Vocabulary', ['Front', 'Back', 'Extra'], [
      { name: 'Card 1', qfmt: '{{Front}}', afmt: '{{Back}}' },
      { name: 'Card 2', qfmt: '{{Back}}', afmt: '{{Front}}' },
    ]);
    const target = make('Reversed vocab', ['back', 'Front'], [
      { name: 'Recall', qfmt: '{{back}}', afmt: '{{Front}}' },
    ]);
    const note = col.addNote(source.id, ['hola', 'hello', 'greeting'], [], DEFAULT_DECK_ID);
    let done = false;
    render(
      h(ChangeNotetypeSheet, { noteIds: [note.id], onClose: () => {}, onDone: () => (done = true) }),
      root,
    );
    await tick();

    const select = root.querySelector<HTMLSelectElement>('#change-nt-target')!;
    select.value = String(target.id);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();

    const text = root.textContent ?? '';
    expect(text).toContain('Change note type');
    expect(text).toContain('Dropped: Extra');
    expect(text).toContain('Not kept: Card 2');
    expect(text).toContain('1 card(s) keep their scheduling');
    expect(text).toContain('1 card(s) are permanently deleted');
    // Field defaults: back <- Back (case-insensitive name), Front <- Front.
    const fieldSelects = [...root.querySelectorAll<HTMLSelectElement>('select[aria-label^="Source for"]')];
    expect(fieldSelects.map((s) => s.value)).toEqual(['1', '0']);

    const change = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Change')!;
    change.click();
    await tick();
    expect(done).toBe(true);
    expect(col.notes.get(note.id)).toMatchObject({ notetypeId: target.id, fields: ['hello', 'hola'] });
    expect(col.cardsOfNote(note.id)).toHaveLength(1);
  });

  it('offers cloze targets for standard notes and states cards are deleted and regenerated', async () => {
    const basic = [...col.notetypes.values()].find((t) => t.name === 'Basic')!;
    const cloze = [...col.notetypes.values()].find((t) => t.name === 'Cloze')!;
    const note = col.addNote(basic.id, ['{{c1::hola}} means hello', 'extra'], [], DEFAULT_DECK_ID);
    const oldCard = col.cardsOfNote(note.id)[0];
    render(h(ChangeNotetypeSheet, { noteIds: [note.id], onClose: () => {}, onDone: () => {} }), root);
    await tick();
    const options = [...root.querySelectorAll('#change-nt-target option')].map((o) => o.textContent);
    expect(options).toContain('Cloze');

    const select = root.querySelector<HTMLSelectElement>('#change-nt-target')!;
    select.value = String(cloze.id);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();

    const text = root.textContent ?? '';
    expect(text).toContain('All existing cards are permanently deleted');
    expect(text).toContain('scheduling is not carried across');
    expect(text).toContain('0 card(s) keep their scheduling');
    expect(text).toContain('1 new card(s) are created');
    expect(text).toContain('1 card(s) are permanently deleted');
    // No card-template mapping is offered for a cross-kind conversion.
    expect(root.querySelectorAll('select[aria-label^="Card kept for"]')).toHaveLength(0);

    const change = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Change')!;
    change.click();
    await tick();
    expect(col.notes.get(note.id)).toMatchObject({ notetypeId: cloze.id });
    const cards = col.cardsOfNote(note.id);
    expect(cards).toHaveLength(1);
    expect(cards[0].uid).not.toBe(oldCard.uid);
    expect(cards[0].reps).toBe(0);
  });

  it('offers standard targets for cloze notes with the same warning', async () => {
    const basic = [...col.notetypes.values()].find((t) => t.name === 'Basic')!;
    const cloze = [...col.notetypes.values()].find((t) => t.name === 'Cloze')!;
    const note = col.addNote(cloze.id, ['{{c1::hola}} means {{c2::hello}}', 'extra'], [], DEFAULT_DECK_ID);
    expect(col.cardsOfNote(note.id)).toHaveLength(2);
    render(h(ChangeNotetypeSheet, { noteIds: [note.id], onClose: () => {}, onDone: () => {} }), root);
    await tick();

    const select = root.querySelector<HTMLSelectElement>('#change-nt-target')!;
    select.value = String(basic.id);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();

    const text = root.textContent ?? '';
    expect(text).toContain('All existing cards are permanently deleted');
    expect(text).toContain('scheduling is not carried across');
    expect(text).toContain('0 card(s) keep their scheduling');
    expect(text).toContain('2 card(s) are permanently deleted');
    expect(root.querySelectorAll('select[aria-label^="Card kept for"]')).toHaveLength(0);

    const change = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Change')!;
    change.click();
    await tick();
    expect(col.notes.get(note.id)).toMatchObject({ notetypeId: basic.id });
    expect(col.cardsOfNote(note.id)).toHaveLength(1);
    expect(col.cardsOfNote(note.id)[0].reps).toBe(0);
  });
});
