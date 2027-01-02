/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import { col } from '../src/ui/state';
import { NoteEditor } from '../src/ui/Editor';
import { Study } from '../src/ui/Study';
import { audiosOnFace, playAudioSequence, stopAudioSequence, whenAudioSequenceDone } from '../src/ui/CardView';
import { PracticeRecorder, recordingExtension } from '../src/ui/PracticeRecord';
import { appendSoundTag, recordingFilename, soundTagsIn } from '../src/ui/EditorRecord';
import { NT_BASIC } from '../src/core/notetypes';
import { referencedMediaNames } from '../src/exporters/apkg';

// #345 part 2: saved recordings in the note editor. MediaRecorder,
// getUserMedia, and Audio are mocked as in practice-record.test.ts;
// real microphone behavior (especially an installed iOS PWA) needs a
// device check and is not claimed here.

const tick = () => new Promise<void>((r) => setTimeout(r, 50));

class FakeTrack {
  stopped = false;
  stop() {
    this.stopped = true;
  }
}

class FakeStream {
  tracks = [new FakeTrack()];
  getTracks() {
    return this.tracks;
  }
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static supported: (mime: string) => boolean = () => true;
  static isTypeSupported(mime: string) {
    return FakeMediaRecorder.supported(mime);
  }
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(
    public stream: FakeStream,
    opts?: { mimeType?: string },
  ) {
    this.mimeType = opts?.mimeType ?? 'audio/webm';
    FakeMediaRecorder.instances.push(this);
  }
  start() {}
  stop() {
    this.ondataavailable?.({ data: new Blob(['voice'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

class FakeAudio {
  static instances: FakeAudio[] = [];
  src = '';
  currentTime = 0;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(() => Promise.resolve());
  pause = vi.fn();
  removeAttribute = vi.fn();
  constructor() {
    FakeAudio.instances.push(this);
  }
}

let getUserMedia: ReturnType<typeof vi.fn>;
let root: HTMLElement;

function button(label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    (b.textContent ?? '').trim().startsWith(label),
  );
  expect(found, `button "${label}"`).toBeTruthy();
  return found!;
}

function micButton(): HTMLButtonElement {
  const found = root.querySelector<HTMLButtonElement>('button[aria-label^="Record audio"]');
  expect(found, 'editor microphone button').toBeTruthy();
  return found!;
}

async function recordAndStop() {
  micButton().click();
  await tick();
  button('Stop').click();
  await tick();
}

beforeEach(async () => {
  await col.wipe();
  col.saveSettings({ tutorialSeen: true, autoplayAudio: false });
  localStorage.setItem('add.notetype', String(NT_BASIC));
  FakeMediaRecorder.instances = [];
  FakeMediaRecorder.supported = () => true;
  FakeAudio.instances = [];
  getUserMedia = vi.fn(async () => new FakeStream());
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia },
    configurable: true,
  });
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  vi.stubGlobal('Audio', FakeAudio);
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:editor-${++n}`) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  vi.unstubAllGlobals();
});

describe('saved recording helpers', () => {
  it('appends a take after existing field audio, preserving playback order', () => {
    expect(appendSoundTag('', 'a.m4a')).toBe('[sound:a.m4a]');
    expect(appendSoundTag('hola', 'a.m4a')).toBe('hola [sound:a.m4a]');
    const field = appendSoundTag('hola [sound:original.mp3]', 'take.m4a');
    expect(soundTagsIn(field)).toEqual(['original.mp3', 'take.m4a']);
  });

  it('names recordings by format and avoids stored names', () => {
    expect(recordingExtension('audio/mp4')).toBe('m4a');
    expect(recordingExtension('audio/webm;codecs=opus')).toBe('webm');
    expect(recordingExtension('audio/ogg;codecs=opus')).toBe('ogg');
    // An unrecognized browser default keeps its own name, never a
    // guessed .webm label on a file that is not webm.
    expect(recordingExtension('audio/wav')).toBe('wav');
    expect(recordingExtension('audio/x-caf')).toBe('caf');
    expect(recordingExtension('audio/aac')).toBe('aac');
    const now = new Date(2027, 0, 1, 21, 30, 5);
    const name = recordingFilename('audio/mp4', new Set(), now);
    expect(name).toMatch(/^recording-20270101-213005-[a-z0-9]{6}\.m4a$/);
    // A taken name is never reused, even in the same second.
    const names = new Set([name]);
    for (let i = 0; i < 20; i++) {
      const next = recordingFilename('audio/mp4', names, now);
      expect(names.has(next)).toBe(false);
      names.add(next);
    }
  });

  it('prefers mp4/aac for a saved recording even where webm is offered', async () => {
    // Safari 18.4+ offers webm as well as mp4; a saved take must be
    // the format Anki plays everywhere, so mp4 wins for saved clips
    // while practice clips keep the webm-first order.
    const saved = new PracticeRecorder({ saved: true });
    await saved.start();
    expect(FakeMediaRecorder.instances[0].mimeType).toBe('audio/mp4');
    saved.stopRecording();
    expect(saved.clip?.type).toBe('audio/mp4');
    expect(saved.clip?.size).toBeGreaterThan(0);

    const practice = new PracticeRecorder();
    await practice.start();
    expect(FakeMediaRecorder.instances[1].mimeType).toBe('audio/webm;codecs=opus');
    practice.discard();
    expect(practice.clip).toBeNull();
  });

  it('falls back to webm where mp4 is not offered', async () => {
    FakeMediaRecorder.supported = (mime) => mime.startsWith('audio/webm');
    const saved = new PracticeRecorder({ saved: true });
    await saved.start();
    expect(FakeMediaRecorder.instances[0].mimeType).toBe('audio/webm;codecs=opus');
    saved.stopRecording();
    expect(recordingExtension(saved.clip!.type)).toBe('webm');
  });
});

describe('recording in the note editor', () => {
  it('records onto a new card and stores the media', async () => {
    render(h(NoteEditor, { onDone: () => {} }), root);
    await tick();
    // The local-only limit is stated before recording starts.
    expect(root.textContent).toContain('Recordings stay on this device and do not sync');
    expect(micButton().getAttribute('aria-label')).toContain('Front');

    const front = root.querySelector<HTMLDivElement>('[aria-label="Front"]')!;
    front.innerHTML = 'hola';
    front.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick();

    await recordAndStop();
    expect(root.textContent).toContain('Attach it to keep it on this card');
    button('Play').click();
    await tick();
    expect(FakeAudio.instances[0].play).toHaveBeenCalled();

    button('Attach to Front').click();
    await tick();
    const stored = [...col.mediaNames].filter((name) => name.startsWith('recording-'));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatch(/\.m4a$/);
    // fake-indexeddb clones a jsdom Blob to a plain object, so the
    // stored bytes cannot be asserted here; the export test below
    // covers the bytes through a memory-backed collection.
    expect(await col.getMedia(stored[0])).toBeTruthy();

    button('Add').click();
    await tick();
    const note = [...col.notes.values()].find((n) => n.fields[0].includes('hola'));
    expect(note).toBeTruthy();
    expect(soundTagsIn(note!.fields[0])).toEqual([stored[0]]);
  });

  it('a recording tag is referenced media, so deck export includes it', () => {
    // The bytes-level export runs in tests/apkg-export.test.ts (node
    // environment; sql.js cannot load under jsdom). Here: the tag the
    // editor writes is exactly what the exporter collects.
    const filename = recordingFilename('audio/mp4', new Set());
    const note = { fields: [`hola [sound:${filename}]`, 'hello'] } as never;
    expect(referencedMediaNames([note])).toContain(filename);
  });

  it('adds a take beside existing audio, defaulting to that field', async () => {
    const deck = col.getOrCreateDeck('Takes');
    const note = col.addNote(NT_BASIC, ['hola', 'hello [sound:original.mp3]'], [], deck.id);
    await col.putMedia('original.mp3', new Blob(['audio'], { type: 'audio/mpeg' }));

    render(h(NoteEditor, { noteId: note.id, onDone: () => {} }), root);
    await tick();
    // Existing audio is in Back, so the take targets Back with no
    // field tap needed, and the panel says it plays after it.
    expect(micButton().getAttribute('aria-label')).toContain('Back');
    await recordAndStop();
    expect(root.textContent).toContain('It will play after the recording already in Back');

    button('Attach to Back').click();
    await tick();
    button('Save').click();
    await tick();
    const saved = col.notes.get(note.id)!;
    const tags = soundTagsIn(saved.fields[1]);
    expect(tags[0]).toBe('original.mp3');
    expect(tags[1]).toMatch(/^recording-.*\.m4a$/);
    expect(col.mediaNames.has(tags[1])).toBe(true);
  });

  it('explains a denied microphone and stores nothing', async () => {
    getUserMedia.mockRejectedValueOnce(
      Object.assign(new Error('denied'), { name: 'NotAllowedError' }),
    );
    render(h(NoteEditor, { onDone: () => {} }), root);
    await tick();
    micButton().click();
    await tick();
    expect(root.textContent).toContain('Microphone access is blocked');
    expect(root.textContent).toContain('Allow microphone access for this site');
    expect([...col.mediaNames].filter((name) => name.startsWith('recording-'))).toHaveLength(0);
    // The panel can be dismissed back to the plain editor.
    root.querySelector<HTMLButtonElement>('button[aria-label="Discard recording"]')!.click();
    await tick();
    expect(micButton()).toBeTruthy();
  });

  it('refuses to save over an unattached take instead of dropping it', async () => {
    const deck = col.getOrCreateDeck('Guard');
    const note = col.addNote(NT_BASIC, ['hola', 'hello'], [], deck.id);
    let done = false;
    render(h(NoteEditor, { noteId: note.id, onDone: () => (done = true) }), root);
    await tick();
    await recordAndStop();
    button('Save').click();
    await tick();
    expect(done).toBe(false);
    expect(soundTagsIn(col.notes.get(note.id)!.fields[0])).toEqual([]);
    // Discarding the take unblocks saving.
    root.querySelector<HTMLButtonElement>('button[aria-label="Discard recording"]')!.click();
    await tick();
    button('Save').click();
    await tick();
    expect(done).toBe(true);
  });
});

describe('discarded attachments', () => {
  it('removes a recording attached then discarded with the session', async () => {
    const deck = col.getOrCreateDeck('Orphans');
    const note = col.addNote(NT_BASIC, ['hola', 'hello'], [], deck.id);
    let done = false;
    render(h(NoteEditor, { noteId: note.id, onDone: () => (done = true) }), root);
    await tick();
    await recordAndStop();
    button('Attach to Front').click();
    await tick();
    const stored = [...col.mediaNames].filter((name) => name.startsWith('recording-'));
    expect(stored).toHaveLength(1);
    button('Cancel').click();
    await tick();
    // Discard-changes confirmation.
    const discard = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => (b.textContent ?? '').trim() === 'Discard',
    );
    expect(discard).toBeTruthy();
    discard!.click();
    await tick();
    expect(done).toBe(true);
    expect(col.mediaNames.has(stored[0])).toBe(false);
    expect(soundTagsIn(col.notes.get(note.id)!.fields[0])).toEqual([]);
  });

  it('removes a recording attached then abandoned by deleting the note (#350)', async () => {
    const deck = col.getOrCreateDeck('Delete orphans');
    const note = col.addNote(NT_BASIC, ['hola', 'hello'], [], deck.id);
    let done = false;
    render(h(NoteEditor, { noteId: note.id, onDone: () => (done = true) }), root);
    await tick();
    await recordAndStop();
    button('Attach to Front').click();
    await tick();
    const stored = [...col.mediaNames].filter((name) => name.startsWith('recording-'));
    expect(stored).toHaveLength(1);
    button('Delete note').click();
    await tick();
    const confirmDelete = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => (b.textContent ?? '').trim() === 'Delete',
    );
    expect(confirmDelete).toBeTruthy();
    confirmDelete!.click();
    await tick();
    expect(done).toBe(true);
    expect(col.notes.has(note.id)).toBe(false);
    expect(col.mediaNames.has(stored[0])).toBe(false);
  });

  it('removes an unsaved attachment on unmount but keeps a saved one (#350)', async () => {
    const deck = col.getOrCreateDeck('Unmount orphans');
    const note = col.addNote(NT_BASIC, ['hola', 'hello'], [], deck.id);
    render(h(NoteEditor, { noteId: note.id, onDone: () => {} }), root);
    await tick();
    await recordAndStop();
    button('Attach to Front').click();
    await tick();
    const stored = [...col.mediaNames].filter((name) => name.startsWith('recording-'));
    expect(stored).toHaveLength(1);
    // Leaving without saving (browser navigation) drops the orphan.
    render(null, root);
    await tick();
    expect(col.mediaNames.has(stored[0])).toBe(false);
    expect(soundTagsIn(col.notes.get(note.id)!.fields[0])).toEqual([]);

    // The same exit after saving keeps the recording: the saved
    // note references it.
    render(h(NoteEditor, { noteId: note.id, onDone: () => {} }), root);
    await tick();
    await recordAndStop();
    button('Attach to Front').click();
    await tick();
    button('Save').click();
    await tick();
    const saved = soundTagsIn(col.notes.get(note.id)!.fields[0]);
    expect(saved).toHaveLength(1);
    render(null, root);
    await tick();
    expect(col.mediaNames.has(saved[0])).toBe(true);
  });
});

describe('sequential playback of several recordings', () => {
  function fakeAudioEl(): HTMLAudioElement {
    const el = document.createElement('audio');
    el.play = vi.fn(() => Promise.resolve()) as HTMLAudioElement['play'];
    root.appendChild(el);
    return el;
  }

  it('plays each recording when the previous one ends, in order', () => {
    const a = fakeAudioEl();
    const b = fakeAudioEl();
    playAudioSequence([a, b]);
    expect(a.play).toHaveBeenCalledTimes(1);
    expect(b.play).not.toHaveBeenCalled();
    a.dispatchEvent(new window.Event('ended'));
    expect(b.play).toHaveBeenCalledTimes(1);
  });

  it('skips a recording that fails to load', async () => {
    const a = fakeAudioEl();
    const b = fakeAudioEl();
    a.play = vi.fn(() => Promise.reject(new Error('missing'))) as HTMLAudioElement['play'];
    playAudioSequence([a, b]);
    await tick();
    expect(b.play).toHaveBeenCalledTimes(1);
  });

  it('a new sequence stops the old queue from advancing', () => {
    const a = fakeAudioEl();
    const b = fakeAudioEl();
    const c = fakeAudioEl();
    playAudioSequence([a, b]);
    playAudioSequence([c]);
    a.dispatchEvent(new window.Event('ended'));
    expect(b.play).not.toHaveBeenCalled();
    expect(c.play).toHaveBeenCalledTimes(1);
  });

  it('restarting pauses the clip already playing instead of overlapping it', () => {
    const a = fakeAudioEl();
    const b = fakeAudioEl();
    playAudioSequence([a, b]);
    a.dispatchEvent(new window.Event('ended'));
    expect(b.play).toHaveBeenCalledTimes(1);
    // b is now the playing clip; Listen tapped again restarts from a
    // and must silence b first.
    Object.defineProperty(b, 'paused', { value: false, configurable: true });
    b.pause = vi.fn() as HTMLAudioElement['pause'];
    playAudioSequence([a, b]);
    expect(b.pause).toHaveBeenCalled();
    expect(a.play).toHaveBeenCalledTimes(2);
  });

  it('queue-done listeners fire after the last clip, even a skipped one', async () => {
    const a = fakeAudioEl();
    const b = fakeAudioEl();
    b.play = vi.fn(() => Promise.reject(new Error('missing'))) as HTMLAudioElement['play'];
    const done = vi.fn();
    whenAudioSequenceDone(done);
    playAudioSequence([a, b]);
    expect(done).not.toHaveBeenCalled();
    a.dispatchEvent(new window.Event('ended'));
    await tick();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('stopping the queue keeps an externally paused clip from advancing it (#350)', async () => {
    const a = fakeAudioEl();
    const b = fakeAudioEl();
    let rejectPlay!: (e: Error) => void;
    a.play = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectPlay = reject;
        }),
    ) as HTMLAudioElement['play'];
    const done = vi.fn();
    whenAudioSequenceDone(done);
    playAudioSequence([a, b]);
    expect(a.play).toHaveBeenCalledTimes(1);
    // Silencing for a recording supersedes the queue, then pausing
    // the clip rejects its still-pending play() (AbortError). The
    // rejection must not start the next clip into the live mic.
    stopAudioSequence();
    expect(done).toHaveBeenCalledTimes(1);
    rejectPlay(Object.assign(new Error('interrupted'), { name: 'AbortError' }));
    await tick();
    expect(b.play).not.toHaveBeenCalled();
    // A late `ended` from the stopped clip does not advance either.
    a.dispatchEvent(new window.Event('ended'));
    expect(b.play).not.toHaveBeenCalled();
  });

  it('template-hidden audio is excluded from a face queue', () => {
    const host = document.createElement('div');
    root.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML =
      '<div class="card"><audio src="a.mp3"></audio>' +
      '<span style="display:none"><audio src="hidden.mp3"></audio></span>' +
      '<audio src="b.mp3"></audio></div>';
    expect(audiosOnFace(host).map((a) => a.getAttribute('src'))).toEqual(['a.mp3', 'b.mp3']);
  });

  it('Listen plays every recording on the side, original then added take', async () => {
    const deck = col.getOrCreateDeck('Listen order');
    col.addNote(
      NT_BASIC,
      ['hola [sound:original.mp3] [sound:take.m4a]', 'hello'],
      [],
      deck.id,
    );
    await col.putMedia('original.mp3', new Blob(['audio'], { type: 'audio/mpeg' }));
    await col.putMedia('take.m4a', new Blob(['audio'], { type: 'audio/mp4' }));
    const played: string[] = [];
    const proto = window.HTMLMediaElement.prototype;
    const originalPlay = proto.play;
    proto.play = function (this: HTMLAudioElement) {
      played.push(this.getAttribute('src') ?? '');
      return Promise.resolve();
    } as typeof proto.play;
    try {
      render(h(Study, { deckId: deck.id }), root);
      await tick();
      await tick();
      const listen = root.querySelector<HTMLButtonElement>('.listen-btn');
      expect(listen).toBeTruthy();
      listen!.click();
      await tick();
      expect(played).toHaveLength(1);
      const host = root.querySelector('.card-host') as HTMLElement;
      const audios = [...host.shadowRoot!.querySelectorAll('audio')];
      expect(audios).toHaveLength(2);
      audios[0].dispatchEvent(new window.Event('ended'));
      await tick();
      expect(played).toHaveLength(2);
      expect(played[0]).not.toBe(played[1]);
    } finally {
      proto.play = originalPlay;
    }
  });
});
