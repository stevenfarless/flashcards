/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { DEFAULT_DECK_ID } from '../src/core/collection';
import { NT_BASIC, NT_CLOZE } from '../src/core/notetypes';
import { previewText } from '../src/core/template';
import { col } from '../src/ui/state';
import { Browse, resetBrowseSessionSearch } from '../src/ui/Browse';
import { DeckDetail } from '../src/ui/DeckDetail';

// #268: Browse previews showed raw [sound:file.mp3] markup. Preview
// extraction is display-only (previewText); search keeps matching the
// stored field text, media filenames included, exactly as before.
// #269: adjacent template fragments ran together with no separator
// ("Show Españolcaballo"); block/structural boundaries now separate,
// inline formatting does not split words.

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

function input(el: Element, value: string) {
  const field = el as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(field, value);
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
}

describe('previewText (#268)', () => {
  it('turns sound references into an audio indicator, never the filename', () => {
    expect(previewText('caballo [sound:caballo.mp3]')).toBe('caballo (audio)');
    expect(previewText('[sound:only.mp3]')).toBe('(audio)');
    expect(previewText('uno [sound:uno.mp3] dos [sound:dos.mp3]')).toBe('uno (audio) dos (audio)');
    expect(previewText('caballo [sound:caballo.mp3].')).toBe('caballo (audio).');
    expect(previewText('caballo [SOUND:caballo.mp3]')).toBe('caballo (audio)');
    expect(previewText('caballo [sound:]')).toBe('caballo (audio)');
    expect(previewText('caballo[sound:caballo.mp3]')).toBe('caballo (audio)');
  });

  it('indicates other media instead of leaking or dropping it silently', () => {
    expect(previewText('<img src="horse.png">')).toBe('(image)');
    expect(previewText('el <img src="horse.png" alt="caballo">')).toBe('el (image: caballo)');
    expect(previewText("<img src='horse.png' alt=''>")).toBe('(image)');
    expect(previewText('<img src="horse.png" data-alt="not alt text">')).toBe('(image)');
    expect(previewText('<audio controls src="word.mp3"></audio>')).toBe('(audio)');
    expect(previewText('<video src="clip.mp4"><source src="clip.mp4"></video>')).toBe('(video)');
    // A rendered {{tts …}} slot and a raw [anki:tts] block are speech
    // with no visible text; the spoken text stays out of the preview.
    expect(previewText('<span class="tts-slot" data-tts="0"></span> hola')).toBe('(audio) hola');
    expect(previewText('[anki:tts lang=es_ES]hola[/anki:tts]')).toBe('(audio)');
  });

  it('drops cloze markers and hints, keeping the deletion contents', () => {
    expect(previewText('The capital is {{c1::Paris}}')).toBe('The capital is Paris');
    expect(previewText('{{c1::Paris::city}} is in {{c2::France}}')).toBe('Paris is in France');
    expect(previewText('{{c1::outer {{c2::inner}}}}')).toBe('outer inner');
    // An occlusion mask is not content; the image beside it still shows.
    expect(
      previewText('{{c1::image-occlusion:rect:left=.1:top=.1:width=.2:height=.2:oi=1}}<img src="heart.png">'),
    ).toBe('(image)');
  });

  it('decodes named and numeric entities in a single pass', () => {
    expect(previewText('caf&eacute; ni&ntilde;o')).toBe('café niño');
    expect(previewText('it&rsquo;s fine&hellip;')).toBe('it’s fine…');
    expect(previewText('se&#241;or &#x41;')).toBe('señor A');
    expect(previewText('fish &amp; chips')).toBe('fish & chips');
    // The card displays the literal text &eacute; here, so the
    // preview does too; decoding twice would invent a character.
    expect(previewText('&amp;eacute;')).toBe('&eacute;');
    expect(previewText('&lt;b&gt;bold&lt;/b&gt;')).toBe('<b>bold</b>');
    expect(previewText('&nosuchentity;')).toBe('&nosuchentity;');
  });

  it('strips formatting markup and collapses to one line', () => {
    expect(previewText('<div><b>hola</b><br>mundo</div>')).toBe('hola mundo');
    expect(previewText('<style>.x{color:red}</style>hola<script>1</script>')).toBe('hola');
    expect(previewText('<!-- note -->hola')).toBe('hola');
    expect(previewText('  hola\n\n  mundo  ')).toBe('hola mundo');
    expect(previewText('')).toBe('');
  });

  it('separates block and structural fragments instead of running them together (#269)', () => {
    // The reported case: a hint's summary label beside the hinted word.
    expect(
      previewText('<details class="hint"><summary>Show Español</summary>caballo</details>'),
    ).toBe('Show Español caballo');
    expect(previewText('<div>horse</div><div>caballo</div>')).toBe('horse caballo');
    expect(previewText('<p>uno</p><p>dos</p>')).toBe('uno dos');
    expect(previewText('<h2>Animals</h2>caballo')).toBe('Animals caballo');
    expect(previewText('<ul><li>uno</li><li>dos</li></ul>')).toBe('uno dos');
    expect(previewText('<table><tr><td>caballo</td><td>horse</td></tr></table>')).toBe('caballo horse');
    expect(previewText('front<hr id="answer">back')).toBe('front back');
    expect(previewText('<blockquote>hola</blockquote>mundo')).toBe('hola mundo');
    expect(previewText('<ruby><rb>漢</rb><rt>kan</rt></ruby>字')).toBe('漢 kan 字');
    expect(previewText('<DIV CLASS="front">hola</DIV><DIV>mundo</DIV>')).toBe('hola mundo');
  });

  it('keeps words split by inline formatting whole (#269)', () => {
    expect(previewText('<b>ho</b>la')).toBe('hola');
    expect(previewText('<span style="color:red">cab</span>allo')).toBe('caballo');
    expect(previewText('H<sub>2</sub>O')).toBe('H2O');
    expect(previewText('x<sup>2</sup>')).toBe('x2');
    expect(previewText('<a href="https://example.com">ho</a>la <em>mundo</em>.')).toBe('hola mundo.');
  });

  it('does not strand punctuation after a separator (#269)', () => {
    expect(previewText('<div>hola</div>.')).toBe('hola.');
    expect(previewText('<p>hola</p>, mundo')).toBe('hola, mundo');
    expect(previewText('(<div>hola</div>)')).toBe('(hola)');
    expect(previewText('el <img src="horse.png" alt="caballo">.')).toBe('el (image: caballo).');
  });
});

describe('Browse previews (#268)', () => {
  it('shows indicators in card rows, not raw markup, and an audio-only front is not "(empty)"', async () => {
    const deck = col.getOrCreateDeck('Spanish');
    col.addNote(NT_BASIC, ['caballo [sound:caballo.mp3]', 'horse [sound:horse.mp3] <img src="horse.png">'], [], deck.id);
    col.addNote(NT_BASIC, ['[sound:only.mp3]', 'only audio'], [], deck.id);
    col.addNote(NT_BASIC, ['gato <img src="cat.png" alt="cat picture">', 'cat'], [], deck.id);
    render(h(Browse, null), root);
    await tick();
    const rows = [...root.querySelectorAll('.card-row')];
    expect(rows).toHaveLength(3);
    const text = rows.map((r) => r.textContent).join('\n');
    expect(text).toContain('caballo (audio)');
    expect(text).toContain('horse (audio) (image)');
    expect(text).toContain('gato (image: cat picture)');
    expect(text).not.toContain('[sound:');
    expect(text).not.toContain('.mp3');
    expect(text).not.toContain('<img');
    expect(text).not.toContain('(empty)');
  });

  it('searching the media filename or content still finds the card', async () => {
    const deck = col.getOrCreateDeck('Spanish');
    col.addNote(NT_BASIC, ['caballo [sound:caballo.mp3]', 'horse'], [], deck.id);
    col.addNote(NT_BASIC, ['perro', 'dog'], [], deck.id);
    // Search behavior is unchanged: the stored field text, filename
    // included, is what search matches.
    expect(col.search('caballo.mp3')).toHaveLength(1);
    expect(col.search('sound')).toHaveLength(1);
    expect(col.search('caballo')).toHaveLength(1);
    expect(col.search('horse')).toHaveLength(1);

    render(h(Browse, null), root);
    await tick();
    input(root.querySelector('#browse-search')!, 'caballo.mp3');
    await tick();
    const rows = root.querySelectorAll('.card-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('caballo (audio)');
    expect(rows[0].textContent).not.toContain('caballo.mp3');
  });

  it('zero-card note rows preview cleanly too', async () => {
    const note = col.addNote(NT_CLOZE, ['The capital is {{c1::Paris}}', ''], [], DEFAULT_DECK_ID);
    col.updateNote({ ...col.notes.get(note.id)!, fields: ['Paris [sound:paris.mp3]', ''] });
    expect(col.cardsOfNote(note.id)).toEqual([]);
    render(h(Browse, null), root);
    await tick();
    expect(root.querySelectorAll('.card-row')).toHaveLength(1);
    expect(root.textContent).toContain('Paris (audio)');
    expect(root.textContent).not.toContain('[sound:');
  });

  it('hint template fragments are separated in card rows (#269)', async () => {
    const deck = col.getOrCreateDeck('Spanish');
    const nt = structuredClone(col.notetypes.get(NT_BASIC)!);
    nt.templates[0].qfmt = '{{Front}}{{hint:Back}}';
    col.notetypes.set(nt.id, nt);
    col.addNote(NT_BASIC, ['horse', 'caballo'], [], deck.id);
    render(h(Browse, null), root);
    await tick();
    const rows = root.querySelectorAll('.card-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('horse Show Back caballo');
    expect(rows[0].textContent).not.toContain('Backcaballo');
  });

  it('deck "Up next" rows use the same clean preview', async () => {
    const deck = col.getOrCreateDeck('Spanish');
    col.addNote(NT_BASIC, ['caballo [sound:caballo.mp3]', 'horse'], [], deck.id);
    render(h(DeckDetail, { deckId: deck.id }), root);
    await tick();
    const rows = root.querySelectorAll('.up-next-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('caballo (audio)');
    expect(rows[0].textContent).not.toContain('[sound:');
  });
});
