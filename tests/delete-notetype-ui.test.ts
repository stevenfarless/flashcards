/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { DEFAULT_DECK_ID } from '../src/core/collection';
import { col } from '../src/ui/state';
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

  it('refuses to delete a built-in type', async () => {
    const basic = [...col.notetypes.values()].find((t) => t.name === 'Basic')!;
    render(h(NotetypeEditor, { id: basic.id }), root);
    await tick();

    clickButton('Delete note type', root);
    await tick();
    // No confirmation is offered; the type stays.
    expect(document.body.textContent).not.toContain('Delete “Basic”?');
    expect(col.notetypes.has(basic.id)).toBe(true);
  });
});
