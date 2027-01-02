/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import { col } from '../src/ui/state';
import { Study } from '../src/ui/Study';
import { MAX_PRACTICE_SECONDS, PracticeRecord, PracticeRecorder } from '../src/ui/PracticeRecord';

// #345 part 1: practice recording while studying. Nothing is saved;
// the clip lives in memory for one card. MediaRecorder, getUserMedia,
// and Audio are mocked: jsdom has none of them, and real microphone
// behavior (especially an installed iOS PWA) needs a device check.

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
  /** Real MediaRecorder.stop() is async; the fake can be too. */
  static asyncStop = false;
  static isTypeSupported(mime: string) {
    return FakeMediaRecorder.supported(mime);
  }
  mimeType: string;
  state = 'inactive';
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
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    const emit = () => {
      this.ondataavailable?.({ data: new Blob(['voice'], { type: this.mimeType }) });
      this.onstop?.();
    };
    if (FakeMediaRecorder.asyncStop) setTimeout(emit, 0);
    else emit();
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
let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
let root: HTMLElement;

function button(label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    (b.textContent ?? '').trim().startsWith(label),
  );
  expect(found, `button "${label}"`).toBeTruthy();
  return found!;
}

beforeEach(() => {
  FakeMediaRecorder.instances = [];
  FakeMediaRecorder.supported = () => true;
  FakeMediaRecorder.asyncStop = false;
  FakeAudio.instances = [];
  getUserMedia = vi.fn(async () => new FakeStream());
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia },
    configurable: true,
  });
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  vi.stubGlobal('Audio', FakeAudio);
  let n = 0;
  createObjectURL = vi.fn(() => `blob:practice-${++n}`);
  revokeObjectURL = vi.fn();
  URL.createObjectURL = createObjectURL as typeof URL.createObjectURL;
  URL.revokeObjectURL = revokeObjectURL as typeof URL.revokeObjectURL;
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('practice recorder', () => {
  it('records, plays back, and discards without saving anything', async () => {
    const recorder = new PracticeRecorder();
    await recorder.start();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(recorder.state.status).toBe('recording');

    recorder.stopRecording();
    expect(recorder.state.status).toBe('recorded');
    // The microphone is released as soon as recording stops.
    expect(FakeMediaRecorder.instances[0].stream.tracks[0].stopped).toBe(true);
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    recorder.play();
    expect(recorder.state.status).toBe('playing');
    expect(FakeAudio.instances[0].src).toBe('blob:practice-1');
    expect(FakeAudio.instances[0].play).toHaveBeenCalledTimes(1);

    recorder.discard();
    expect(recorder.state.status).toBe('idle');
    expect(FakeAudio.instances[0].pause).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:practice-1');
  });

  it('picks mp4 where webm is unsupported, as on iOS Safari', async () => {
    FakeMediaRecorder.supported = (mime) => mime === 'audio/mp4';
    const recorder = new PracticeRecorder();
    await recorder.start();
    expect(FakeMediaRecorder.instances[0].mimeType).toBe('audio/mp4');
    recorder.stopRecording();
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('audio/mp4');
  });

  it('explains a denied microphone permission in plain words', async () => {
    getUserMedia.mockRejectedValueOnce(
      Object.assign(new Error('denied'), { name: 'NotAllowedError' }),
    );
    const recorder = new PracticeRecorder();
    await recorder.start();
    expect(recorder.state.status).toBe('error');
    expect(recorder.state.message).toContain('Microphone access is blocked');
    expect(recorder.state.message).toContain('Nothing is saved');
    expect(FakeMediaRecorder.instances).toHaveLength(0);
  });

  it('drops a permission answer that arrives after discard', async () => {
    let resolveStream!: (s: FakeStream) => void;
    getUserMedia.mockImplementationOnce(
      () => new Promise<FakeStream>((r) => (resolveStream = r)),
    );
    const recorder = new PracticeRecorder();
    const starting = recorder.start();
    expect(recorder.state.status).toBe('requesting');
    recorder.discard();
    const stream = new FakeStream();
    resolveStream(stream);
    await starting;
    expect(stream.tracks[0].stopped).toBe(true);
    expect(recorder.state.status).toBe('idle');
    expect(FakeMediaRecorder.instances).toHaveLength(0);
  });

  it('discarding mid-recording keeps no clip and releases the mic', async () => {
    const recorder = new PracticeRecorder();
    await recorder.start();
    recorder.discard();
    expect(recorder.state.status).toBe('idle');
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(FakeMediaRecorder.instances[0].stream.tracks[0].stopped).toBe(true);
  });

  it('stops itself at the practice length cap', async () => {
    vi.useFakeTimers();
    const recorder = new PracticeRecorder();
    await recorder.start();
    expect(recorder.state.status).toBe('recording');
    vi.advanceTimersByTime(MAX_PRACTICE_SECONDS * 1000);
    expect(recorder.state.status).toBe('recorded');
    expect(FakeMediaRecorder.instances[0].stream.tracks[0].stopped).toBe(true);
  });

  it('a discarded recorder\'s late stop event cannot kill the next recording', async () => {
    FakeMediaRecorder.asyncStop = true;
    const recorder = new PracticeRecorder();
    await recorder.start();
    recorder.discard();
    // Tracks stop synchronously on discard, not when onstop fires.
    expect(FakeMediaRecorder.instances[0].stream.tracks[0].stopped).toBe(true);
    await recorder.start();
    expect(recorder.state.status).toBe('recording');
    await tick(); // the first recorder's stop event arrives now
    expect(recorder.state.status).toBe('recording');
    expect(FakeMediaRecorder.instances[1].stream.tracks[0].stopped).toBe(false);
    recorder.stopRecording();
    await tick();
    expect(recorder.state.status).toBe('recorded');
  });

  it('a double Stop finishes once, with the clip intact', async () => {
    FakeMediaRecorder.asyncStop = true;
    const recorder = new PracticeRecorder();
    await recorder.start();
    recorder.stopRecording();
    recorder.stopRecording();
    await tick();
    expect(recorder.state.status).toBe('recorded');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('a denied Record again keeps the previous clip', async () => {
    const recorder = new PracticeRecorder();
    await recorder.start();
    recorder.stopRecording();
    expect(recorder.state.status).toBe('recorded');
    getUserMedia.mockRejectedValueOnce(
      Object.assign(new Error('denied'), { name: 'NotAllowedError' }),
    );
    await recorder.start();
    expect(recorder.state.status).toBe('recorded');
    expect(recorder.state.message).toContain('Microphone access is blocked');
    expect(revokeObjectURL).not.toHaveBeenCalled();
    recorder.play();
    expect(FakeAudio.instances[0].src).toBe('blob:practice-1');
  });

  it('reports unsupported where MediaRecorder or getUserMedia is missing', () => {
    expect(PracticeRecorder.supported()).toBe(true);
    vi.stubGlobal('MediaRecorder', undefined);
    expect(PracticeRecorder.supported()).toBe(false);
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
    expect(PracticeRecorder.supported()).toBe(false);
  });
});

describe('practice record row', () => {
  it('shows Record, then Stop, then Play mine with Record again and Discard', async () => {
    const recorder = new PracticeRecorder();
    render(h(PracticeRecord, { recorder }), root);
    await tick();
    expect(root.textContent).toContain('Nothing is saved');

    button('Record').click();
    await tick();
    expect(root.textContent).toContain('Recording');

    button('Stop').click();
    await tick();
    button('Play mine').click();
    await tick();
    expect(root.textContent).toContain('Playing your recording');

    button('Stop').click();
    await tick();
    expect(root.textContent).toContain('Your recording');

    root.querySelector<HTMLButtonElement>('button[aria-label="Discard recording"]')!.click();
    await tick();
    expect(button('Record')).toBeTruthy();
    expect(revokeObjectURL).toHaveBeenCalled();
  });

  it('shows the permission explanation inline and lets the user retry', async () => {
    getUserMedia.mockRejectedValueOnce(
      Object.assign(new Error('denied'), { name: 'NotAllowedError' }),
    );
    render(h(PracticeRecord, { recorder: new PracticeRecorder() }), root);
    await tick();
    button('Record').click();
    await tick();
    expect(root.textContent).toContain('Microphone access is blocked');
    // Retry is right there once access is allowed.
    button('Record').click();
    await tick();
    expect(root.textContent).toContain('Recording');
  });

  it('silences card audio before Play mine, not just before Record', async () => {
    const onPlayStart = vi.fn();
    const recorder = new PracticeRecorder();
    render(h(PracticeRecord, { recorder, onPlayStart }), root);
    await tick();
    button('Record').click();
    await tick();
    button('Stop').click();
    await tick();
    expect(onPlayStart).not.toHaveBeenCalled();
    button('Play mine').click();
    await tick();
    expect(onPlayStart).toHaveBeenCalledTimes(1);
    expect(recorder.state.status).toBe('playing');
  });

  it('renders nothing in a browser that cannot record', async () => {
    vi.stubGlobal('MediaRecorder', undefined);
    render(h(PracticeRecord, { recorder: new PracticeRecorder() }), root);
    await tick();
    expect(root.querySelector('.practice-row')).toBeNull();
  });
});

describe('practice recording on the study screen', () => {
  beforeEach(async () => {
    await col.wipe();
    col.saveSettings({ tutorialSeen: true, autoplayAudio: false });
  });

  function seedDeck() {
    const deck = col.getOrCreateDeck('Practice deck');
    const nt = [...col.notetypes.values()][0];
    col.addNote(nt.id, ['hola', 'hello'], [], deck.id);
    col.addNote(nt.id, ['gracias', 'thanks'], [], deck.id);
    return deck;
  }

  it('keeps the clip across the flip and throws it away on grading', async () => {
    const deck = seedDeck();
    render(h(Study, { deckId: deck.id }), root);
    await tick();
    await tick();

    button('Record').click();
    await tick();
    button('Stop').click();
    await tick();
    button('Play mine').click();
    await tick();
    expect(FakeAudio.instances[0].play).toHaveBeenCalledTimes(1);

    // Flipping stops playback so answer audio never overlaps it, but
    // keeps the clip for Play mine on the answer side.
    button('Show answer').click();
    await tick();
    expect(FakeAudio.instances[0].pause).toHaveBeenCalled();
    button('Play mine').click();
    await tick();
    expect(button('Stop')).toBeTruthy();

    // Grading stops playback, discards the clip, and the next card
    // starts clean.
    button('Good').click();
    await tick();
    await tick();
    expect(FakeAudio.instances[0].pause).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:practice-1');
    expect(button('Record')).toBeTruthy();
    expect(root.textContent).not.toContain('Play mine');
  });

  it('flipping ends a recording and keeps the clip', async () => {
    const deck = seedDeck();
    render(h(Study, { deckId: deck.id }), root);
    await tick();
    await tick();
    button('Record').click();
    await tick();
    expect(root.textContent).toContain('Recording');
    button('Show answer').click();
    await tick();
    expect(FakeMediaRecorder.instances[0].stream.tracks[0].stopped).toBe(true);
    expect(button('Play mine')).toBeTruthy();
  });

  it('opening the More actions sheet discards a live recording', async () => {
    const deck = seedDeck();
    render(h(Study, { deckId: deck.id }), root);
    await tick();
    await tick();
    button('Record').click();
    await tick();
    root.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
    await tick();
    expect(FakeMediaRecorder.instances[0].stream.tracks[0].stopped).toBe(true);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('Listen during recording is refused instead of recording the card', async () => {
    const speak = vi.fn();
    class FakeUtterance {
      lang = '';
      rate = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public text: string) {}
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn(), getVoices: () => [] });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    const deck = col.getOrCreateDeck('Spanish practice');
    const nt = [...col.notetypes.values()][0];
    col.addNote(nt.id, ['hola', 'hello'], [], deck.id);
    render(h(Study, { deckId: deck.id }), root);
    await tick();
    await tick();
    button('Record').click();
    await tick();
    root.querySelector<HTMLButtonElement>('button[aria-label="Listen to pronunciation"]')!.click();
    await tick();
    expect(speak).not.toHaveBeenCalled();
    expect(root.textContent).toContain('Stop recording first');
    // Once recording stops, Listen works again.
    button('Stop').click();
    await tick();
    root.querySelector<HTMLButtonElement>('button[aria-label="Listen to pronunciation"]')!.click();
    await tick();
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it('releases the microphone when the study screen closes mid-recording', async () => {
    const deck = seedDeck();
    render(h(Study, { deckId: deck.id }), root);
    await tick();
    await tick();
    button('Record').click();
    await tick();
    expect(FakeMediaRecorder.instances[0].state).toBe('recording');

    render(null, root);
    await tick();
    expect(FakeMediaRecorder.instances[0].stream.tracks[0].stopped).toBe(true);
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});
