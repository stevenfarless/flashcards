/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { DEFAULT_DECK_ID } from '../src/core/collection';
import { col, useToast } from '../src/ui/state';
import { NotetypeEditor } from '../src/ui/Manage';

// #45 note-type deletion UI: the editor's Delete row confirms with the
// exact note/card counts before deleting, and refuses built-in types.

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

// Renders the current toast message, as App does, so refusals can be
// asserted on the message the user actually sees.
function ToastProbe() {
  const [toastState] = useToast();
  return h('div', { class: 'toast-probe' }, toastState?.msg ?? '');
}

function clickButton(text: string, scope: ParentNode = document.body) {
  const button = [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  expect(button, `button "${text}"`).toBeTruthy();
  button!.click();
}

describe('delete note type in the editor (#45)', () => {
  it('confirms with exact counts, then deletes the type with its notes and cards', async () => {
    const nt = col.createNotetype('Vocabulary');
    const note = col.addNote(nt.id, ['hola', 'hello'], [], DEFAULT_DECK_ID);
    render(h(NotetypeEditor, { id: nt.id }), root);
    await tick();

    clickButton('Delete note type', root);
    await tick();
    expect(document.body.textContent).toContain('Delete “Vocabulary”?');
    expect(document.body.textContent).toContain('1 note(s) and 1 card(s) using this note type will be permanently deleted');
    // Nothing is deleted until the confirmation is accepted.
    expect(col.notetypes.has(nt.id)).toBe(true);

    clickButton('Delete');
    await tick();
    expect(col.notetypes.has(nt.id)).toBe(false);
    expect(col.notes.has(note.id)).toBe(false);
    expect(col.cardsOfNote(note.id)).toEqual([]);
  });

  it('states that an unused type has no notes, and cancelling keeps it', async () => {
    const nt = col.createNotetype('Vocabulary');
    render(h(NotetypeEditor, { id: nt.id }), root);
    await tick();

    clickButton('Delete note type', root);
    await tick();
    expect(document.body.textContent).toContain('not used by any notes');

    clickButton('Cancel');
    await tick();
    expect(col.notetypes.has(nt.id)).toBe(true);
  });

  it('refuses to delete a built-in type, with a toast saying so', async () => {
    const basic = [...col.notetypes.values()].find((t) => t.name === 'Basic')!;
    render(h('div', null, h(NotetypeEditor, { id: basic.id }), h(ToastProbe, null)), root);
    await tick();

    clickButton('Delete note type', root);
    await tick();
    // No confirmation is offered; the refusal toasts and the type stays.
    expect(document.body.textContent).not.toContain('Delete “Basic”?');
    expect(root.querySelector('.toast-probe')?.textContent).toBe('Built-in note types cannot be deleted');
    expect(col.notetypes.has(basic.id)).toBe(true);
  });

  it('counts notes held in a pending deck delete in the confirmation', async () => {
    const deck = col.getOrCreateDeck('Words');
    const nt = col.createNotetype('Vocabulary');
    const note = col.addNote(nt.id, ['hola', 'hello'], [], deck.id);
    // The note is inside the deck delete's Undo window: out of the live
    // maps, but the deletion still destroys it, so it must be counted.
    expect(col.beginDeckDelete(deck.id)).toBe(true);
    expect(col.notes.has(note.id)).toBe(false);
    render(h(NotetypeEditor, { id: nt.id }), root);
    await tick();

    clickButton('Delete note type', root);
    await tick();
    expect(document.body.textContent).toContain('1 note(s) and 1 card(s) using this note type will be permanently deleted');

    clickButton('Delete');
    await tick();
    expect(col.notetypes.has(nt.id)).toBe(false);
    // Undoing the deck delete restores the deck, not the deleted note.
    expect(col.cancelDeckDelete(deck.id)).toBe(true);
    expect(col.decks.has(deck.id)).toBe(true);
    expect(col.notes.has(note.id)).toBe(false);
  });
});
