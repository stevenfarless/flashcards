import { describe, expect, it } from 'vitest';
import { cardOrdinals, clozeNumbers, renderCard, renderCloze } from '../src/core/template';
import { blankNotetype, builtinNotetypes, NT_CLOZE } from '../src/core/notetypes';
import type { Notetype } from '../src/core/types';

function clozeTemplate(qfmt: string, afmt: string): Notetype {
  return {
    ...blankNotetype(4242, 'Nested cloze', 0),
    kind: 'cloze',
    fields: ['Text', 'Back Extra'],
    templates: [{ name: 'Cloze', qfmt, afmt }],
  };
}

// #42: nested cloze deletions. The fixture sentence is the Anki
// manual's nested-cloze example (supported since Anki 2.1.56, inner
// deletion entirely within the outer): one card per cloze number,
// the outer card hides everything inside it, and the inner card
// shows the outer text with only the inner deletion hidden.

const clozeNt = builtinNotetypes(0).find((nt) => nt.id === NT_CLOZE)!;
const nested = '{{c1::Canberra was {{c2::founded}}}} in 1913';

describe('nested cloze (Anki manual fixture)', () => {
  it('generates one card per distinct cloze number, inner included', () => {
    expect(clozeNumbers(nested)).toEqual([1, 2]);
    expect(cardOrdinals(clozeNt, [nested, ''])).toEqual([0, 1]);
  });

  it('outer card hides everything inside, inner text included', () => {
    const card = renderCard(clozeNt, [nested, 'extra'], 0, { tags: [], deck: '' });
    expect(card.question).toBe(
      '<span class="cloze" data-cloze="Canberra was founded">[...]</span> in 1913',
    );
    expect(card.answer).toBe(
      '<span class="cloze">Canberra was founded</span> in 1913<br>\nextra',
    );
  });

  it('inner card shows the outer text with only the inner deletion hidden', () => {
    const card = renderCard(clozeNt, [nested, 'extra'], 1, { tags: [], deck: '' });
    expect(card.question).toBe(
      'Canberra was <span class="cloze" data-cloze="founded">[...]</span> in 1913',
    );
    expect(card.answer).toBe(
      'Canberra was <span class="cloze">founded</span> in 1913<br>\nextra',
    );
  });

  it('supports three levels of nesting', () => {
    const text = '{{c1::a {{c2::b {{c3::c}} d}} e}} f';
    expect(clozeNumbers(text)).toEqual([1, 2, 3]);
    expect(renderCloze(text, 1, true)).toBe(
      '<span class="cloze" data-cloze="a b c d e">[...]</span> f',
    );
    expect(renderCloze(text, 2, true)).toBe(
      'a <span class="cloze" data-cloze="b c d">[...]</span> e f',
    );
    expect(renderCloze(text, 3, true)).toBe(
      'a b <span class="cloze" data-cloze="c">[...]</span> d e f',
    );
    expect(renderCloze(text, 3, false)).toBe('a b <span class="cloze">c</span> d e f');
  });

  it('keeps hints on outer and inner deletions', () => {
    const text = '{{c1::outer {{c2::inner::verb}} text::place}} end';
    expect(renderCloze(text, 1, true)).toBe(
      '<span class="cloze" data-cloze="outer inner text">[place]</span> end',
    );
    expect(renderCloze(text, 2, true)).toBe(
      'outer <span class="cloze" data-cloze="inner">[verb]</span> text end',
    );
    expect(renderCloze(text, 2, false)).toBe('outer <span class="cloze">inner</span> text end');
  });

  it('a hint may follow a nested deletion with nothing after it', () => {
    const text = '{{c1::{{c2::inner}}::hint}}';
    expect(renderCloze(text, 1, true)).toBe(
      '<span class="cloze" data-cloze="inner">[hint]</span>',
    );
    expect(renderCloze(text, 2, true)).toBe(
      '<span class="cloze" data-cloze="inner">[...]</span>',
    );
  });

  it('same number nested in itself hides as one deletion', () => {
    const text = '{{c1::a {{c1::b}} c}} and {{c2::d}}';
    expect(clozeNumbers(text)).toEqual([1, 2]);
    expect(renderCloze(text, 1, true)).toBe(
      '<span class="cloze" data-cloze="a b c">[...]</span> and d',
    );
    expect(renderCloze(text, 2, true)).toBe(
      'a b c and <span class="cloze" data-cloze="d">[...]</span>',
    );
  });

  it('siblings and repeated numbers alongside nesting still work', () => {
    const text = '{{c1::one}} {{c2::two {{c3::three}}}} {{c1::uno}}';
    expect(clozeNumbers(text)).toEqual([1, 2, 3]);
    expect(cardOrdinals(clozeNt, [text, ''])).toEqual([0, 1, 2]);
    expect(renderCloze(text, 1, true)).toBe(
      '<span class="cloze" data-cloze="one">[...]</span> two three ' +
        '<span class="cloze" data-cloze="uno">[...]</span>',
    );
  });

  it('HTML inside nested deletions is preserved, hints stay escaped', () => {
    const text = '{{c1::<b>bold {{c2::inner}}</b>::<hint>}}';
    expect(renderCloze(text, 1, true)).toBe(
      '<span class="cloze" data-cloze="&lt;b&gt;bold inner&lt;/b&gt;">[&lt;hint&gt;]</span>',
    );
    expect(renderCloze(text, 2, false)).toBe('<b>bold <span class="cloze">inner</span></b>');
  });
});

describe('nested cloze in type:cloze and tts', () => {
  it('type:cloze expects the flattened active deletion', () => {
    const nt = clozeTemplate(
      '{{cloze:Text}}<br>{{type:cloze:Text}}',
      '{{cloze:Text}}<br>{{type:cloze:Text}}',
    );
    expect(renderCard(nt, [nested, ''], 0, { tags: [], deck: '' }).typeAnswer?.expected).toBe(
      'Canberra was founded',
    );
    expect(renderCard(nt, [nested, ''], 1, { tags: [], deck: '' }).typeAnswer?.expected).toBe(
      'founded',
    );
    // Same number nested in itself is one answer, not two.
    const same = '{{c1::a {{c1::b}} c}}';
    expect(renderCard(nt, [same, ''], 0, { tags: [], deck: '' }).typeAnswer?.expected).toBe(
      'a b c',
    );
  });

  it('tts cloze-only and plain field speech flatten nesting, hints dropped', () => {
    const only = clozeTemplate('{{tts en_US:cloze-only:Text}}', '{{cloze:Text}}');
    expect(renderCard(only, [nested, ''], 0, { tags: [], deck: '' }).tts[0].text).toBe(
      'Canberra was founded',
    );
    expect(renderCard(only, [nested, ''], 1, { tags: [], deck: '' }).tts[0].text).toBe('founded');
    const plain = clozeTemplate('{{tts en_US:Text}}', '{{cloze:Text}}');
    const hinted = '{{c1::outer {{c2::inner::verb}} text::place}} end';
    expect(renderCard(plain, [hinted, ''], 0, { tags: [], deck: '' }).tts[0].text).toBe(
      'outer inner text end',
    );
  });
});

describe('non-nested cloze is unchanged', () => {
  it('renders question, answer, hint, and inactive deletions as before', () => {
    const text = '{{c2::Canberra::city}} was founded in {{c1::1913}}.';
    expect(clozeNumbers(text)).toEqual([1, 2]);
    expect(renderCloze(text, 1, true)).toBe(
      'Canberra was founded in <span class="cloze" data-cloze="1913">[...]</span>.',
    );
    expect(renderCloze(text, 2, true)).toBe(
      '<span class="cloze" data-cloze="Canberra">[city]</span> was founded in 1913.',
    );
    expect(renderCloze(text, 1, false)).toBe(
      'Canberra was founded in <span class="cloze">1913</span>.',
    );
  });

  it('empty and hint-only deletions behave as before', () => {
    expect(renderCloze('{{c1::}}', 1, true)).toBe(
      '<span class="cloze" data-cloze="">[...]</span>',
    );
    expect(renderCloze('{{c1::x::}}', 1, true)).toBe(
      '<span class="cloze" data-cloze="x">[...]</span>',
    );
    expect(clozeNumbers('no deletions here')).toEqual([]);
    expect(renderCloze('no deletions here', 1, true)).toBe('no deletions here');
  });
});

describe('malformed cloze markup', () => {
  it('unclosed markup stays literal and generates no card', () => {
    expect(clozeNumbers('{{c1::never closed')).toEqual([]);
    expect(renderCloze('{{c1::never closed', 1, true)).toBe('{{c1::never closed');
    expect(clozeNumbers('{{c1::text::hint')).toEqual([]);
    expect(renderCloze('{{c1::text::hint', 1, true)).toBe('{{c1::text::hint');
  });

  it('a well-formed deletion inside unclosed markup still parses', () => {
    const text = '{{c1::outer {{c2::inner}} text';
    expect(clozeNumbers(text)).toEqual([2]);
    expect(renderCloze(text, 2, true)).toBe(
      '{{c1::outer <span class="cloze" data-cloze="inner">[...]</span> text',
    );
  });

  it('stray closers and hint markers are literal text', () => {
    expect(renderCloze('a }} b :: c', 1, true)).toBe('a }} b :: c');
    expect(renderCloze('{{c1::x}}}}', 1, true)).toBe(
      '<span class="cloze" data-cloze="x">[...]</span>}}',
    );
    expect(clozeNumbers('{{c::x}} {{cx::y}} {{ c1::z}}')).toEqual([]);
  });

  it('very deep nesting neither crashes nor hangs', () => {
    let text = 'core';
    for (let n = 500; n >= 1; n--) text = `{{c${n}::${text}}}`;
    expect(() => clozeNumbers(text)).not.toThrow();
    expect(() => renderCloze(text, 1, true)).not.toThrow();
    expect(renderCloze(text, 1, true)).toContain('[...]');
    const unclosed = '{{c1::'.repeat(5000);
    expect(clozeNumbers(unclosed)).toEqual([]);
    expect(renderCloze(unclosed, 1, true)).toBe(unclosed);
  });

  it('nesting past the depth cap is literal text, markers included', () => {
    let text = 'core';
    for (let n = 101; n >= 1; n--) text = `{{c${n}::${text}}}`;
    expect(clozeNumbers(text)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    // The 101st deletion is not parsed: its markup is the literal
    // contents of the 100th, and no stray closer is left over.
    expect(renderCloze(text, 100, true)).toBe(
      '<span class="cloze" data-cloze="{{c101::core}}">[...]</span>',
    );
    expect(renderCloze(text, 101, true)).toBe('{{c101::core}}');
    expect(renderCloze(text, 1, true)).toBe(
      '<span class="cloze" data-cloze="{{c101::core}}">[...]</span>',
    );
  });
});
