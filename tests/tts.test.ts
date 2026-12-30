/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import { cardOrdinals, renderCard } from '../src/core/template';
import { blankNotetype } from '../src/core/notetypes';
import type { Notetype } from '../src/core/types';
import { col } from '../src/ui/state';
import { Study } from '../src/ui/Study';
import { CardView, sanitize } from '../src/ui/CardView';
import { pickVoice, speakTts } from '../src/ui/tts';

// #44: text-to-speech. Syntax fixtures are Anki's documented forms
// (manual, "Field Replacements"): {{tts en_US:Front}},
// {{tts ja_JP voices=Apple_Otoya,Microsoft_Haruka:Field}},
// {{tts fr_FR speed=0.8:Field}}, {{tts en_US:cloze-only:Text}},
// {{tts-voices:}}, and [anki:tts lang=en_US]…[/anki:tts].

const tick = () => new Promise<void>((r) => setTimeout(r, 50));

function notetype(qfmt: string, afmt: string, kind: Notetype['kind'] = 'standard'): Notetype {
  const nt = blankNotetype(4343, 'Spoken', 0);
  return {
    ...nt,
    kind,
    fields: kind === 'cloze' ? ['Text', 'Back Extra'] : ['Front', 'Back'],
    templates: [{ name: 'Card 1', qfmt, afmt }],
  };
}

describe('tts template rendering (Anki syntax)', () => {
  it('renders a slot and collects the field text with its locale', () => {
    const r = renderCard(notetype('{{Front}}<br>{{tts en_US:Front}}', '{{Back}}'), ['hello', 'hola'], 0, {
      tags: [],
      deck: 'Default',
    });
    expect(r.question).toContain('<span class="tts-slot" data-tts="0"></span>');
    expect(r.tts).toEqual([{ text: 'hello', lang: 'en-US', voices: [], speed: undefined }]);
    expect(r.questionTts).toEqual([0]);
    expect(r.answerTts).toEqual([]);
    // The spoken text travels in the spec, not duplicated into the HTML.
    expect(r.question.match(/hello/g)).toHaveLength(1);
  });

  it('parses voices= and speed= in either order', () => {
    const a = renderCard(
      notetype('{{tts ja_JP voices=Apple_Otoya,Microsoft_Haruka:Front}}', '{{Back}}'),
      ['こんにちは', ''],
      0,
      { tags: [], deck: '' },
    );
    expect(a.tts[0]).toEqual({
      text: 'こんにちは',
      lang: 'ja-JP',
      voices: ['apple_otoya', 'microsoft_haruka'],
      speed: undefined,
    });
    const b = renderCard(notetype('{{tts fr_FR speed=0.8:Front}}', '{{Back}}'), ['bonjour', ''], 0, {
      tags: [],
      deck: '',
    });
    expect(b.tts[0]).toEqual({ text: 'bonjour', lang: 'fr-FR', voices: [], speed: 0.8 });
  });

  it('strips HTML, media tags, and entities from the spoken text', () => {
    const r = renderCard(notetype('{{tts es_ES:Front}}', '{{Back}}'), [
      '<b>Buenos</b> días<br>[sound:word.mp3] &nbsp;se&#241;or',
      '',
    ], 0, { tags: [], deck: '' });
    expect(r.tts[0].text).toBe('Buenos días señor');
    expect(r.tts[0].lang).toBe('es-ES');
  });

  it('renders nothing for an empty field, and accepts a bare tts filter', () => {
    const empty = renderCard(notetype('{{tts en_US:Front}}', '{{Back}}'), ['', 'hola'], 0, {
      tags: [],
      deck: '',
    });
    expect(empty.question).toBe('');
    expect(empty.tts).toEqual([]);
    const bare = renderCard(notetype('{{tts:Front}}', '{{Back}}'), ['hello', ''], 0, { tags: [], deck: '' });
    expect(bare.tts[0]).toEqual({ text: 'hello', lang: '', voices: [], speed: undefined });
  });

  it('cloze-only speaks only this card\u2019s deletions', () => {
    const nt = notetype('{{cloze:Text}}<br>{{tts en_US:cloze-only:Text}}', '{{cloze:Text}}', 'cloze');
    const r = renderCard(nt, ['The {{c1::capital}} of {{c2::France}} is Paris', ''], 0, {
      tags: [],
      deck: '',
    });
    expect(r.tts).toEqual([{ text: 'capital', lang: 'en-US', voices: [], speed: undefined }]);
  });

  it('speaks the block form, static text and fields together', () => {
    const r = renderCard(
      notetype('[anki:tts lang=en_US speed=0.9]Say {{Front}} and {{Back}}[/anki:tts]', '{{Back}}'),
      ['hello', 'hola'],
      0,
      { tags: [], deck: '' },
    );
    expect(r.tts).toEqual([{ text: 'Say hello and hola', lang: 'en-US', voices: [], speed: 0.9 }]);
    expect(r.question).toContain('data-tts="0"');
    expect(r.question).not.toContain('anki:tts');
  });

  it('keeps answer-side tags separate from FrontSide carry-over', () => {
    const r = renderCard(
      notetype('{{Front}}{{tts en_US:Front}}', '{{FrontSide}}<hr id=answer>{{Back}}{{tts es_ES:Back}}'),
      ['hello', 'hola'],
      0,
      { tags: [], deck: '' },
    );
    expect(r.questionTts).toEqual([0]);
    expect(r.answerTts).toEqual([1]);
    expect(r.answer).toContain('data-tts="0"');
    expect(r.answer).toContain('data-tts="1"');
  });

  it('speaks the reading for furigana/kana chains, the base for kanji', () => {
    const field = '漢字[かんじ]';
    for (const [filter, expected] of [
      ['furigana', 'かんじ'],
      ['kana', 'かんじ'],
      ['kanji', '漢字'],
    ] as const) {
      const r = renderCard(notetype(`{{tts ja_JP:${filter}:Front}}`, '{{Back}}'), [field, ''], 0, {
        tags: [],
        deck: '',
      });
      expect(r.tts[0].text).toBe(expected);
    }
  });

  it('renders the tts-voices slot and survives sanitizing', () => {
    const r = renderCard(notetype('{{tts-voices:}}', '{{Back}}'), ['hello', ''], 0, { tags: [], deck: '' });
    expect(r.question).toContain('data-tts-voices="1"');
    expect(sanitize(r.question)).toContain('data-tts-voices');
    const spoken = renderCard(notetype('{{tts en_US:Front}}', '{{Back}}'), ['hello', ''], 0, {
      tags: [],
      deck: '',
    });
    expect(sanitize(spoken.question)).toContain('data-tts="0"');
  });

  it('a template whose only content is {{tts …:Field}} still generates a card', () => {
    const nt = notetype('{{tts en_US:Front}}', '{{Back}}');
    expect(cardOrdinals(nt, ['hello', 'hola'])).toEqual([0]);
    expect(cardOrdinals(nt, ['', 'hola'])).toEqual([]);
    expect(cardOrdinals(notetype('static', '{{tts en_US:Front}}'), ['hello', 'hola'])).toEqual([]);
  });
});

describe('voice picking and speaking', () => {
  const voice = (name: string, lang: string, voiceURI = name) =>
    ({ name, lang, voiceURI }) as SpeechSynthesisVoice;

  it('prefers named voices, then exact language, then primary language', () => {
    const voices = [voice('Microsoft Haruka', 'ja-JP'), voice('Apple Otoya', 'ja-JP'), voice('Samantha', 'en-US')];
    expect(
      pickVoice({ text: 'x', lang: 'ja-JP', voices: ['apple_otoya', 'microsoft_haruka'] }, voices)?.name,
    ).toBe('Apple Otoya');
    expect(pickVoice({ text: 'x', lang: 'en-GB', voices: [] }, voices)?.name).toBe('Samantha');
    expect(pickVoice({ text: 'x', lang: 'de-DE', voices: [] }, voices)).toBeUndefined();
  });

  it('speaks with lang, clamped rate, and the picked voice; reports unavailability', () => {
    const speak = vi.fn();
    const cancel = vi.fn();
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: SpeechSynthesisVoice | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('speechSynthesis', {
      speak,
      cancel,
      getVoices: () => [voice('Samantha', 'en-US')],
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    expect(speakTts([{ text: 'hello', lang: 'en-US', voices: [], speed: 0.8 }])).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    const u = speak.mock.calls[0][0] as FakeUtterance;
    expect(u.text).toBe('hello');
    expect(u.lang).toBe('en-US');
    expect(u.rate).toBe(0.8);
    expect(u.voice?.name).toBe('Samantha');

    vi.stubGlobal('speechSynthesis', undefined);
    expect(speakTts([{ text: 'hello', lang: 'en-US', voices: [] }])).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe('study screen text-to-speech', () => {
  let root: HTMLElement;

  beforeEach(async () => {
    await col.wipe();
    col.saveSettings({ tutorialSeen: true, autoplayAudio: false });
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    render(null, root);
    root.remove();
    vi.unstubAllGlobals();
  });

  function stubSpeech() {
    const speak = vi.fn();
    const cancel = vi.fn();
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: SpeechSynthesisVoice | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [] });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    return { speak, cancel, FakeUtterance };
  }

  function seedSpokenDeck() {
    const nt = col.createNotetype('Spoken vocab');
    col.saveNotetype({
      ...nt,
      templates: [
        {
          name: 'Card 1',
          qfmt: '{{Front}}<br>{{tts es_ES:Front}}',
          afmt: '{{FrontSide}}<hr id=answer>{{Back}}',
        },
      ],
    });
    const deck = col.getOrCreateDeck('Spoken deck');
    col.addNote(nt.id, ['Buenos días', 'Good morning'], [], deck.id);
    return deck;
  }

  it('shows a speaker button on the card and speaks the field on tap', async () => {
    const { speak, FakeUtterance } = stubSpeech();
    const deck = seedSpokenDeck();
    render(h(Study, { deckId: deck.id }), root);
    await tick();
    await tick();

    const host = root.querySelector('.card-front .card-host') as HTMLElement;
    const button = host.shadowRoot?.querySelector<HTMLButtonElement>('button.tts-btn');
    expect(button, 'tts button').not.toBeNull();
    expect(button!.getAttribute('aria-label')).toContain('es-ES');
    // The template button replaces the big Listen button for this card.
    expect(root.querySelector('.listen-btn')).toBeNull();

    button!.click();
    await tick();
    expect(speak).toHaveBeenCalledTimes(1);
    const u = speak.mock.calls[0][0] as InstanceType<typeof FakeUtterance>;
    expect(u.text).toBe('Buenos días');
    expect(u.lang).toBe('es-ES');
    // Tapping the button must not flip the card.
    expect(root.querySelector('.show-answer')).not.toBeNull();
  });

  it('removes the button when the browser has no speech synthesis', async () => {
    vi.stubGlobal('speechSynthesis', undefined);
    const deck = seedSpokenDeck();
    render(h(Study, { deckId: deck.id }), root);
    await tick();
    await tick();
    const host = root.querySelector('.card-front .card-host') as HTMLElement;
    expect(host.shadowRoot?.querySelector('button.tts-btn')).toBeNull();
    expect(host.shadowRoot?.textContent).toContain('Buenos días');
  });

  it('autoplays after recorded audio ends, not over it, and replay includes TTS', async () => {
    const { speak, FakeUtterance } = stubSpeech();
    col.saveSettings({ autoplayAudio: true });
    const nt = col.createNotetype('Audio plus TTS');
    col.saveNotetype({
      ...nt,
      templates: [
        {
          name: 'Card 1',
          qfmt: '{{Front}} [sound:word.mp3]<br>{{tts es_ES:Back}}',
          afmt: '{{FrontSide}}<hr id=answer>{{Back}}',
        },
      ],
    });
    const deck = col.getOrCreateDeck('Audio TTS deck');
    col.addNote(nt.id, ['hola', 'Buenos días'], [], deck.id);
    // The recording is on this device, as after an import; without it
    // the card shows the missing-media placeholder (#327).
    URL.createObjectURL = () => 'blob:mock-audio';
    await col.putMedia('word.mp3', new Blob(['audio'], { type: 'audio/mpeg' }));
    render(h(Study, { deckId: deck.id }), root);
    await tick();
    await tick();

    const host = root.querySelector('.card-front .card-host') as HTMLElement;
    const audio = host.shadowRoot?.querySelector('audio') as HTMLAudioElement;
    expect(audio, 'recorded audio element').not.toBeNull();
    // Pretend the recording is playing when the autoplay delay elapses.
    Object.defineProperty(audio, 'paused', { value: false, configurable: true });
    Object.defineProperty(audio, 'ended', { value: false, configurable: true });
    await new Promise<void>((r) => setTimeout(r, 600));
    expect(speak).not.toHaveBeenCalled();

    audio.dispatchEvent(new window.Event('ended'));
    await tick();
    expect(speak).toHaveBeenCalledTimes(1);
    expect((speak.mock.calls[0][0] as InstanceType<typeof FakeUtterance>).text).toBe('Buenos días');

    // Replay (R) replays the recording and then the TTS, not just audio.
    Object.defineProperty(audio, 'paused', { value: true, configurable: true });
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    await tick();
    expect(speak).toHaveBeenCalledTimes(2);
    expect((speak.mock.calls[1][0] as InstanceType<typeof FakeUtterance>).text).toBe('Buenos días');

    // Revealing while TTS is queued behind the recording drops it: the
    // question text must not speak over the answer side.
    Object.defineProperty(audio, 'paused', { value: false, configurable: true });
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    await tick();
    (root.querySelector('.show-answer') as HTMLButtonElement).click();
    await tick();
    audio.dispatchEvent(new window.Event('ended'));
    await tick();
    expect(speak).toHaveBeenCalledTimes(2);

    // Leaving the study screen drops queued TTS the same way.
    const backHost = root.querySelector('.back-face .card-host') as HTMLElement;
    const backAudio = backHost.shadowRoot?.querySelector('audio') as HTMLAudioElement;
    Object.defineProperty(backAudio, 'paused', { value: false, configurable: true });
    Object.defineProperty(backAudio, 'ended', { value: false, configurable: true });
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    await tick();
    render(null, root);
    backAudio.dispatchEvent(new window.Event('ended'));
    await tick();
    expect(speak).toHaveBeenCalledTimes(2);
  });

  it('lists voices for {{tts-voices:}} in a preview', async () => {
    stubSpeech();
    vi.stubGlobal('speechSynthesis', {
      speak: vi.fn(),
      cancel: vi.fn(),
      getVoices: () => [{ name: 'Samantha', lang: 'en-US', voiceURI: 'Samantha' }],
    });
    const r = renderCard(notetype('{{tts-voices:}}', '{{Back}}'), ['hello', ''], 0, { tags: [], deck: '' });
    render(h(CardView, { html: r.question, tts: r.tts, css: '' }), root);
    await tick();
    const host = root.querySelector('.card-host') as HTMLElement;
    expect(host.shadowRoot?.textContent).toContain('Samantha (en_US)');
  });
});
