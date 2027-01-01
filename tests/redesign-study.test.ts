/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import { dismissToast, toast, useToast } from '../src/ui/state';
import { Study } from '../src/ui/Study';
import { col } from '../src/ui/state';
import { NT_BASIC } from '../src/core/notetypes';

// Redesign PR 3 (Study screen): spec sections 5, 10 (Study), 11 and the
// audit mapping in 12 for #110 and #111. Source-level pins plus live
// render tests against the session collection.
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const css = read('src/styles.css');
const study = read('src/ui/Study.tsx');
const cardView = read('src/ui/CardView.tsx');
const app = read('src/ui/App.tsx');

// Preact schedules effects on requestAnimationFrame; a plain microtask tick
// is not enough for them to flush in jsdom.
const tick = () => new Promise<void>((r) => setTimeout(r, 50));
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const T0 = new Date(2026, 9, 29, 12, 0, 0).getTime();

let root: HTMLElement;
let now = T0;
let toasts: string[] = [];
let toastActions: (string | undefined)[] = [];
let spyRoot: HTMLElement;

function ToastSpy() {
  const [state] = useToast();
  if (state) { toasts.push(state.msg); toastActions.push(state.action?.label); }
  return null;
}

beforeEach(async () => {
  await col.wipe();
  now = T0;
  col.clock = () => now;
  col.saveSettings({ tutorialSeen: true });
  location.hash = '#/';
  toasts = [];
  toastActions = [];
  root = document.createElement('div');
  document.body.appendChild(root);
  // ToastSpy needs a live mount; attach it to the body instead.
  spyRoot = document.createElement('div');
  spyRoot.id = 'toast-spy';
  document.body.appendChild(spyRoot);
  render(h(ToastSpy, {}), spyRoot);
});

afterEach(() => {
  dismissToast();
  render(null, root);
  root.remove();
  // Unmount, not just remove: ToastSpy's useToast effect subscribes to
  // the toast bus, and a leaked mount keeps receiving toasts (and
  // scheduling effect flushes) after the test ends (issue #201).
  render(null, spyRoot);
  spyRoot.remove();
  document.body.querySelectorAll('.backdrop').forEach((el) => el.remove());
  document.body.querySelectorAll('.tour-bubble, .tour-spotlight, .tour-blocker').forEach((el) => el.remove());
  stubCardHeight = null;
  vi.unstubAllGlobals();
});

function seedDeck(name: string, fronts: string[]) {
  const deck = col.getOrCreateDeck(name);
  for (const f of fronts) col.addNote(NT_BASIC, [f, `back of ${f}`], [], deck.id);
  return deck;
}

function mount(deckId: number) {
  render(h(Study, { deckId }), root);
}

function pressKey(key: string) {
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

function pointer(el: Element, type: string, x: number, y: number) {
  el.dispatchEvent(new window.MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true }));
}

// jsdom has no layout, so getBoundingClientRect() reports 0 for every
// element, and CardView rebuilds its shadow .card whenever its props
// change (the reveal flips the back face's autoplay), so an own-property
// stub on one .card element is discarded on the next render. Stub the
// prototype instead: while set, every shadow .card reports the stubbed
// height; otherwise the original runs untouched. Reset in afterEach.
let stubCardHeight: number | null = null;
const origGetRect = Element.prototype.getBoundingClientRect;
Element.prototype.getBoundingClientRect = function (this: Element) {
  if (stubCardHeight !== null && this instanceof HTMLElement && this.classList.contains('card')) {
    const h = stubCardHeight;
    return { height: h, width: 0, x: 0, y: 0, top: 0, left: 0, bottom: h, right: 0, toJSON: () => ({}) } as DOMRect;
  }
  return origGetRect.call(this);
};

function gradeButtons() {
  return [...root.querySelectorAll('.grade-btn')] as HTMLButtonElement[];
}

function grade(name: string) {
  const btn = gradeButtons().find((b) => b.textContent?.includes(name));
  expect(btn, `grade button ${name}`).toBeDefined();
  btn!.click();
}

async function reveal() {
  const show = root.querySelector('.show-answer') as HTMLButtonElement;
  expect(show, 'Show answer button').not.toBeNull();
  show.click();
  await tick();
  await tick();
}

describe('Study screen structure', () => {
  it('has the top row, progress bar, deck name, centred card stage and bottom', () => {
    expect(study).toContain('class="study-top"');
    expect(study).toContain('class="study-top-row"');
    expect(study).toContain('class="study-done"');
    expect(study).toContain('<Icon name="back" />');
    expect(css).toContain('.study-top { display: flex; flex-direction: column; flex: none; }');
    expect(css).toContain('justify-content: space-between; gap: 12px;');
    expect(css).toContain('justify-content: center; flex-wrap: wrap; gap: 8px;');
    expect(css).toContain('width: 38px; height: 38px; flex: none; border-radius: 50%;');
    expect(css).toContain('color: var(--label); background: var(--field);');
    expect(study).toContain('class="study-progress"');
    expect(study).toContain('class="study-deck-name"');
    expect(study).toContain('class="card-stage"');
    expect(study).toContain('class="study-bottom"');
    expect(study).toContain('show-answer');
    expect(study).toContain('grade-row');
    expect(study).toContain('class="key-hints"');
    expect(study).toContain('Done for now');
    expect(study).toContain('Back to decks');
  });

  it('labels every count with a coloured dot (#112, study pills)', () => {
    expect(study).toContain('count-pill new');
    expect(study).toContain('count-pill learning');
    expect(study).toContain('count-pill review');
    expect(study).toContain('{counts.new} new');
    expect(study).toContain('{counts.learn} learning');
    expect(study).toContain('{counts.review} review');
    expect(css).toContain('.count-pill.new { color: var(--blue); background: var(--blue-tint); }');
    expect(css).toContain('.count-pill.learning { color: var(--orange); background: var(--orange-tint); }');
    expect(css).toContain('.count-pill.review { color: var(--green); background: var(--green-tint); }');
  });

  it('keeps count pills roomy and the deck name readable in both themes (#274)', () => {
    // Pills: 13px text and 12px side padding, so "19 new" cannot read as
    // "19new"; tabular numerals keep the row from jittering as counts fall.
    expect(css).toContain('font-size: 13px; font-weight: 700; font-variant-numeric: tabular-nums;');
    expect(css).toContain('border-radius: 999px; padding: 6px 12px;');
    expect(css).toContain('.count-pill i { width: 8px; height: 8px;');
    // Deck name: --ink2, not the low-contrast --label3.
    const deckName = css.match(/\.study-deck-name \{[^}]*\}/)?.[0] ?? '';
    expect(deckName).toContain('color: var(--ink2);');
    expect(deckName).not.toContain('--label3');
    // Contrast of that token against --bg must clear WCAG AA 4.5:1 for
    // 13px bold text in light and dark, computed from the tokens so a
    // future palette change cannot silently regress it.
    const token = (block: string, name: string) =>
      block.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1].trim() ?? '';
    const parse = (value: string): [number, number, number, number] => {
      const hex = value.match(/^#([0-9a-f]{6})$/i);
      if (hex) {
        const n = parseInt(hex[1], 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
      }
      const rgba = value.match(/^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/);
      if (!rgba) throw new Error(`unparsed colour token: ${value}`);
      return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
    };
    const luminance = ([r, g, b]: number[]) => {
      const f = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrast = (fg: string, bg: string) => {
      const [r, g, b, a] = parse(fg);
      const base = parse(bg);
      const blended = [r, g, b].map((c, i) => c * a + base[i] * (1 - a));
      const [hi, lo] = [luminance(blended), luminance(base)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const light = css.match(/:root \{([\s\S]*?)\n\}/)?.[1] ?? '';
    const dark = css.match(/:root\[data-theme='dark'\] \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(contrast(token(light, 'ink2'), token(light, 'bg'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token(dark, 'ink2'), token(dark, 'bg'))).toBeGreaterThanOrEqual(4.5);
  });

  it('styles the card, flip, grades and finished state to the mockup', () => {
    expect(css).toContain('.study-card {');
    expect(css).toContain('max-width: 560px; height: min(560px, 100%); min-height: 330px;');
    expect(css).toContain('border-radius: 32px;');
    expect(css).toContain('.card-inner {');
    expect(css).toContain('transition: transform .62s cubic-bezier(.32,.72,0,1);');
    expect(css).toContain('.study-card.flipped .card-inner { transform: rotateY(180deg); }');
    expect(css).toContain('.grade-btn {');
    expect(css).toContain('min-height: 68px; border-radius: 19px;');
    expect(css).toContain('.grade-row { display: grid; grid-template-columns: repeat(4, 1fr);');
    expect(css).toContain('.grade-btn.again { color: var(--red); background: var(--red-tint); }');
    expect(css).toContain('.grade-btn.hard { color: var(--orange); background: var(--orange-tint); }');
    expect(css).toContain('.grade-btn.good { color: var(--green); background: var(--green-tint); }');
    expect(css).toContain('.grade-btn.easy { color: var(--teal); background: var(--teal-tint); }');
    expect(css).toContain('.study-progress { height: 5px;');
    expect(css).toContain('.finished .done-ring {');
    expect(css).toContain('width: 92px; height: 92px;');
    expect(css).toContain('.finished h3 { font-size: 30px;');
    expect(css).toContain('.study-card { max-width: 640px; height: min(600px, 100%);');
    expect(css).toContain('.key-hints { display: flex;');
  });

  it('keeps the highlight rule: focus rings only on real controls', () => {
    expect(css).toContain('.study :focus:not(:focus-visible) { outline: none; }');
    expect(css).toContain('.study, .study * { -webkit-tap-highlight-color: transparent; }');
    expect(css).toContain('.study-card:focus-visible');
    // No tabindex on the non-interactive chrome: only the card itself.
    const tabIndexes = [...study.matchAll(/tabIndex=\{0\}/g)].length;
    expect(tabIndexes).toBe(1);
  });

  it('the vertical-swipe guard measures the shadow .card content, not the host scrollHeight', () => {
    // The face is overflow:hidden with a flex-constrained child, so its
    // scrollHeight always equals its clientHeight and a guard measured on
    // it would be dead; the real scroller is the .card-host inside it.
    // The host's own scrollHeight is not trusted either: the shadow .card
    // carries min-height:100% plus 62px of vertical padding, so with
    // content-box sizing the host always reported 62px of phantom scroll
    // and a guard on the host alone was true for every card. The guard
    // measures the shadow .card's height minus its own vertical padding
    // against the host's height, and falls back to the host metrics only
    // when there is no shadow card to measure.
    expect(study).toContain("face?.querySelector('.card-host')");
    expect(study).toContain("host.shadowRoot?.querySelector('.card')");
    expect(study).toContain('getBoundingClientRect().height');
    expect(study).toContain('host.scrollHeight > host.clientHeight');
    expect(study).toContain('function hostIsScrollable');
    expect(study).toContain('hostIsScrollable(host)');
    expect(study).not.toContain('face.scrollHeight');
    // The phantom scroll is also removed at the source: the shadow .card
    // is border-box, so min-height:100% fills the host exactly instead of
    // overflowing by its padding. Without this a touch drag on a short
    // card is captured as a scroll and the grade never fires, whatever
    // the guard measures.
    expect(cardView).toContain('box-sizing: border-box');
    // The host is the touch target, so its touch-action decides whether
    // a touch drag reaches pointerup or is claimed as a scroll: a
    // scrollable host gets pan-y, a short one gets none, kept right by
    // a ResizeObserver when the content grows after render.
    expect(study).toContain('host.style.touchAction');
    expect(study).toContain("hostIsScrollable(host) ? 'pan-y' : 'none'");
    expect(study).toContain('ResizeObserver');
  });

  it('swipe tags reflect the configured swipe actions, only after the reveal', () => {
    // Before the reveal a swipe only reveals, and a non-grade action has
    // no tag, so the tags are rendered only when the swipe would grade.
    expect(study).toContain('RATING_VALUE[col.settings.swipe.left]');
    expect(study).toContain('RATING_VALUE[col.settings.swipe.right]');
    expect(study).toContain('showAnswer && leftSwipeRating !== undefined');
    expect(study).toContain('showAnswer && rightSwipeRating !== undefined');
    expect(study).not.toContain('class="swipe-tag again"');
    expect(study).not.toContain('class="swipe-tag good"');
    expect(css).toContain('.swipe-tag.left { left: 22px;');
    expect(css).toContain('.swipe-tag.right { right: 22px;');
    expect(css).toContain('.swipe-tag.hard { color: var(--orange); background: var(--orange-tint); }');
    expect(css).toContain('.swipe-tag.easy { color: var(--teal); background: var(--teal-tint); }');
  });

  it('grades from real scheduler intervals, never hard-coded ones', () => {
    expect(study).toContain('formatInterval(previews[r].secs)');
    expect(study).not.toContain('<10 min');
    expect(study).not.toContain('10 min</small>');
    expect(study).not.toContain('4 days');
  });
});

describe('Study screen behaviour', () => {
  it('shows labelled count pills and a progress bar', async () => {
    const deck = seedDeck('Counts', ['q1', 'q2']);
    mount(deck.id);
    await tick();
    await tick();
    const pills = root.querySelector('.study-counts')?.textContent ?? '';
    expect(pills).toContain('2 new');
    expect(pills).toContain('0 learning');
    expect(pills).toContain('0 review');
    expect(root.querySelector('.study-deck-name')?.textContent).toBe('Counts');
    expect((root.querySelector('.study-progress i') as HTMLElement).style.width).toBe('0%');
    // Two-row top bar (#158): Done and the icon actions share row 1, the
    // counts sit on their own row below, outside the actions row.
    const top = root.querySelector('.study-top')!;
    const row = top.querySelector(':scope > .study-top-row')!;
    expect(row.querySelector('.study-done')?.textContent).toContain('Done');
    expect(row.querySelector('[data-tour="headerActions"]')).not.toBeNull();
    expect(row.querySelector('.study-counts')).toBeNull();
    expect(top.querySelector(':scope > [data-tour="counts"]')).not.toBeNull();
    expect(row.querySelector('[aria-label="Undo last grade"]')).not.toBeNull();
    expect(study).toContain('disabled={!col.undoLabel}');
  });

  it('hides the counts row cleanly when showRemaining is off (#158)', async () => {
    col.saveSettings({ showRemaining: false });
    const deck = seedDeck('NoCounts', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    expect(root.querySelector('.study-counts')).toBeNull();
    expect(root.querySelector('.study-top-row .study-done')).not.toBeNull();
    expect(root.querySelector('.study-top-row [aria-label="More actions"]')).not.toBeNull();
    expect(root.querySelector('.study-progress')).not.toBeNull();
  });

  it('flips on Show answer, then shows four grades with real intervals', async () => {
    const deck = seedDeck('Flip', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    expect(root.querySelector('.study-card')?.classList.contains('flipped')).toBe(false);
    await reveal();
    expect(root.querySelector('.study-card')?.classList.contains('flipped')).toBe(true);
    expect(gradeButtons().length).toBe(4);
    expect(gradeButtons().map((b) => b.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('Again'), expect.stringContaining('Good')]),
    );
    // Intervals come from the scheduler, so each grade shows a time.
    for (const b of gradeButtons()) expect(b.querySelector('small')).not.toBeNull();
  });

  it('flips on Space and Enter, and Space never grades after the reveal', async () => {
    const deck = seedDeck('Keys', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    pressKey(' ');
    await tick();
    await tick();
    expect(root.querySelector('.study-card')?.classList.contains('flipped')).toBe(true);
    expect(gradeButtons().length).toBe(4);
    // Space on the back face must not grade Good: the card stays put.
    pressKey(' ');
    await tick();
    await tick();
    expect(gradeButtons().length).toBe(4);
    expect(root.querySelector('.finished')).toBeNull();
  });

  it('grades with 1-4 only after the reveal', async () => {
    const deck = seedDeck('Grades', ['q1', 'q2']);
    mount(deck.id);
    await tick();
    await tick();
    pressKey('3');
    await tick();
    // Still on the first card: 3 does nothing before the reveal.
    expect(root.querySelector('.show-answer')).not.toBeNull();
    await reveal();
    pressKey('3');
    await tick();
    await tick();
    // Good on a new card moves it to a learning step due in minutes.
    // Learn-ahead is 0, so it is not in the shown learn count (#177):
    // 1 answered of 1 + 1 remaining.
    expect(root.querySelector('.show-answer')).not.toBeNull();
    const pills = root.querySelector('.study-counts')?.textContent ?? '';
    expect(pills).toContain('1 new');
    expect(pills).toContain('0 learning');
    expect((root.querySelector('.study-progress i') as HTMLElement).style.width).toBe('50%');
  });

  it('flips on a tap on the card', async () => {
    const deck = seedDeck('Tap', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    const cardEl = root.querySelector('.study-card') as HTMLElement;
    pointer(cardEl, 'pointerdown', 200, 200);
    pointer(cardEl, 'pointerup', 200, 200);
    await tick();
    await tick();
    expect(cardEl.classList.contains('flipped')).toBe(true);
  });

  it('follows a horizontal drag, springs back under the threshold, grades past it', async () => {
    // Learn-ahead is off by default (redesign PR 4, #110); this test
    // expects the 10m learning card to come straight back, so it opts in.
    col.saveSettings({ learnAheadMins: 20 });
    const deck = seedDeck('Swipe', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    await reveal();
    const cardEl = root.querySelector('.study-card') as HTMLElement;
    // Short drag: follows, then springs back; no grade.
    pointer(cardEl, 'pointerdown', 200, 200);
    pointer(cardEl, 'pointermove', 250, 200);
    await tick();
    expect(cardEl.style.transform).toContain('translateX(50px)');
    expect((root.querySelector('.swipe-tag.good') as HTMLElement).style.opacity).not.toBe('0');
    pointer(cardEl, 'pointerup', 250, 200);
    await tick();
    await tick();
    expect(cardEl.style.transform).toBe('');
    expect(gradeButtons().length).toBe(4);
    // Long drag right: Good, with the fly-right exit. A new card's first
    // Good moves it to the 10m learning step, so it comes straight back.
    pointer(cardEl, 'pointerdown', 200, 200);
    pointer(cardEl, 'pointermove', 350, 200);
    await tick();
    pointer(cardEl, 'pointerup', 350, 200);
    await tick();
    expect(cardEl.classList.contains('fly-right')).toBe(true);
    await wait(400);
    await tick();
    await tick();
    expect(root.querySelector('.show-answer')).not.toBeNull();
    expect(root.querySelector('.finished')).toBeNull();
    // Second Good graduates it: now the deck is done.
    await reveal();
    pointer(cardEl, 'pointerdown', 200, 200);
    pointer(cardEl, 'pointermove', 350, 200);
    pointer(cardEl, 'pointerup', 350, 200);
    await wait(400);
    await tick();
    await tick();
    expect(root.querySelector('.finished')).not.toBeNull();
    expect(root.querySelector('.finished')?.textContent).toContain('Done for now');
  });

  it('a vertical drag on a scrollable long card scrolls instead of grading', async () => {
    const deck = col.getOrCreateDeck('Long');
    const longBack = Array.from({ length: 40 }, (_, i) => `answer line ${i + 1}`).join('<br>');
    col.addNote(NT_BASIC, ['q1', longBack], [], deck.id);
    mount(deck.id);
    await tick();
    await tick();
    // jsdom has no layout, so the metrics are stubbed to the values
    // measured in a real browser at 390px on a 40-line card: the host is
    // 1206/392 and the shadow .card is 1206 high, i.e. 1144 of content
    // once its 62px of vertical padding is removed. Stub before the
    // reveal: the touch-action effect runs when the face flips.
    const host = root.querySelector('.back-face .card-host') as HTMLElement;
    expect(host).not.toBeNull();
    Object.defineProperty(host, 'scrollHeight', { value: 1206, configurable: true });
    Object.defineProperty(host, 'clientHeight', { value: 392, configurable: true });
    const shadowCard = host.shadowRoot?.querySelector('.card') as HTMLElement;
    expect(shadowCard).not.toBeNull();
    stubCardHeight = 1206;
    await reveal();
    // A scrollable host keeps pan-y, so a touch drag scrolls it instead
    // of reaching the gesture handlers.
    expect(host.style.touchAction).toBe('pan-y');
    const cardEl = root.querySelector('.study-card') as HTMLElement;
    // Vertical drag up: the default up swipe is Easy, which would grade
    // if the guard measured the face instead of the host.
    pointer(cardEl, 'pointerdown', 200, 300);
    pointer(cardEl, 'pointermove', 200, 180);
    pointer(cardEl, 'pointerup', 200, 180);
    await tick();
    await tick();
    // Still on the answer side of the same card: no grade landed, no
    // revlog row written.
    expect(gradeButtons().length).toBe(4);
    expect(root.querySelector('.finished')).toBeNull();
    expect((root.querySelector('.study-progress i') as HTMLElement).style.width).toBe('0%');
  });

  it('a vertical drag on a short card still grades (up is Easy by default)', async () => {
    col.saveSettings({ learnAheadMins: 0 });
    const deck = seedDeck('Short', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    // jsdom has no layout, so the metrics are stubbed to the pre-fix
    // values measured in a real browser at 390px on a 1-line card: the
    // host reported 454/392 and the shadow .card is 454 high — but 62px
    // of that is the card's own padding, so the real content is 392,
    // exactly the host height, and the card does not scroll. A guard on
    // the host's scrollHeight alone would read 454 > 392 and refuse to
    // grade. (With the border-box fix the live host now reports 392/392;
    // the stubbed 454 keeps the test proving the guard measures content,
    // not the host.) Stub before the reveal: the touch-action effect runs
    // when the face flips.
    const host = root.querySelector('.back-face .card-host') as HTMLElement;
    expect(host).not.toBeNull();
    Object.defineProperty(host, 'scrollHeight', { value: 454, configurable: true });
    Object.defineProperty(host, 'clientHeight', { value: 392, configurable: true });
    const shadowCard = host.shadowRoot?.querySelector('.card') as HTMLElement;
    expect(shadowCard).not.toBeNull();
    stubCardHeight = 454;
    await reveal();
    // A short host gets touch-action none, so a touch drag reaches the
    // gesture handlers instead of being claimed as a scroll.
    expect(host.style.touchAction).toBe('none');
    const cardEl = root.querySelector('.study-card') as HTMLElement;
    pointer(cardEl, 'pointerdown', 200, 300);
    pointer(cardEl, 'pointermove', 200, 180);
    pointer(cardEl, 'pointerup', 200, 180);
    await tick();
    await tick();
    // Easy graduates the only card with learn-ahead off: finished state.
    expect(root.querySelector('.finished')).not.toBeNull();
  });

  it('swipe tags name the remapped grade and stay hidden before the reveal', async () => {
    col.saveSettings({ swipe: { left: 'hard', right: 'easy', up: 'easy', down: 'hard' } });
    const deck = seedDeck('Remap', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    // Before the reveal a swipe only reveals: no tag at all.
    expect(root.querySelector('.swipe-tag')).toBeNull();
    await reveal();
    const leftTag = root.querySelector('.swipe-tag.left') as HTMLElement;
    const rightTag = root.querySelector('.swipe-tag.right') as HTMLElement;
    expect(leftTag.textContent).toBe('Hard');
    expect(leftTag.classList.contains('hard')).toBe(true);
    expect(rightTag.textContent).toBe('Easy');
    expect(rightTag.classList.contains('easy')).toBe(true);
  });

  it('swiping left grades Again and the card comes back this session', async () => {
    // Learn-ahead is off by default (redesign PR 4, #110); Again requeues
    // as Learning, and only learn-ahead brings it straight back.
    col.saveSettings({ learnAheadMins: 20 });
    const deck = seedDeck('Again', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    await reveal();
    const cardEl = root.querySelector('.study-card') as HTMLElement;
    pointer(cardEl, 'pointerdown', 200, 200);
    pointer(cardEl, 'pointermove', 50, 200);
    pointer(cardEl, 'pointerup', 50, 200);
    await wait(400);
    await tick();
    await tick();
    expect(toasts).toContain("You'll see that one again this session");
    // The card is back on its front: Again requeued it as Learning.
    expect(root.querySelector('.show-answer')).not.toBeNull();
    expect(root.querySelector('.finished')).toBeNull();
  });

  it('shows the finished state with stats and the next review time (#110)', async () => {
    // The first Good puts the card on the 10m learning step; learn-ahead
    // (off by default since redesign PR 4) brings it back for the
    // graduating Good.
    col.saveSettings({ learnAheadMins: 20 });
    const deck = seedDeck('Done', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    // A new card takes two Goods to graduate (learning steps 1m, 10m).
    await reveal();
    grade('Good');
    await tick();
    await tick();
    expect(root.querySelector('.show-answer')).not.toBeNull();
    await reveal();
    grade('Good');
    await tick();
    await tick();
    const fin = root.querySelector('.finished') as HTMLElement;
    expect(fin).not.toBeNull();
    expect(fin.textContent).toContain('Done for now');
    expect(fin.textContent).toContain('Nothing else is due in Done.');
    expect(fin.textContent).toContain('Your next review is in');
    expect(fin.textContent).toContain('reviewed');
    expect(fin.textContent).toContain('recalled');
    expect(fin.textContent).toContain('time');
    const stats = [...fin.querySelectorAll('.fin-stats b')].map((b) => b.textContent);
    expect(stats[0]).toBe('2');
    expect(stats[1]).toBe('100%');
    expect(stats[2]).toMatch(/^\d+:\d\d$/);
    expect(fin.querySelector('.primary-btn')?.textContent).toContain('Back to decks');
  });

  it('shows the wait state with the next learning card time, not a bare done', async () => {
    col.saveSettings({ learnAheadMins: 0 });
    const deck = seedDeck('Wait', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    await reveal();
    grade('Again');
    await tick();
    await tick();
    const fin = root.querySelector('.finished') as HTMLElement;
    expect(fin).not.toBeNull();
    expect(fin.textContent).toContain('Done for now');
    expect(fin.textContent).toContain('Your next review is in 1m');
  });

  it('undo restores the exact snapshot, including recalled', async () => {
    // Learn ahead off, so a Hard grade ends the session instead of
    // requeueing the card inside the learn-ahead window.
    col.saveSettings({ learnAheadMins: 0 });
    const deck = seedDeck('Undo', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    await reveal();
    grade('Good');
    await tick();
    await tick();
    expect(root.querySelector('.finished')).not.toBeNull();
    const undoBtn = root.querySelector('[aria-label="Undo last grade"]') as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(false);
    undoBtn.click();
    await tick();
    await tick();
    // The card is back, ungraded; grading it Hard leaves recalled at 0%.
    expect(root.querySelector('.show-answer')).not.toBeNull();
    await reveal();
    grade('Hard');
    await tick();
    await tick();
    const fin = root.querySelector('.finished') as HTMLElement;
    const stats = [...fin.querySelectorAll('.fin-stats b')].map((b) => b.textContent);
    expect(stats[0]).toBe('1');
    expect(stats[1]).toBe('0%');
  });
});

describe('Listen button', () => {
  it('shows on a Spanish deck and speaks with es-ES at 0.92', async () => {
    const speak = vi.fn();
    const cancel = vi.fn();
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [] });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    const deck = seedDeck('Spanish', ['Buenos días']);
    mount(deck.id);
    await tick();
    await tick();
    const btn = root.querySelector('.listen-btn') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    btn.click();
    await tick();
    expect(speak).toHaveBeenCalledTimes(1);
    const u = speak.mock.calls[0][0] as FakeUtterance;
    expect(u.text).toBe('Buenos días');
    expect(u.lang).toBe('es-ES');
    expect(u.rate).toBe(0.92);
  });

  it('shows for recorded audio on a non-Spanish deck, and hides otherwise', async () => {
    const deck = seedDeck('Sounds', ['Front? [sound:word.mp3]']);
    URL.createObjectURL = () => 'blob:mock-audio';
    await col.putMedia('word.mp3', new Blob(['audio'], { type: 'audio/mpeg' }));
    mount(deck.id);
    await tick();
    await tick();
    expect(root.querySelector('.listen-btn')).not.toBeNull();
    const plain = seedDeck('Plain', ['Just text']);
    render(null, root);
    mount(plain.id);
    await tick();
    await tick();
    expect(root.querySelector('.listen-btn')).toBeNull();
  });

  it('does not speak Spanish TTS when a non-Spanish recording is missing (#327)', async () => {
    const speak = vi.fn();
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn(), getVoices: () => [] });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    // No putMedia: the recording stayed on the importing device, so
    // the card shows the placeholder and Listen must explain, not
    // read the front aloud in a Spanish voice.
    const deck = seedDeck('Anatomy', ['Front? [sound:missing-recording.mp3]']);
    mount(deck.id);
    await tick();
    await tick();
    const btn = root.querySelector('.card-front .listen-btn') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    btn.click();
    await tick();
    expect(speak).not.toHaveBeenCalled();
    expect(toasts.join(' ')).toContain('not on this device');
  });

  it('does not claim an answer-only recording is missing from the front (#327)', async () => {
    const speak = vi.fn();
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn(), getVoices: () => [] });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    const deck = col.getOrCreateDeck('Anatomy answers');
    col.addNote(NT_BASIC, ['Front?', 'Back [sound:answer-only.mp3]'], [], deck.id);
    URL.createObjectURL = () => 'blob:mock-audio';
    await col.putMedia('answer-only.mp3', new Blob(['audio'], { type: 'audio/mpeg' }));
    mount(deck.id);
    await tick();
    await tick();
    const btn = root.querySelector('.card-front .listen-btn') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    btn.click();
    await tick();
    expect(speak).not.toHaveBeenCalled();
    expect(toasts.join(' ')).toContain('other side of this card');
    expect(toasts.join(' ')).not.toContain('not on this device');
  });

  it('stays reachable on the answer side after flipping (#264)', async () => {
    const speak = vi.fn();
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn(), getVoices: () => [] });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    const deck = seedDeck('Spanish', ['Buenos días']);
    mount(deck.id);
    await tick();
    await tick();
    // One copy per face, in flow below the scrolling content, so the
    // grade buttons can never cover it. Only the visible face's copy
    // is tabbable / exposed.
    const frontBtn = root.querySelector('.card-front .listen-btn') as HTMLButtonElement;
    const backBtn = root.querySelector('.back-face .listen-btn') as HTMLButtonElement;
    expect(frontBtn).not.toBeNull();
    expect(backBtn).not.toBeNull();
    expect(frontBtn.tabIndex).toBe(0);
    expect(frontBtn.getAttribute('aria-hidden')).toBeNull();
    expect(backBtn.tabIndex).toBe(-1);
    expect(backBtn.getAttribute('aria-hidden')).toBe('true');

    await reveal();
    expect(frontBtn.tabIndex).toBe(-1);
    expect(frontBtn.getAttribute('aria-hidden')).toBe('true');
    expect(backBtn.tabIndex).toBe(0);
    expect(backBtn.getAttribute('aria-hidden')).toBeNull();
    backBtn.click();
    await tick();
    expect(speak).toHaveBeenCalledTimes(1);
    expect((speak.mock.calls[0][0] as FakeUtterance).text).toBe('Buenos días');
    // Tapping it must not grade or flip back.
    expect(gradeButtons().length).toBe(4);
  });

  it('plays the answer side recording from the back-face button (#264)', async () => {
    // Record which element each play() lands on. Autoplay already
    // plays the recording on mount and again on reveal, so a bare
    // "play was called" after the click would pass even if the button
    // did nothing; the assertion has to be that the click caused one
    // more play, on the back face's audio element (#307). No mock
    // clearing: the before/after counts carry the evidence.
    const playedOn: Element[] = [];
    const play = vi.fn(function (this: HTMLMediaElement) {
      playedOn.push(this);
      return Promise.resolve();
    });
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = play as typeof origPlay;
    try {
      const deck = seedDeck('Sounds', ['Front? [sound:word.mp3]']);
      // The recording is on this device, as after an import; without
      // it the card shows the missing-media placeholder (#327).
      URL.createObjectURL = () => 'blob:mock-audio';
      await col.putMedia('word.mp3', new Blob(['audio'], { type: 'audio/mpeg' }));
      mount(deck.id);
      await tick();
      await tick();
      await reveal();
      const backBtn = root.querySelector('.back-face .listen-btn') as HTMLButtonElement;
      expect(backBtn).not.toBeNull();
      const backAudio = (root.querySelector('.back-face .card-host') as HTMLElement).shadowRoot?.querySelector(
        'audio',
      );
      expect(backAudio).not.toBeNull();
      const before = playedOn.length;
      backBtn.click();
      await tick();
      expect(playedOn.length).toBe(before + 1);
      expect(playedOn[playedOn.length - 1]).toBe(backAudio);
    } finally {
      HTMLMediaElement.prototype.play = origPlay;
    }
  });

  it('lets Space and Enter activate a focused Listen button instead of flipping (#307)', async () => {
    const speak = vi.fn();
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn(), getVoices: () => [] });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    const deck = seedDeck('Spanish', ['Buenos días']);
    mount(deck.id);
    await tick();
    await tick();
    const btn = root.querySelector('.card-front .listen-btn') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    btn.focus();
    expect(document.activeElement).toBe(btn);
    // jsdom does not implement native button keyboard activation, so
    // this asserts the part the app controls: neither the card's
    // keydown handler (the button is inside the card) nor the global
    // shortcut handler intercepts the key or flips the card. The
    // browser then fires the click itself, which is the btn.click()
    // below; real Enter/Space activation is checked in Chromium.
    for (const key of ['Enter', ' ']) {
      const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      btn.dispatchEvent(event);
      await tick();
      expect(event.defaultPrevented).toBe(false);
      expect(root.querySelector('.study-card')?.classList.contains('flipped')).toBe(false);
      expect(root.querySelector('.show-answer')).not.toBeNull();
    }
    btn.click();
    await tick();
    expect(speak).toHaveBeenCalledTimes(1);
    // Space/Enter with focus on Show answer likewise belongs to the
    // button (native activation reveals), not to the flip shortcut.
    const show = root.querySelector('.show-answer') as HTMLButtonElement;
    show.focus();
    const event = new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    show.dispatchEvent(event);
    await tick();
    expect(event.defaultPrevented).toBe(false);
    expect(root.querySelector('.study-card')?.classList.contains('flipped')).toBe(false);
  });

  it('makes the hidden card face inert so its shadow content leaves the tab order (#307)', async () => {
    // A link and a hint summary are interactive card content inside
    // the shadow DOM; the back face starts hidden.
    const deck = seedDeck('Links', ['Front <a href="https://example.com">link</a>']);
    mount(deck.id);
    await tick();
    await tick();
    const front = root.querySelector('.card-front') as HTMLElement;
    const back = root.querySelector('.back-face') as HTMLElement;
    expect(front.hasAttribute('inert')).toBe(false);
    expect(front.getAttribute('aria-hidden')).toBeNull();
    expect(back.hasAttribute('inert')).toBe(true);
    expect(back.getAttribute('aria-hidden')).toBe('true');
    await reveal();
    expect(front.hasAttribute('inert')).toBe(true);
    expect(front.getAttribute('aria-hidden')).toBe('true');
    expect(back.hasAttribute('inert')).toBe(false);
    expect(back.getAttribute('aria-hidden')).toBeNull();
  });

  it('is a filled accent disc in both themes, and the card shrinks on short viewports (#264)', () => {
    // White icon on the filled accent, not an accent icon on an accent
    // tint: the tint form was hard to pick out on the dark card.
    expect(css).toContain('background: var(--accent-bright); color: var(--on-accent); display: grid;');
    expect(css).not.toContain('.listen-btn {\n  margin: 18px auto 0; width: 58px; height: 58px; border-radius: 50%; flex: none;\n  background: var(--accent-tint);');
    // The in-card template speaker button matches.
    expect(cardView).toContain('background: var(--accent-bright, #5856d6); color: var(--on-accent, #fff);');
    // On a short viewport the 330px floor gives way so the card bottom
    // (and the button on it) cannot slide under the grade buttons.
    expect(css).toContain('@media (max-height: 700px) {\n  .study-card { min-height: 0; }\n}');
  });

  it('never renders a native audio player on a study card', async () => {
    const deck = seedDeck('Sounds', ['Front? [sound:word.mp3]']);
    URL.createObjectURL = () => 'blob:mock-audio';
    await col.putMedia('word.mp3', new Blob(['audio'], { type: 'audio/mpeg' }));
    mount(deck.id);
    await tick();
    await tick();
    const hosts = root.querySelectorAll('.card-host');
    expect(hosts.length).toBe(2);
    for (const host of hosts) {
      const audio = (host as HTMLElement).shadowRoot?.querySelector('audio');
      expect(audio).not.toBeNull();
      expect(audio!.hasAttribute('controls')).toBe(false);
    }
  });

  it('autoplays the spoken word when the Settings switch is on', async () => {
    const speak = vi.fn();
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn(), getVoices: () => [] });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    col.saveSettings({ autoplayAudio: true });
    const deck = seedDeck('Spanish', ['Hola']);
    mount(deck.id);
    await tick();
    await wait(600);
    expect(speak).toHaveBeenCalledTimes(1);
    expect((speak.mock.calls[0][0] as FakeUtterance).text).toBe('Hola');
  });

  it('does not autoplay when the Settings switch is off', async () => {
    const speak = vi.fn();
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn(), getVoices: () => [] });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    const deck = seedDeck('Spanish', ['Hola']);
    mount(deck.id);
    await tick();
    await wait(600);
    expect(speak).not.toHaveBeenCalled();
  });

  // Recorded audio follows the same Settings switch as speech (#343):
  // it used to autoplay on both faces regardless of the setting, which
  // defaults off. The answer face carries the front via {{FrontSide}},
  // so one recording exercises both faces' autoplay props.
  async function seedRecordedDeck(name: string) {
    const deck = col.getOrCreateDeck(name);
    col.addNote(NT_BASIC, ['Front? [sound:word.mp3]', 'Back!'], [], deck.id);
    // The recording is on this device, as after an import; without it
    // the card shows the missing-media placeholder (#327).
    URL.createObjectURL = () => 'blob:mock-audio';
    await col.putMedia('word.mp3', new Blob(['audio'], { type: 'audio/mpeg' }));
    return deck;
  }

  it('does not autoplay recorded audio on either face when the Settings switch is off (#343)', async () => {
    col.saveSettings({ autoplayAudio: false });
    const deck = await seedRecordedDeck('RecordedOff');
    // jsdom has no media playback; count play() calls instead.
    // CardView autoplays 50ms after its effect runs, so wait past that.
    const play = vi.spyOn(window.HTMLAudioElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    try {
      mount(deck.id);
      await tick();
      await tick();
      await wait(150);
      expect(play).not.toHaveBeenCalled();
      await reveal();
      await wait(150);
      expect(play).not.toHaveBeenCalled();
      // Manual playback is not gated by the switch: the visible Listen
      // button still plays the recording.
      const listen = [...root.querySelectorAll('.listen-btn')].find(
        (b) => b.getAttribute('aria-hidden') !== 'true',
      ) as HTMLButtonElement | undefined;
      expect(listen, 'visible Listen button').toBeDefined();
      listen!.click();
      await tick();
      expect(play).toHaveBeenCalledTimes(1);
    } finally {
      play.mockRestore();
    }
  });

  it('autoplays recorded audio on both faces when the Settings switch is on (#343)', async () => {
    col.saveSettings({ autoplayAudio: true });
    const deck = await seedRecordedDeck('RecordedOn');
    const play = vi.spyOn(window.HTMLAudioElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    try {
      mount(deck.id);
      await tick();
      await tick();
      await wait(150);
      expect(play).toHaveBeenCalledTimes(1);
      await reveal();
      await wait(150);
      expect(play).toHaveBeenCalledTimes(2);
    } finally {
      play.mockRestore();
    }
  });
});

describe('Study delete note (#222)', () => {
  function clickButton(text: string) {
    const button = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
    expect(button, `button "${text}"`).toBeTruthy();
    button!.click();
  }

  async function openDeleteConfirmation() {
    (root.querySelector('[aria-label="More actions"]') as HTMLButtonElement).click();
    await tick();
    clickButton('Delete note');
    await tick();
  }

  it('states permanence with the exact card count and cancelling keeps the note', async () => {
    const deck = seedDeck('DeleteCancel', ['q1']);
    const noteId = [...col.notes.values()][0].id;
    mount(deck.id);
    await tick();
    await tick();
    await openDeleteConfirmation();
    expect(document.body.textContent).toContain('The note and its 1 card will be permanently deleted.');
    clickButton('Cancel');
    await tick();
    expect(col.notes.has(noteId)).toBe(true);
    expect(col.cardsOfNote(noteId)).toHaveLength(1);
  });

  it('deletes without offering a false Undo action on the toast', async () => {
    const deck = seedDeck('DeleteConfirm', ['q1', 'q2']);
    mount(deck.id);
    await tick();
    await tick();
    await openDeleteConfirmation();
    expect(document.body.textContent).toContain('will be permanently deleted.');
    clickButton('Delete');
    await tick();
    await tick();
    // One of the two notes is gone; the session advanced to the other.
    expect(col.notes.size).toBe(1);
    const idx = toasts.indexOf('Note deleted');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(toastActions[idx]).toBeUndefined();
  });
});

describe('Study toast placement (#285)', () => {
  it('renders the toast in flow between the card stage and the grade buttons', async () => {
    const deck = seedDeck('ToastFlow', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    expect(root.querySelector('.flip-hint')?.textContent).toContain('Tap card to flip');
    toast('Tour skipped. Replay it any time from Settings.');
    await tick();
    const pill = root.querySelector('.study-toast .toast-inflow');
    expect(pill?.textContent).toContain('Tour skipped. Replay it any time from Settings.');
    // In flow, in order: card stage, then toast, then the bottom controls.
    // The stage is flex:1, so it shrinks by the toast's height and the
    // pill can never cover the card or the flip hint.
    const stage = root.querySelector('.card-stage')!;
    const slot = root.querySelector('.study-toast')!;
    const bottom = root.querySelector('.study-bottom')!;
    expect(stage.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slot.compareDocumentPosition(bottom) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(css).toContain('.study-toast { flex: none; display: flex; justify-content: center; padding: 0 0 12px; }');
    expect(css).toContain('.toast-inflow { position: static; transform: none;');
    // A short viewport shrinks the card past its 330px floor instead of
    // overflowing it onto the toast.
    expect(css).toContain('.study:has(.toast-inflow) .study-card { min-height: 0; }');
    // App must not also render its fixed overlay copy on this screen.
    expect(app).toContain("!(inCollection && head === 'study')");
  });

  it('shows a toast raised before the study screen mounted, and its action dismisses everywhere', async () => {
    const deck = seedDeck('ToastEarly', ['q1']);
    let ran = false;
    toast('A new version is ready.', { label: 'Update', run: () => { ran = true; } });
    mount(deck.id);
    await tick();
    await tick();
    const pill = root.querySelector('.study-toast .toast-inflow');
    expect(pill?.textContent).toContain('A new version is ready.');
    const action = [...pill!.querySelectorAll('button')].find((b) => b.textContent === 'Update');
    expect(action).toBeDefined();
    action!.click();
    await tick();
    expect(ran).toBe(true);
    expect(root.querySelector('.toast-inflow')).toBeNull();
    // Dismissal broadcasts and clears the bus: a fresh subscriber (App's
    // overlay remounting, say) must not resurface the dismissed toast.
    const seen = toasts.length;
    const probeRoot = document.createElement('div');
    document.body.appendChild(probeRoot);
    render(h(ToastSpy, {}), probeRoot);
    await tick();
    expect(toasts.length).toBe(seen);
    render(null, probeRoot);
    probeRoot.remove();
  });

  it('keeps the overlay form while the edit sheet covers the screen', async () => {
    const deck = seedDeck('ToastEdit', ['q1']);
    mount(deck.id);
    await tick();
    await tick();
    pressKey('e');
    await tick();
    await tick();
    expect(root.querySelector('.backdrop .sheet')).not.toBeNull();
    // Editor validation toasts must stay visible above the sheet.
    toast('Select an image first');
    await tick();
    const pill = root.querySelector('.toast');
    expect(pill?.textContent).toContain('Select an image first');
    expect(pill?.classList.contains('toast-inflow')).toBe(false);
    expect(root.querySelector('.study-toast')).toBeNull();
  });

  it('renders the toast in flow on the finished screen too', async () => {
    const deck = seedDeck('ToastDone', []);
    mount(deck.id);
    await tick();
    await tick();
    expect(root.querySelector('.finished')).not.toBeNull();
    toast('Note marked');
    await tick();
    const slot = root.querySelector('.study-toast .toast-inflow');
    expect(slot?.textContent).toContain('Note marked');
    expect(root.querySelector('.finished')!.compareDocumentPosition(root.querySelector('.study-toast')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
