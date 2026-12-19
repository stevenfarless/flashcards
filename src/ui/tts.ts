import type { TtsSpec } from '../core/template';

/**
 * On-device speech synthesis for `{{tts …}}` template tags. Uses the
 * browser's built-in voices, so it works offline wherever the platform
 * ships local voices and needs no account, key, or network service.
 */

type Synth = Pick<SpeechSynthesis, 'speak' | 'cancel' | 'getVoices'> & {
  addEventListener?: SpeechSynthesis['addEventListener'];
  removeEventListener?: SpeechSynthesis['removeEventListener'];
};

function synth(): Synth | undefined {
  if (typeof window === 'undefined') return undefined;
  const s = (window as { speechSynthesis?: Synth }).speechSynthesis;
  const Utterance = (window as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
  return s && typeof s.speak === 'function' && typeof Utterance === 'function' ? s : undefined;
}

export function ttsAvailable(): boolean {
  return synth() !== undefined;
}

export function cancelSpeech(): void {
  try {
    synth()?.cancel();
  } catch {
    // No synthesis on this platform; nothing to stop.
  }
}

/** Voices the browser reports, for the `{{tts-voices:}}` listing. */
export function availableVoices(): SpeechSynthesisVoice[] {
  try {
    return synth()?.getVoices() ?? [];
  } catch {
    return [];
  }
}

/**
 * Calls `fn` once when the voice list arrives. Chrome populates
 * getVoices() asynchronously, so an early empty list is not final.
 */
export function onVoicesReady(fn: () => void): void {
  const s = synth();
  if (!s || typeof s.addEventListener !== 'function') return;
  const handler = () => {
    s.removeEventListener?.('voiceschanged', handler);
    fn();
  };
  s.addEventListener('voiceschanged', handler);
}

function normalizeVoiceName(name: string): string {
  return name.replace(/_/g, ' ').trim().toLowerCase();
}

/**
 * Picks the voice for a spec: the template's preferred voices first
 * (matched by name or voice URI, underscores read as spaces, as Anki
 * does), then an exact language match, then any voice for the same
 * primary language. Returns undefined to let the browser choose.
 */
export function pickVoice(spec: TtsSpec, voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  for (const wanted of spec.voices) {
    const target = normalizeVoiceName(wanted);
    const match = voices.find(
      (v) => normalizeVoiceName(v.name) === target || normalizeVoiceName(v.voiceURI) === target,
    );
    if (match) return match;
  }
  if (!spec.lang) return undefined;
  const lang = spec.lang.toLowerCase();
  const exact = voices.find((v) => v.lang.replace('_', '-').toLowerCase() === lang);
  if (exact) return exact;
  const primary = lang.split('-')[0];
  return voices.find((v) => v.lang.replace('_', '-').toLowerCase().split('-')[0] === primary);
}

/**
 * Speaks the given specs in order, cancelling anything already
 * speaking first. Returns false when synthesis is unavailable so the
 * caller can say so instead of failing silently.
 */
export function speakTts(specs: TtsSpec[], onDone?: () => void): boolean {
  const s = synth();
  const list = specs.filter((spec) => spec.text);
  if (!s || !list.length) return false;
  const Utterance = (window as unknown as { SpeechSynthesisUtterance: typeof SpeechSynthesisUtterance })
    .SpeechSynthesisUtterance;
  const voices = availableVoices();
  s.cancel();
  let remaining = list.length;
  const done = () => {
    remaining -= 1;
    if (remaining <= 0) onDone?.();
  };
  for (const spec of list) {
    const u = new Utterance(spec.text);
    if (spec.lang) u.lang = spec.lang;
    if (spec.speed !== undefined) u.rate = Math.min(10, Math.max(0.1, spec.speed));
    const voice = pickVoice(spec, voices);
    if (voice) u.voice = voice;
    u.onend = done;
    u.onerror = done;
    s.speak(u);
  }
  return true;
}
