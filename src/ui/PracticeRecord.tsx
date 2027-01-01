import { useLayoutEffect, useState } from 'preact/hooks';
import { Icon } from './components';

/**
 * Practice recording while studying (issue #345, part 1): record
 * yourself, play it back, compare with the card audio or speech.
 * Nothing is saved. The clip lives in memory as a blob URL for the
 * current card only; grading, leaving the card, or closing the study
 * screen discards it and releases the microphone. Saved recordings in
 * the editor are part 2 of #345 and are not built here.
 *
 * Platform notes: Chrome records webm/opus, iOS Safari records
 * mp4/aac, so the mime type is picked from what the browser says it
 * supports instead of assumed. Playback uses the same browser that
 * recorded, so no transcoding is needed. Browsers without
 * getUserMedia or MediaRecorder simply do not show the control.
 */

/** A practice clip is a word or a sentence, not a lecture. */
export const MAX_PRACTICE_SECONDS = 60;

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

export type PracticeStatus = 'idle' | 'requesting' | 'recording' | 'recorded' | 'playing' | 'error';

export interface PracticeState {
  status: PracticeStatus;
  /** Whole seconds recorded so far (recording) or in the clip. */
  seconds: number;
  /** Plain explanation shown inline when something goes wrong. */
  message: string | null;
}

const IDLE: PracticeState = { status: 'idle', seconds: 0, message: null };

function errorMessage(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone access is blocked. Allow microphone access for this site in your browser settings, then tap Record again. Nothing is saved.';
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
    this.clearClip();
    const gen = ++this.generation;
    this.set({ status: 'requesting', seconds: 0, message: null });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (gen !== this.generation) return;
      this.set({ status: 'error', seconds: 0, message: errorMessage(err) });
      return;
    }
    if (gen !== this.generation) {
      // The user graded or left while the permission prompt was up.
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.stream = stream;
    const mimeType = MIME_CANDIDATES.find(
      (m) => typeof MediaRecorder.isTypeSupported !== 'function' || MediaRecorder.isTypeSupported(m),
    );
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    } catch {
      this.releaseStream();
      this.set({ status: 'error', seconds: 0, message: 'Recording could not start in this browser.' });
      return;
    }
    this.recorder = recorder;
    this.chunks = [];
    this.discarding = false;
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) this.chunks.push(e.data);
    };
    recorder.onstop = () => this.finishRecording();
    recorder.onerror = () => {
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
      this.set({ status: 'error', seconds: 0, message: 'Recording could not start in this browser.' });
      return;
    }
    this.startedAt = Date.now();
    this.set({ status: 'recording', seconds: 0, message: null });
    this.timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - this.startedAt) / 1000);
      if (seconds >= MAX_PRACTICE_SECONDS) {
        this.stopRecording();
        return;
      }
      if (seconds !== this.state.seconds) this.set({ ...this.state, seconds });
    }, 250);
  }

  stopRecording(): void {
    if (this.state.status !== 'recording' || !this.recorder) return;
    this.clearTimer();
    try {
      this.recorder.stop();
    } catch {
      this.finishRecording();
    }
  }

  private finishRecording() {
    this.clearTimer();
    const seconds = Math.min(
      MAX_PRACTICE_SECONDS,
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
    if (this.recorder && this.state.status === 'recording') {
      this.discarding = true;
      try {
        this.recorder.stop();
      } catch {
        this.recorder = null;
        this.releaseStream();
      }
    } else {
      this.recorder = null;
      this.releaseStream();
    }
    this.chunks = [];
    if (this.state.status !== 'idle') this.set(IDLE);
  }

  private clearClip() {
    if (this.clipUrl) URL.revokeObjectURL(this.clipUrl);
    this.clipUrl = null;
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

function formatSeconds(seconds: number): string {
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
}: {
  recorder: PracticeRecorder;
  /** Lets Study silence card audio and speech before recording. */
  onRecordStart?: () => void;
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
          <span class="practice-note">{message ?? 'Say it out loud, then compare. Nothing is saved.'}</span>
        </>
      ) : status === 'requesting' ? (
        <>
          <button type="button" class="practice-btn" disabled>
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
          <span class="practice-note" role="status">
            Recording {formatSeconds(seconds)} — nothing is saved.
          </span>
        </>
      ) : (
        <>
          {status === 'playing' ? (
            <button type="button" class="practice-btn" onClick={() => recorder.stopPlayback()}>
              <span class="practice-stop" aria-hidden="true" />
              Stop
            </button>
          ) : (
            <button type="button" class="practice-btn" onClick={() => recorder.play()}>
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
