/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { cardOrdinals, renderCard, TYPEANS_SLOT } from '../src/core/template';
import { compareTypeAnswer } from '../src/core/typeanswer';
import { blankNotetype } from '../src/core/notetypes';
import type { Notetype } from '../src/core/types';
import { col } from '../src/ui/state';
import { Study } from '../src/ui/Study';
import { sanitize } from '../src/ui/CardView';

// #40: type-in-the-answer. Comparison vectors are Anki's own
// (rslib/src/typeanswer.rs tests), with attribute quoting normalised
// to this codebase's HTML style.

const tick = () => new Promise<void>((r) => setTimeout(r, 50));

function notetype(qfmt: string, afmt: string, kind: Notetype['kind'] = 'standard'): Notetype {
  const nt = blankNotetype(4242, 'Typed', 0);
  return {
    ...nt,
    kind,
    fields: kind === 'cloze' ? ['Text', 'Back Extra'] : ['Front', 'Back'],
    templates: [{ name: 'Card 1', qfmt, afmt }],
  };
}

describe('compareTypeAnswer (Anki vectors)', () => {
  it('collapses an exact match to the expected text', () => {
    expect(compareTypeAnswer('123', '123')).toBe(
      '<code id="typeans"><span class="typeGood">123</span></code>',
    );
    expect(compareTypeAnswer('<div>123</div>', '123')).toBe(
      '<code id="typeans"><span class="typeGood">123</span></code>',
    );
  });

  it('shows the expected text unhighlighted for empty input', () => {
    expect(compareTypeAnswer('<div>123</div>', '')).toBe('<code id="typeans">123</code>');
  });

  it('escapes a correct answer that looks like HTML', () => {
    // The field stores the angle brackets escaped, as Anki fields do.
    expect(compareTypeAnswer('source &lt;dir&gt;/bin/activate', 'source <dir>/bin/activate')).toBe(
      '<code id="typeans"><span class="typeGood">source &lt;dir&gt;/bin/activate</span></code>',
    );
  });

  it('marks extra, wrong, and missing characters', () => {
    expect(compareTypeAnswer('123', '1123')).toBe(
      '<code id="typeans"><span class="typeBad">1</span><span class="typeGood">123</span>' +
        '<br><span id="typearrow">&darr;</span><br><span class="typeGood">123</span></code>',
    );
    expect(compareTypeAnswer('12', '1')).toBe(
      '<code id="typeans"><span class="typeGood">1</span><span class="typeMissed">-</span>' +
        '<br><span id="typearrow">&darr;</span><br><span class="typeGood">1</span>' +
        '<span class="typeMissed">2</span></code>',
    );
    // Anki's Spanish example: typed/expected token alignment.
    expect(compareTypeAnswer('¿Y ahora qué vamos a hacer?', 'y ahora qe vamosa hacer')).toBe(
      '<code id="typeans"><span class="typeBad">y</span><span class="typeGood"> ahora q</span>' +
        '<span class="typeBad">e</span><span class="typeGood"> vamos</span>' +
        '<span class="typeMissed">-</span><span class="typeGood">a hacer</span>' +
        '<span class="typeMissed">-</span><br><span id="typearrow">&darr;</span><br>' +
        '<span class="typeMissed">¿Y</span><span class="typeGood"> ahora q</span>' +
        '<span class="typeMissed">ué</span><span class="typeGood"> vamos</span>' +
        '<span class="typeMissed"> </span><span class="typeGood">a hacer</span>' +
        '<span class="typeMissed">?</span></code>',
    );
  });

  it('strips media tags, markup, and line breaks from the expected field', () => {
    expect(compareTypeAnswer('[sound:foo.mp3]<b>1</b> &nbsp;2', '1  2')).toBe(
      '<code id="typeans"><span class="typeGood">1  2</span></code>',
    );
    expect(compareTypeAnswer('one<br>two', 'one two')).toContain('typeGood');
  });

  it('type:nc ignores diacritics but shows them on the expected line', () => {
    expect(compareTypeAnswer('élite', 'elite', { combining: false })).toBe(
      '<code id="typeans"><span class="typeGood">élite</span></code>',
    );
    expect(compareTypeAnswer('élite', 'elite')).not.toContain('>élite</span></code>');
    expect(compareTypeAnswer('חוֹף', 'חופ', { combining: false })).toBe(
      '<code id="typeans"><span class="typeGood">חו</span><span class="typeBad">פ</span>' +
        '<br><span id="typearrow">&darr;</span><br><span class="typeGood">חוֹ</span>' +
        '<span class="typeMissed">ף</span></code>',
    );
  });

  it('type:ci ignores case and keeps the expected casing', () => {
    expect(compareTypeAnswer('Paris', 'paris', { ignoreCase: true })).toBe(
      '<code id="typeans"><span class="typeGood">Paris</span></code>',
    );
    expect(compareTypeAnswer('Paris', 'paris')).toContain('typeBad');
    expect(compareTypeAnswer('Ábaco', 'abaco', { combining: false, ignoreCase: true })).toBe(
      '<code id="typeans"><span class="typeGood">Ábaco</span></code>',
    );
  });

  it('survives the card sanitizer with classes and ids intact', () => {
    const html = sanitize(compareTypeAnswer('hola', 'hols'));
    expect(html).toContain('id="typeans"');
    expect(html).toContain('class="typeGood"');
    expect(html).toContain('class="typeBad"');
    expect(html).toContain('id="typearrow"');
  });
});

describe('{{type:…}} template rendering', () => {
  it('renders a slot on the question and reports the spec, without leaking the answer', () => {
    const nt = notetype('{{Front}}<br>{{type:Back}}', '{{FrontSide}}<hr id=answer>{{Back}}');
    const r = renderCard(nt, ['hello', 'hola'], 0, { tags: [], deck: 'Default' });
    expect(r.question).toBe(`hello<br>${TYPEANS_SLOT}`);
    expect(r.question).not.toContain('hola');
    expect(r.answer).toContain(TYPEANS_SLOT);
    expect(r.typeAnswer).toEqual({ field: 'Back', expected: 'hola', combining: true, ignoreCase: false });
  });

  it('parses nc/ci modifiers in any order', () => {
    const nt = notetype('{{type:ci:nc:Back}}', '{{Back}}');
    const r = renderCard(nt, ['x', 'Élite'], 0, { tags: [], deck: '' });
    expect(r.typeAnswer).toMatchObject({ combining: false, ignoreCase: true });
  });

  it('only the first question-side type tag gets a slot', () => {
    const nt = notetype('{{type:Back}} {{type:Front}}', '{{Back}}');
    const r = renderCard(nt, ['hello', 'hola'], 0, { tags: [], deck: '' });
    expect(r.question).toBe(`${TYPEANS_SLOT} `);
    expect(r.typeAnswer?.field).toBe('Back');
  });

  it('type:cloze expects the active deletion, comma-joined when several differ', () => {
    const nt = notetype(
      '{{cloze:Text}}<br>{{type:cloze:Text}}',
      '{{cloze:Text}}<br>{{type:cloze:Text}}<br>{{Back Extra}}',
      'cloze',
    );
    const values = ['{{c1::hola}} means {{c1::hello::greeting}} and {{c2::adios}}', 'extra'];
    const first = renderCard(nt, values, 0, { tags: [], deck: '' });
    expect(first.typeAnswer?.expected).toBe('hola, hello');
    expect(first.answer).toContain(TYPEANS_SLOT);
    const second = renderCard(nt, values, 1, { tags: [], deck: '' });
    expect(second.typeAnswer?.expected).toBe('adios');
    const identical = renderCard(nt, ['{{c1::hola}} {{c1::hola}}', ''], 0, { tags: [], deck: '' });
    expect(identical.typeAnswer?.expected).toBe('hola');
  });

  it('a template whose only content is {{type:Field}} still generates a card', () => {
    const nt = notetype('{{type:Back}}', '{{Back}}');
    expect(cardOrdinals(nt, ['hello', 'hola'])).toEqual([0]);
    expect(cardOrdinals(nt, ['hello', ''])).toEqual([]);
    // A type: tag that never renders on the question side generates
    // nothing: answer-template only, or inside a false conditional.
    expect(cardOrdinals(notetype('static', '{{type:Back}}'), ['hello', 'hola'])).toEqual([]);
    expect(
      cardOrdinals(notetype('{{#Back}}{{type:Front}}{{/Back}}', '{{Front}}'), ['hello', '']),
    ).toEqual([]);
  });
});

describe('study screen type-in-the-answer', () => {
  let root: HTMLElement;

  beforeEach(async () => {
    await col.wipe();
    col.saveSettings({ tutorialSeen: true });
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    render(null, root);
    root.remove();
  });

  function typeInput(): HTMLInputElement {
    const host = root.querySelector('.card-front .card-host') as HTMLElement;
    const input = host.shadowRoot?.querySelector<HTMLInputElement>('input#typeans');
    expect(input, 'type-answer input').not.toBeNull();
    return input!;
  }

  function backHtml(): string {
    const host = root.querySelector('.back-face .card-host') as HTMLElement;
    return host.shadowRoot?.innerHTML ?? '';
  }

  it('types, reveals with Enter, shows the comparison, and grades by keyboard', async () => {
    const nt = col.createNotetype('Typed vocab');
    col.saveNotetype({
      ...nt,
      templates: [
        { name: 'Card 1', qfmt: '{{Front}}<br>{{type:Back}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' },
      ],
    });
    const deck = col.getOrCreateDeck('Typed deck');
    col.addNote(nt.id, ['hello', 'hola'], [], deck.id);
    // Identical second card: its question HTML matches the first, so
    // the shadow DOM is not rebuilt between cards.
    col.addNote(nt.id, ['hello', 'hola'], [], deck.id);

    render(h(Study, { deckId: deck.id }), root);
    await tick();
    await tick();

    const input = typeInput();
    // Space and digits typed into the box are text, not flip/grade keys.
    for (const key of [' ', '1', 'e']) {
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
    }
    await tick();
    expect(root.querySelector('.show-answer')).not.toBeNull();

    input.value = 'hols';
    input.dispatchEvent(new window.Event('input', { bubbles: true, composed: true }));
    await tick();
    // Typing re-renders the study screen; the input must survive it.
    expect(typeInput()).toBe(input);
    expect(input.value).toBe('hols');

    // Enter confirming an IME composition must not reveal.
    input.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        composed: true,
        cancelable: true,
        isComposing: true,
      }),
    );
    await tick();
    expect(root.querySelector('.show-answer')).not.toBeNull();

    input.dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }),
    );
    await tick();
    await tick();
    expect(root.querySelector('.grade-row')).not.toBeNull();
    const back = backHtml();
    expect(back).toContain('id="typeans"');
    expect(back).toContain('typeGood');
    expect(back).toContain('typeBad');
    expect(back).toContain('typeMissed');

    // After reveal the hidden box is blurred/disabled, so 1-4 grade.
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '3', bubbles: true }));
    await tick();
    await tick();
    expect(root.querySelector('.show-answer')).not.toBeNull();
    const next = typeInput();
    expect(next.value).toBe('');
    expect(next.disabled).toBe(false);
    // Identical HTML means no shadow rebuild; the box must still be
    // refocused for keyboard typing.
    const host = root.querySelector('.card-front .card-host') as HTMLElement;
    expect(host.shadowRoot?.activeElement).toBe(next);
  });
});
