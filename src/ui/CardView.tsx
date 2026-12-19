import DOMPurify from 'dompurify';
import { useEffect, useRef } from 'preact/hooks';
import { sanitizeCss } from './cardCss';
import { col, isDark } from './state';

const BASE_CSS = `
:host { display: block; }
/* border-box: min-height:100% fills the host exactly. With content-box
   the 62px of vertical padding sat on top of the 100%, so the host
   always reported 62px of phantom scroll and a short card could be
   dragged 62px instead of grading. */
.card { min-height: 100%; padding: 22px 18px 40px; box-sizing: border-box; zoom: var(--card-scale, 1); overflow-wrap: anywhere; }
.card img { max-width: 100%; height: auto; }
.card hr#answer { border: 0; border-top: 1px solid #8884; margin: 18px 0; }
.card pre, .card code { white-space: pre-wrap; }
.card details.hint summary { color: #2563eb; cursor: pointer; }
.card .missing { color: #c00; font-size: .8em; }
.card table { border-collapse: collapse; margin: 0 auto; }
.card td, .card th { border: 1px solid #8886; padding: 4px 8px; }
/* Type-in-the-answer ({{type:Field}}): input on the question side,
   comparison on the answer side. Note-type CSS comes after this and
   can override, as in Anki (code#typeans, .typeGood/.typeBad/.typeMissed). */
.card input#typeans { display: block; width: 100%; max-width: 32em; box-sizing: border-box; margin: .6em auto; padding: .5em .7em; font: inherit; text-align: center; color: inherit; background: transparent; border: 1px solid #8889; border-radius: 10px; }
.card code#typeans { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.card .typeGood { background: rgba(46, 160, 67, .35); }
.card .typeBad { background: rgba(248, 81, 73, .45); }
.card .typeMissed { background: rgba(128, 128, 128, .4); }
`;

const OVERRIDES_LIGHT = `.card { background: transparent !important; }`;
const OVERRIDES_DARK = `.card { background: transparent !important; color: #ececf1 !important; }
.card a { color: #7fb0ff; }`;

const mediaUrls = new Map<string, string>();

async function mediaUrl(name: string): Promise<string | undefined> {
  const cached = mediaUrls.get(name);
  if (cached) return cached;
  if (!col.mediaNames.has(name)) return undefined;
  const blob = await col.getMedia(name);
  if (!blob) return undefined;
  const url = URL.createObjectURL(blob);
  mediaUrls.set(name, url);
  return url;
}

function soundTags(html: string, withControls: boolean): string {
  return html.replace(
    /\[sound:([^\]]+)\]/g,
    (_m, f: string) =>
      `<audio${withControls ? ' controls' : ''} preload="none" src="${f.replace(/"/g, '&quot;')}"></audio>`,
  );
}

export function sanitize(html: string, opts?: { audioControls?: boolean }): string {
  return DOMPurify.sanitize(soundTags(html, opts?.audioControls !== false), {
    ADD_TAGS: ['audio', 'source', 'details', 'summary', 'ruby', 'rb', 'rt'],
    ADD_ATTR: ['controls', 'preload', 'data-cloze', 'data-typeans', 'target'],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'style', 'link', 'meta'],
  });
}

/** Renders card HTML in a shadow root so note type CSS cannot leak into the app. */
export function CardView(props: {
  html: string;
  css: string;
  className?: string;
  autoplay?: boolean;
  /**
   * Whether [sound:] tags render a native audio control. True everywhere
   * except the study card, where the Listen button is the only control.
   */
  audioControls?: boolean;
  /**
   * Type-in-the-answer input for a `{{type:…}}` slot in the HTML. Only
   * the study screen passes this; previews render no box, as in Anki.
   * The input element is created here with DOM APIs, never from card
   * HTML: sanitize() forbids `input`, so imported cards cannot inject
   * their own fields.
   */
  typeAnswer?: {
    value: string;
    disabled?: boolean;
    onInput: (value: string) => void;
    onSubmit: () => void;
  };
}) {
  const host = useRef<HTMLDivElement>(null);
  // Latest type-answer props for the input's listeners, so typing (which
  // re-renders the study screen) never rebuilds the shadow DOM and the
  // input keeps focus and caret.
  const typeAnswerRef = useRef(props.typeAnswer);
  typeAnswerRef.current = props.typeAnswer;
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const root = el.shadowRoot ?? el.attachShadow({ mode: 'open' });
    const dark = isDark();
    // Build the shadow DOM with DOM APIs, never innerHTML, for the style
    // element: note-type CSS is untrusted (imported .apkg decks, the
    // user-editable CSS field), and interpolating it into an innerHTML
    // template let a `</style>` sequence break out into HTML that never
    // passed through sanitize() (stored XSS). A text node cannot close the
    // <style> element; sanitizeCss() is a second layer that neutralises
    // `</style` sequences in the CSS string itself. The card HTML path
    // below is unchanged: it still goes through sanitize().
    root.replaceChildren();
    const style = document.createElement('style');
    style.textContent = `${BASE_CSS}\n${sanitizeCss(props.css)}\n${dark ? OVERRIDES_DARK : OVERRIDES_LIGHT}`;
    root.appendChild(style);
    const card = document.createElement('div');
    card.className = `card ${dark ? 'nightMode night_mode' : ''} ${props.className ?? ''}`;
    card.innerHTML = sanitize(props.html, { audioControls: props.audioControls });
    root.appendChild(card);
    const slot = card.querySelector('.typeans-slot');
    if (slot && typeAnswerRef.current) {
      const input = document.createElement('input');
      input.id = 'typeans';
      input.type = 'text';
      input.className = 'typeans-input';
      input.value = typeAnswerRef.current.value;
      input.disabled = !!typeAnswerRef.current.disabled;
      input.setAttribute('aria-label', 'Type your answer');
      input.autocomplete = 'off';
      input.autocapitalize = 'off';
      input.spellcheck = false;
      input.enterKeyHint = 'done';
      input.addEventListener('input', () => typeAnswerRef.current?.onInput(input.value));
      input.addEventListener('keydown', (e) => {
        // Enter confirming an IME composition commits the candidate; it
        // must not reveal the answer.
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          typeAnswerRef.current?.onSubmit();
        }
      });
      slot.replaceWith(input);
      if (!input.disabled) input.focus({ preventScroll: true });
    }
    root.querySelectorAll('a[href]').forEach((a) => {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    });
    let cancelled = false;
    const media = root.querySelectorAll<HTMLImageElement | HTMLAudioElement | HTMLSourceElement>('img[src], audio[src], source[src]');
    let firstAudio: HTMLAudioElement | null = null;
    media.forEach((m) => {
      const src = m.getAttribute('src') ?? '';
      if (/^(https?:|data:|blob:)/i.test(src)) return;
      const name = decodeURIComponent(src);
      void mediaUrl(name).then((url) => {
        if (!cancelled && url) m.setAttribute('src', url);
      });
      if (m instanceof HTMLAudioElement && !firstAudio) firstAudio = m;
    });
    if (props.autoplay && firstAudio) {
      const a = firstAudio as HTMLAudioElement;
      // play() returns a promise in browsers but undefined in jsdom;
      // either way a failure to play must never throw here.
      setTimeout(() => {
        if (cancelled) return;
        const p = a.play();
        if (p && typeof p.catch === 'function') p.catch(() => undefined);
      }, 50);
    }
    return () => {
      cancelled = true;
    };
  }, [props.html, props.css, props.className, props.autoplay, props.audioControls]);
  // Keep the live input in step without rebuilding the shadow DOM:
  // clearing between cards, and disabling + blurring on reveal so the
  // 1-4 grading keys reach the study screen instead of the hidden box.
  const typeValue = props.typeAnswer?.value;
  const typeDisabled = props.typeAnswer?.disabled;
  const typeWasDisabled = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    const input = host.current?.shadowRoot?.querySelector<HTMLInputElement>('input#typeans');
    if (!input) return;
    if (typeValue !== undefined && input.value !== typeValue) input.value = typeValue;
    input.disabled = !!typeDisabled;
    if (typeDisabled) input.blur();
    // Re-enabled for the next card: when its HTML is identical to the
    // last card's, the shadow DOM is not rebuilt, so refocus here or
    // keyboard typing goes nowhere until a tap/click.
    else if (typeWasDisabled.current) input.focus({ preventScroll: true });
    typeWasDisabled.current = !!typeDisabled;
  }, [typeValue, typeDisabled]);
  return <div ref={host} class="card-host" />;
}

/**
 * Plays the first audio element on the given face of the card again.
 * `face` 0 is the front, 1 the back; the study card renders both faces,
 * so the caller picks the visible one.
 */
export function replayAudio(container: HTMLElement | null, face = 0) {
  const hosts = container?.querySelectorAll('.card-host');
  const host = hosts?.[face] as HTMLElement | undefined;
  const audio = host?.shadowRoot?.querySelector('audio');
  if (audio) {
    audio.currentTime = 0;
    const p = audio.play();
    if (p && typeof p.catch === 'function') p.catch(() => undefined);
  }
}
