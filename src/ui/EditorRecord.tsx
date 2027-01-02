import { useLayoutEffect, useState } from 'preact/hooks';
import { Icon } from './components';
import { PracticeRecorder, formatSeconds, recordingExtension } from './PracticeRecord';

/**
 * Saved voice recordings in the note editor (issue #345, part 2):
 * record in the editor, preview the take, then attach it to a field
 * as card audio. The clip is stored with the existing media model —
 * a blob in local media storage plus a `[sound:filename]` tag at the
 * end of the field — so it plays on review and exports in .apkg /
 * .colpkg with no new format. Media stays on this device and does
 * not sync, and the editor says so where the recording is made.
 *
 * A field can hold several audio tags (an original plus an added
 * take). Playback order is the order the tags appear in the field:
 * Listen, autoplay, and replay play every recording on the visible
 * side in that order, one after another.
 */

/** `[sound:...]` tags in a field, in playback order. */
export function soundTagsIn(fieldHtml: string): string[] {
  return [...fieldHtml.matchAll(/\[sound:([^\]]+)\]/g)].map((m) => m[1]);
}

/** Appends a recording after whatever the field already holds, so an
 *  added take plays after the audio that was already there. */
export function appendSoundTag(fieldHtml: string, filename: string): string {
  const tag = `[sound:${filename}]`;
  if (!fieldHtml.trim()) return tag;
  return `${fieldHtml}${fieldHtml.endsWith(' ') || fieldHtml.endsWith('<br>') ? '' : ' '}${tag}`;
}

/**
 * A media filename for a new recording that collides with nothing
 * already stored. The timestamp keeps recordings sortable in a media
 * folder after export; the random suffix covers two takes inside
 * the same second.
 */
export function recordingFilename(mimeType: string, taken: ReadonlySet<string>, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const ext = recordingExtension(mimeType);
  for (;;) {
    const suffix = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
    const name = `recording-${stamp}-${suffix}.${ext}`;
    if (!taken.has(name)) return name;
  }
}

/**
 * The recording panel under the editor toolbar. It appears only once
 * recording starts (the toolbar mic button is the way in, one tap),
 * so the editor gains no permanent second row. One clear action at a
 * time: Stop while recording, then Play, Attach, Record again, and
 * Discard once a take exists. Nothing is stored until Attach.
 */
export function EditorRecord({
  recorder,
  fieldName,
  existingAudio,
  onAttach,
}: {
  recorder: PracticeRecorder;
  /** Field the take will be attached to. */
  fieldName: string;
  /** Recordings already in that field; the new take plays after them. */
  existingAudio: number;
  onAttach: (clip: Blob) => void;
}) {
  const [, bump] = useState(0);
  useLayoutEffect(() => recorder.subscribe(() => bump((x) => x + 1)), [recorder]);
  const { status, seconds, message } = recorder.state;
  if (status === 'idle') return null;

  const start = () => void recorder.start();
  const after = existingAudio > 0 ? ` It will play after the ${existingAudio === 1 ? 'recording' : `${existingAudio} recordings`} already in ${fieldName}.` : '';

  return (
    <div class="practice-row editor-record">
      {status === 'requesting' ? (
        <>
          <button type="button" class="practice-btn" aria-disabled="true" onClick={start}>
            <Icon name="mic" size={19} />
            Record
          </button>
          <span class="practice-note" role="status">
            Waiting for microphone permission…
          </span>
          <button
            type="button"
            class="practice-btn quiet icon-only"
            aria-label="Discard recording"
            title="Discard recording"
            onClick={() => recorder.discard()}
          >
            <Icon name="trash" size={19} />
          </button>
        </>
      ) : status === 'recording' ? (
        <>
          <button type="button" class="practice-btn recording" onClick={() => recorder.stopRecording()}>
            <span class="practice-dot" aria-hidden="true" />
            Stop
          </button>
          <span class="practice-note">
            Recording {formatSeconds(seconds)} for {fieldName}. Recordings stay on this device and do not sync.
          </span>
        </>
      ) : status === 'error' ? (
        <>
          <button type="button" class="practice-btn" onClick={start}>
            <Icon name="mic" size={19} />
            Record
          </button>
          <span class="practice-note" role="alert">
            {message}
          </span>
          <button
            type="button"
            class="practice-btn quiet icon-only"
            aria-label="Discard recording"
            title="Discard recording"
            onClick={() => recorder.discard()}
          >
            <Icon name="trash" size={19} />
          </button>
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
              Play
            </button>
          )}
          <button
            type="button"
            class="practice-btn"
            onClick={() => {
              const clip = recorder.clip;
              if (clip) onAttach(clip);
            }}
          >
            Attach to {fieldName}
          </button>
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
            {message ??
              `Your recording, ${formatSeconds(seconds)}. Attach it to keep it on this card.${after} Recordings stay on this device and do not sync.`}
          </span>
        </>
      )}
    </div>
  );
}
