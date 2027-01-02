import { useLayoutEffect, useState } from 'preact/hooks';
import { Icon } from './components';

/**
 * Voice recording (issue #345). Part 1 is practice recording while
 * studying: record yourself, play it back, compare with the card
 * audio or speech, nothing saved. Part 2 reuses the same recorder in
 * the note editor (EditorRecord.tsx), where the finished clip is
 * attached to a field as card audio instead of discarded.
 *
 * Platform notes: mime types differ by browser (webm/opus on Chrome
 * and Firefox, mp4/aac on iOS Safari; Safari 18.4+ also offers
 * webm), so the type is picked from what the browser says it
 * supports instead of assumed. Practice playback happens in the
 * browser that recorded, so any supported type works there. A saved
 * recording has to play in Anki and on other devices, so the editor
 * prefers mp4/aac, which Anki on every platform can play, and only
 * falls back to webm/opus where mp4 is not offered. Browsers without
 * getUserMedia or MediaRecorder simply do not show the control.
 */

/** A practice clip is a word or a sentence, not a lecture. */
export const MAX_PRACTICE_SECONDS = 60;

/** A saved clip can be a line of dialogue, so it gets more room. */
export const MAX_SAVED_SECONDS = 300;

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
/** Saved recordings prefer mp4/aac: Anki plays it on every platform,
 *  while webm/opus does not play in AnkiMobile. See the header note. */
const SAVED_MIME_CANDIDATES = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];

/** File extension for a recorded mime type, for the media filename. */
export function recordingExtension(mimeType: string): string {
  const subtype = mimeType.split(';')[0].split('/')[1]?.trim().toLowerCase() ?? '';
  if (subtype.includes('mp4') || subtype === 'x-m4a') return 'm4a';
  if (subtype === 'mpeg') return 'mp3';
  if (subtype === 'x-caf') return 'caf';
  // webm, ogg, wav, aac, flac, and anything else keeps its own name;
  // a saved recording must never be labeled as a format it is not.
  return subtype.replace(/^x-/, '').replace(/[^a-z0-9]/g, '') || 'webm';
}

export type PracticeStatus = 'idle' | 'requesting' | 'recording' | 'recorded' | 'playing' | 'error';

export interface PracticeState {
  status: PracticeStatus;
  /** Whole seconds recorded so far (recording) or in the clip. */
  seconds: number;
  /** Plain explanation shown inline when something goes wrong. */
  message: string | null;
}

const IDLE: PracticeState = { status: 'idle', seconds: 0, message: null };

function errorMessage(err: unknown, saved: boolean): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return (
      'Microphone access is blocked. Allow microphone access for this site in your browser settings, then tap Record again.' +
      (saved ? '' : ' Nothing is saved.')
    );
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No microphone was found on this device.';
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return 'The microphone could not be started. Another app may be using it.';
  }
  return 'Recording could not start in this browser.';
}

/**
 * Owns the microphone stream, the recorder, and the playback element
 * for one study screen. Kept outside the component so Study can stop
 * or discard it when the user grades, undoes, opens the editor, or
 * leaves, without reaching into the component tree.
 */
export class PracticeRecorder {
  state: PracticeState = IDLE;
  /** The finished clip, for the editor to attach. Null until recorded. */
  clip: Blob | null = null;
  private readonly saved: boolean;
  private readonly maxSeconds: number;

  constructor(opts?: { saved?: boolean }) {
    this.saved = opts?.saved ?? false;
    this.maxSeconds = this.saved ? MAX_SAVED_SECONDS : MAX_PRACTICE_SECONDS;
  }
  private listeners = new Set<() => void>();
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private clipUrl: string | null = null;
  private audio: HTMLAudioElement | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAt = 0;
  /** Bumped by discard() so a late getUserMedia answer is dropped. */
  private generation = 0;
  /** True while a stop is a discard, so onstop keeps nothing. */
  private discarding = false;
  /** True between stop() and onstop, so a double Stop is a no-op. */
  private stopping = false;

  /** Recording, waiting on permission, or playing the clip back. */
  get busy(): boolean {
    const st = this.state.status;
    return st === 'requesting' || st === 'recording' || st === 'playing';
  }

  static supported(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function' &&
      typeof MediaRecorder !== 'undefined' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    );
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(state: PracticeState) {
    this.state = state;
    for (const fn of this.listeners) fn();
  }

  async start(): Promise<void> {
    if (this.state.status === 'requesting' || this.state.status === 'recording') return;
    this.stopPlayback();
    // The old clip is only thrown away once the new recording is
    // actually running, so a denied Record again keeps it.
    const prevSeconds = this.state.seconds;
    const fail = (message: string) =>
      this.set({ status: this.clipUrl ? 'recorded' : 'error', seconds: prevSeconds, message });
    const gen = ++this.generation;
    this.set({ status: 'requesting', seconds: 0, message: null });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (gen !== this.generation) return;
      fail(errorMessage(err, this.saved));
      return;
    }
    if (gen !== this.generation) {
      // The user graded or left while the permission prompt was up.
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.stream = stream;
    // Without isTypeSupported there is no way to know, so pass no
    // mime type and let the browser use its own default.
    const candidates = this.saved ? SAVED_MIME_CANDIDATES : MIME_CANDIDATES;
    const mimeType =
      typeof MediaRecorder.isTypeSupported === 'function'
        ? candidates.find((m) => MediaRecorder.isTypeSupported(m))
        : undefined;
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    } catch {
      this.releaseStream();
      fail('Recording could not start in this browser.');
      return;
    }
    this.recorder = recorder;
    this.stopping = false;
    this.chunks = [];
    this.discarding = false;
    // Handlers check identity: a discarded recorder's stop event can
    // arrive after a new recording has started on the next card, and
    // it must not finish or kill that new recording.
    recorder.ondataavailable = (e) => {
      if (this.recorder !== recorder) return;
      if (e.data && e.data.size > 0) this.chunks.push(e.data);
    };
    recorder.onstop = () => {
      if (this.recorder !== recorder) return;
      this.finishRecording();
    };
    recorder.onerror = () => {
      if (this.recorder !== recorder) return;
      this.stopping = false;
      this.releaseStream();
      this.recorder = null;
      this.clearTimer();
      if (!this.discarding) {
        this.set({ status: 'error', seconds: 0, message: 'Recording stopped unexpectedly. Try again.' });
      }
    };
    try {
      recorder.start();
    } catch {
      this.releaseStream();
      this.recorder = null;
      fail('Recording could not start in this browser.');
      return;
    }
    this.clearClip();
    this.startedAt = Date.now();
    this.set({ status: 'recording', seconds: 0, message: null });
    this.timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - this.startedAt) / 1000);
      if (seconds >= this.maxSeconds) {
        this.stopRecording();
        return;
      }
      if (seconds !== this.state.seconds) this.set({ ...this.state, seconds });
    }, 250);
  }

  stopRecording(): void {
    if (this.state.status !== 'recording' || !this.recorder || this.stopping) return;
    this.stopping = true;
    this.clearTimer();
    try {
      this.recorder.stop();
    } catch {
      this.finishRecording();
    }
  }

  private finishRecording() {
    this.stopping = false;
    this.clearTimer();
    const seconds = Math.min(
      this.maxSeconds,
      Math.max(this.state.seconds, Math.round((Date.now() - this.startedAt) / 1000)),
    );
    const type = this.recorder?.mimeType || this.chunks[0]?.type || 'audio/webm';
    this.recorder = null;
    this.releaseStream();
    if (this.discarding || this.chunks.length === 0) {
      this.chunks = [];
      if (!this.discarding) {
        this.set({ status: 'error', seconds: 0, message: 'Nothing was recorded. Try again, a little closer to the microphone.' });
      }
      return;
    }
    const blob = new Blob(this.chunks, { type });
    this.chunks = [];
    this.clip = blob;
    this.clipUrl = URL.createObjectURL(blob);
    this.set({ status: 'recorded', seconds, message: null });
  }

  play(): void {
    if (!this.clipUrl || this.state.status === 'playing') return;
    if (!this.audio) {
      this.audio = new Audio();
      this.audio.onended = () => {
        if (this.state.status === 'playing') this.set({ ...this.state, status: 'recorded' });
      };
      this.audio.onerror = () => {
        if (this.state.status === 'playing') {
          this.set({ ...this.state, status: 'recorded', message: 'That recording could not be played back.' });
        }
      };
    }
    this.audio.src = this.clipUrl;
    this.audio.currentTime = 0;
    this.set({ ...this.state, status: 'playing', message: null });
    const p = this.audio.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        if (this.state.status === 'playing') {
          this.set({ ...this.state, status: 'recorded', message: 'That recording could not be played back.' });
        }
      });
    }
  }

  /** Stops playback but keeps the clip, so Listen can play next. */
  stopPlayback(): void {
    if (this.audio && this.state.status === 'playing') {
      this.audio.pause();
      this.audio.currentTime = 0;
    }
    if (this.state.status === 'playing') this.set({ ...this.state, status: 'recorded' });
  }

  /**
   * Throws the clip away and releases the microphone. Called when
   * grading, leaving the card, or closing the study screen.
   */
  discard(): void {
    this.generation += 1;
    this.clearTimer();
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute('src');
    }
    this.clearClip();
    const recorder = this.recorder;
    // Null first: the old recorder's late stop event then fails the
    // identity check in its handlers instead of touching whatever
    // recording comes next.
    this.recorder = null;
    this.stopping = false;
    if (recorder && this.state.status === 'recording') {
      this.discarding = true;
      try {
        recorder.stop();
      } catch {
        // Already inactive; the tracks below still release the mic.
      }
    }
    // Release the microphone now, not whenever onstop happens to fire.
    this.releaseStream();
    this.chunks = [];
    if (this.state.status !== 'idle') this.set(IDLE);
  }

  private clearClip() {
    if (this.clipUrl) URL.revokeObjectURL(this.clipUrl);
    this.clipUrl = null;
    this.clip = null;
  }

  private releaseStream() {
    if (this.stream) for (const track of this.stream.getTracks()) track.stop();
    this.stream = null;
  }

  private clearTimer() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
}

export function formatSeconds(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * The practice row above the grade buttons. One clear action at a
 * time: Record, then Stop with a running time, then Play mine with
 * Record again and Discard beside it. Renders nothing where the
 * browser cannot record, so the study screen is unchanged there.
 */
export function PracticeRecord({
  recorder,
  onRecordStart,
  onPlayStart,
}: {
  recorder: PracticeRecorder;
  /** Lets Study silence card audio and speech before recording. */
  onRecordStart?: () => void;
  /** Lets Study silence card audio and speech before playback. */
  onPlayStart?: () => void;
}) {
  const [, bump] = useState(0);
  // Layout effect, not passive: the subscription must be live before
  // the first tap can land, or a state change would go unrendered.
  useLayoutEffect(() => recorder.subscribe(() => bump((x) => x + 1)), [recorder]);
  if (!PracticeRecorder.supported()) return null;
  const { status, seconds, message } = recorder.state;

  const start = () => {
    onRecordStart?.();
    void recorder.start();
  };

  return (
    <div class="practice-row">
      {status === 'idle' || status === 'error' ? (
        <>
          <button type="button" class="practice-btn" onClick={start}>
            <Icon name="mic" size={19} />
            Record
          </button>
          <span class="practice-note" role={message ? 'alert' : undefined}>
            {message ?? 'Say it out loud, then compare. Nothing is saved.'}
          </span>
        </>
      ) : status === 'requesting' ? (
        <>
          {/* aria-disabled, not disabled: disabling the focused button
              would drop keyboard focus while permission is pending.
              start() itself ignores taps in this state. */}
          <button type="button" class="practice-btn" aria-disabled="true" onClick={start}>
            <Icon name="mic" size={19} />
            Record
          </button>
          <span class="practice-note" role="status">
            Waiting for microphone permission…
          </span>
        </>
      ) : status === 'recording' ? (
        <>
          <button type="button" class="practice-btn recording" onClick={() => recorder.stopRecording()}>
            <span class="practice-dot" aria-hidden="true" />
            Stop
          </button>
          {/* No live region here: the note changes every second and
              would chatter at a screen reader. */}
          <span class="practice-note">Recording {formatSeconds(seconds)} — nothing is saved.</span>
        </>
      ) : (
        <>
          {status === 'playing' ? (
            <button type="button" class="practice-btn" onClick={() => recorder.stopPlayback()}>
              <span class="practice-stop" aria-hidden="true" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              class="practice-btn"
              onClick={() => {
                onPlayStart?.();
                recorder.play();
              }}
            >
              <Icon name="play" size={19} />
              Play mine
            </button>
          )}
          <button type="button" class="practice-btn quiet" onClick={start}>
            <Icon name="mic" size={19} />
            Record again
          </button>
          <button
            type="button"
            class="practice-btn quiet icon-only"
            aria-label="Discard recording"
            title="Discard recording"
            onClick={() => recorder.discard()}
          >
            <Icon name="trash" size={19} />
          </button>
          <span class="practice-note" role="status">
            {message ?? (status === 'playing' ? 'Playing your recording…' : `Your recording, ${formatSeconds(seconds)}. Nothing is saved.`)}
          </span>
        </>
      )}
    </div>
  );
}
